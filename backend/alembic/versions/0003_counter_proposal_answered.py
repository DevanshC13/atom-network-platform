# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""The `answered` counter-proposal status.

Revision ID: 0003
Revises: 0002
Create Date: 2026-12-23

A reply to a partner's chat line settles the counter-proposal copy minted for
it. That used to set `accepted`, so every answer, a refusal included, read as
the Authority accepting the partner's ask. `answered` records that it was
answered and nothing more.

Postgres only, like 0001. ADD VALUE IF NOT EXISTS makes it safe to re-run.
Postgres cannot drop an enum value, so the downgrade maps `answered` rows back
to `accepted` and leaves the value in the type.
"""
import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    # ADD VALUE cannot be used in the same transaction that then uses the value;
    # nothing here uses it, and an autocommit block keeps older servers happy.
    with op.get_context().autocommit_block():
        op.execute("ALTER TYPE counterproposalstatus ADD VALUE IF NOT EXISTS 'answered'")


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute(sa.text("UPDATE counter_proposals SET status = 'accepted' WHERE status = 'answered'"))
