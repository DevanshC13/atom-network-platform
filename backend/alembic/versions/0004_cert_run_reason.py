# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Who started a certification attempt, and why.

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-28

Each attempt is a `cert_runs` row. `dispatched_by` says whether an operator or
the automatic loop started it, but not which operator or why. The console's
"Start Attempt N" asks for a reason; it is stored here with the user.

Inspector-gated, so it is safe to re-run.
"""
import sqlalchemy as sa
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("cert_runs")}
    if "reason" not in cols:
        op.add_column("cert_runs", sa.Column("reason", sa.Text(), nullable=True))
    if "started_by_user_id" not in cols:
        op.add_column("cert_runs", sa.Column("started_by_user_id", sa.String(36), nullable=True))


def downgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("cert_runs")}
    for name in ("started_by_user_id", "reason"):
        if name in cols:
            op.drop_column("cert_runs", name)
