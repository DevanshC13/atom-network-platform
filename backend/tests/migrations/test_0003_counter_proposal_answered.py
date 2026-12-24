# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Migration 0003 against a real Postgres: the `answered` status, re-run and downgrade.

Runs alembic in a throwaway database on the same server as DATABASE_URL (never
the configured database itself). Skipped when DATABASE_URL is not Postgres.
"""
import os

import pytest
from sqlalchemy import create_engine, text

from tests.migrations.test_0002_knowledge_store_conversation_log import _alembic, scratch_url  # noqa: F401

DATABASE_URL = os.environ.get("DATABASE_URL", "")

pytestmark = pytest.mark.skipif(not DATABASE_URL.startswith("postgresql"),
                                reason="0003 is a Postgres migration")

SEED = """
INSERT INTO users (id, username, email, password_hash, role, is_active, created_at)
    VALUES ('u1', 'u1', 'u1@example.test', 'x', 'admin', true, now());
INSERT INTO change_requests (id, initial_prompt, created_by, status, created_at)
    VALUES ('cr1', 'p', 'u1', 'completed', now());
INSERT INTO partner_agents (id, name, partner_type) VALUES ('p1', 'Partner', '["participant"]');
INSERT INTO change_partner_assignments (id, change_request_id, partner_id, status, assigned_at)
    VALUES ('a1', 'cr1', 'p1', 'received', now());
INSERT INTO counter_proposals (id, change_request_id, partner_id, assignment_id, counter_proposal_id,
                               status, originator, negotiation_round, justification, created_at)
    VALUES ('cp1', 'cr1', 'p1', 'a1', 'w1', 'open', 'partner', 1, 'need 8 s', now());
"""


def _labels(engine):
    with engine.connect() as c:
        return set(c.execute(text("SELECT unnest(enum_range(NULL::counterproposalstatus))::text")).scalars())


def test_answered_is_added_reruns_cleanly_and_downgrades_to_accepted(scratch_url):  # noqa: F811
    _alembic(scratch_url, "upgrade", "0002")
    engine = create_engine(scratch_url)
    with engine.begin() as c:
        for stmt in filter(str.strip, SEED.split(";")):
            c.execute(text(stmt))
    assert "answered" not in _labels(engine)

    _alembic(scratch_url, "upgrade", "0003")
    assert "answered" in _labels(engine)
    with engine.begin() as c:
        c.execute(text("UPDATE counter_proposals SET status = 'answered' WHERE id = 'cp1'"))

    _alembic(scratch_url, "downgrade", "0002")
    with engine.connect() as c:
        assert c.execute(text("SELECT status::text FROM counter_proposals WHERE id = 'cp1'")).scalar() == "accepted"

    _alembic(scratch_url, "upgrade", "0003")      # the value is still in the type: ADD VALUE IF NOT EXISTS is a no-op
    assert "answered" in _labels(engine)
    engine.dispose()
