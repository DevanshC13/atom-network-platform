# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Migration 0002 against a real Postgres: backfills, the thread merge, and downgrade.

Runs alembic in a throwaway database on the same server as DATABASE_URL (never
the configured database itself). Skipped when DATABASE_URL is not Postgres.
"""
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url

DATABASE_URL = os.environ.get("DATABASE_URL", "")
BACKEND = Path(__file__).resolve().parents[2]

pytestmark = pytest.mark.skipif(not DATABASE_URL.startswith("postgresql"),
                                reason="0002 is a Postgres migration")


@pytest.fixture()
def scratch_url():
    name = f"mig0002_{uuid.uuid4().hex[:10]}"
    admin = create_engine(DATABASE_URL, isolation_level="AUTOCOMMIT")
    with admin.connect() as c:
        c.execute(text(f'CREATE DATABASE "{name}"'))
    url = make_url(DATABASE_URL).set(database=name).render_as_string(hide_password=False)
    try:
        yield url
    finally:
        with admin.connect() as c:
            c.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        admin.dispose()


def _alembic(url: str, *args: str) -> None:
    subprocess.run([sys.executable, "-m", "alembic", *args], cwd=BACKEND, check=True,
                   env={**os.environ, "DATABASE_URL": url}, capture_output=True)


SEED = """
INSERT INTO users (id, username, email, password_hash, role, is_active, created_at)
    VALUES ('u1', 'u1', 'u1@example.test', 'x', 'admin', true, now());
INSERT INTO change_requests (id, initial_prompt, created_by, status, created_at)
    VALUES ('cr1', 'p', 'u1', 'completed', now());
INSERT INTO partner_agents (id, name, partner_type) VALUES ('p1', 'Partner', '["participant"]');

-- Two threads for the same (change, partner, kind): an older resolved one and a newer open one.
INSERT INTO negotiation_threads (id, change_request_id, partner_id, kind, status, created_at)
    VALUES ('t-old', 'cr1', 'p1', 'general', 'resolved', now() - interval '2 days'),
           ('t-new', 'cr1', 'p1', 'general', 'open',     now() - interval '1 day');
INSERT INTO a2a_messages (id, change_request_id, partner_id, direction, task_type, payload, created_at)
    VALUES ('a1', 'cr1', 'p1', 'inbound', 'query',
            '{"payload": {"message": "q", "correlation_id": "corr-1"}}', now());
INSERT INTO negotiation_messages (id, thread_id, role, content, approved_by, correlation_id, created_at)
    VALUES ('m1', 't-old', 'partner',     'first question', NULL, 'corr-1', now() - interval '3 hours'),
           ('m2', 't-new', 'ai_draft',    'draft',          NULL, 'corr-1', now() - interval '2 hours'),
           ('m3', 't-new', 'po_approved', 'answer',         'u1', 'corr-1', now() - interval '1 hour'),
           ('m4', 't-new', 'po_approved', 'unprompted',     'u1', NULL,     now() - interval '30 minutes');

INSERT INTO document_chunks (id, source_file, doc_category, content, chunk_index, metadata, created_at) VALUES
    ('k1', 'network_product_docs/a.md',      'network_product_doc', 'x', 0, '{}', now()),
    ('k2', 'network_product_docs/a.md',      'network_product_doc', 'x', 1, '{}', now()),
    ('k3', 'uploads/past_brd/b.pdf',          'past_brd',            'x', 0, '{}', now()),
    ('k4', 'src/main.py',                    'python_source',       'x', 0, '{"repo_id": "r1"}', now()),
    ('k5', 'src/main.py',                    'python_source',       'x', 0, '{"repo_id": "r2"}', now()),
    ('k6', 'Svc.java',                       'java_source',         'x', 0, '{"change_request_id": "cr1"}', now()),
    ('k7', 'Gone.java',                      'java_source',         'x', 0, '{"change_request_id": "deleted"}', now());
"""


def _rows(conn, sql):
    return conn.execute(text(sql)).all()


def test_upgrade_backfills_and_merges_then_downgrades(scratch_url):
    _alembic(scratch_url, "upgrade", "0001")
    engine = create_engine(scratch_url)
    with engine.begin() as c:
        c.exec_driver_sql(SEED)

    _alembic(scratch_url, "upgrade", "0002")
    with engine.connect() as c:
        # Duplicate threads merged into the earliest; still open because one was open.
        assert _rows(c, "SELECT id, status FROM negotiation_threads") == [("t-old", "open")]
        msgs = _rows(c, "SELECT id, thread_id, seq, direction, author_user_id, a2a_message_id "
                        "FROM negotiation_messages ORDER BY seq")
        assert msgs == [
            ("m1", "t-old", 1, "inbound", None, "a1"),
            ("m2", "t-old", 2, "internal", None, None),
            ("m3", "t-old", 3, "outbound", "u1", None),
            ("m4", "t-old", 4, "outbound", "u1", None),
        ]
        # Drafts and replies point at their question; the reply also at its draft.
        assert _rows(c, "SELECT id, reply_to_id, draft_of_id FROM negotiation_messages ORDER BY seq") == [
            ("m1", None, None), ("m2", "m1", None), ("m3", "m1", "m2"), ("m4", None, None)]

        docs = {(r.source_type, r.source_ref, r.origin, r.change_request_id): r.id for r in _rows(c,
                "SELECT id, source_type, source_ref, origin, change_request_id FROM knowledge_documents")}
        assert set(docs) == {
            ("kb_file", "network_product_docs/a.md", None, None),
            ("kb_upload", "uploads/past_brd/b.pdf", None, None),
            ("code", "src/main.py", "r1", None),
            ("code", "src/main.py", "r2", None),
            ("code", "Svc.java", None, "cr1"),
        }
        links = dict(_rows(c, "SELECT id, document_id FROM document_chunks"))
        assert links["k1"] == links["k2"] == docs[("kb_file", "network_product_docs/a.md", None, None)]
        assert links["k4"] != links["k5"]
        assert links["k7"] is None, "a chunk of a deleted change must not become global"
        assert _rows(c, "SELECT change_request_id FROM document_chunks WHERE id = 'k6'") == [("cr1",)]

        indexes = {i["name"] for i in inspect(c).get_indexes("document_chunks")}
        assert "ix_document_chunks_embedding" not in indexes
        assert "idx_document_chunks_embedding_hnsw" in indexes

        # Deleting a document takes its chunks with it.
        c.execute(text("DELETE FROM knowledge_documents WHERE id = :d"),
                  {"d": docs[("kb_upload", "uploads/past_brd/b.pdf", None, None)]})
        assert _rows(c, "SELECT count(*) FROM document_chunks WHERE id = 'k3'") == [(0,)]
        c.rollback()

    _alembic(scratch_url, "downgrade", "0001")
    with engine.connect() as c:
        insp = inspect(c)
        assert "knowledge_documents" not in insp.get_table_names()
        assert "seq" not in {col["name"] for col in insp.get_columns("negotiation_messages")}
        assert "ix_document_chunks_embedding" in {i["name"] for i in insp.get_indexes("document_chunks")}
    engine.dispose()
