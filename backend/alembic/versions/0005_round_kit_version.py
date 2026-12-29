# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""The kit version a negotiation round belongs to, and who sent each kit.

Revision ID: 0005
Revises: 0004
Create Date: 2026-12-29

A round was assumed to be its kit version (round N == vN). "Continue" breaks
that: it opens round N+1 on the same version, so when v(N+1) is later sent its
round number already exists and no feedback window opens. Each round now
records its version; a new version opens the next round number.

Existing rows: a round numbered above the change's current version can only
be a "Continue" round on that version, so the backfill is
least(round_number, negotiation_version).

`a2a_messages.sent_by_user_id` records the user who sent an outbound kit, so
version history can show each send and who made it.

Inspector-gated, so it is safe to re-run.
"""
import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("negotiation_round_states")}
    if "kit_version" not in cols:
        op.add_column("negotiation_round_states", sa.Column("kit_version", sa.Integer(), nullable=True))
    op.execute(
        "UPDATE negotiation_round_states SET kit_version = ("
        " SELECT CASE WHEN COALESCE(c.negotiation_version, 1) < negotiation_round_states.round_number"
        " THEN COALESCE(c.negotiation_version, 1) ELSE negotiation_round_states.round_number END"
        " FROM change_requests c WHERE c.id = negotiation_round_states.change_request_id)"
        " WHERE kit_version IS NULL"
    )
    msg_cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("a2a_messages")}
    if "sent_by_user_id" not in msg_cols:
        op.add_column("a2a_messages", sa.Column("sent_by_user_id", sa.String(36), nullable=True))


def downgrade() -> None:
    msg_cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("a2a_messages")}
    if "sent_by_user_id" in msg_cols:
        op.drop_column("a2a_messages", "sent_by_user_id")
    cols = {c["name"] for c in sa.inspect(op.get_bind()).get_columns("negotiation_round_states")}
    if "kit_version" in cols:
        op.drop_column("negotiation_round_states", "kit_version")
