# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Knowledge documents, stored originals, and the conversation-log columns.

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-22

Adds:
- `blobs` (original files by content hash), `knowledge_documents` (one row per
  version of a retrieval source) and `message_attachments` (schema only).
- `document_chunks.document_id` (ON DELETE CASCADE) plus the chunk's change /
  partner scope, and drops `ix_document_chunks_embedding`, an untuned HNSW
  index that duplicates `idx_document_chunks_embedding_hnsw`.
- A unique (change, partner, kind) constraint on `negotiation_threads`. Existing
  duplicates are merged into the earliest thread first; the old -> kept id map
  is logged.
- `negotiation_messages` columns `direction`, `author_user_id`,
  `a2a_message_id`, `reply_to_id`, `draft_of_id`, `seq`, with unique
  (thread_id, seq).

Backfills one document per existing source, links the chunks, and fills `seq`,
`direction`, `author_user_id` and `a2a_message_id` on existing messages.

Postgres only, like 0001 (a pg_dump baseline). Every step checks the inspector
or uses IF [NOT] EXISTS, so it is safe to re-run.
"""
import logging

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

log = logging.getLogger("alembic.runtime.migration")

_BATCH = 10_000
_CODE_CATEGORIES = "('java_source', 'python_source', 'typescript_source', 'javascript_source')"

# A chunk's document identity, as SQL over `document_chunks c`. Must agree with
# app/rag/documents.py (source_type_for, link_unlinked_chunks).
_SOURCE_TYPE = (
    "CASE WHEN c.source_file LIKE 'uploads/%' THEN 'kb_upload' "
    f"WHEN c.doc_category IN {_CODE_CATEGORIES} THEN 'code' ELSE 'kb_file' END"
)
_ORIGIN = (
    f"CASE WHEN c.source_file NOT LIKE 'uploads/%' AND c.doc_category IN {_CODE_CATEGORIES} "
    "THEN c.metadata->>'repo_id' END"
)


def _columns(insp, table):
    return {c["name"] for c in insp.get_columns(table)}


def _indexes(insp, table):
    return {i["name"] for i in insp.get_indexes(table)}


def _uniques(insp, table):
    return {u["name"] for u in insp.get_unique_constraints(table)}


def upgrade() -> None:
    bind = op.get_bind()
    insp = sa.inspect(bind)
    tables = set(insp.get_table_names())

    if "blobs" not in tables:
        op.create_table(
            "blobs",
            sa.Column("sha256", sa.String(64), primary_key=True),
            sa.Column("size_bytes", sa.BigInteger, nullable=False),
            sa.Column("mime", sa.String(200)),
            sa.Column("storage_uri", sa.String(1000), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        )

    if "knowledge_documents" not in tables:
        op.create_table(
            "knowledge_documents",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("source_type", sa.String(30), nullable=False),
            sa.Column("source_ref", sa.String(1000), nullable=False),
            sa.Column("doc_category", sa.String(100), nullable=False),
            sa.Column("origin", sa.String(100)),
            sa.Column("title", sa.String(500)),
            sa.Column("change_request_id", sa.String(36),
                      sa.ForeignKey("change_requests.id", ondelete="CASCADE")),
            sa.Column("partner_id", sa.String(36), sa.ForeignKey("partner_agents.id", ondelete="CASCADE")),
            sa.Column("content_sha256", sa.String(64)),
            sa.Column("blob_sha256", sa.String(64), sa.ForeignKey("blobs.sha256")),
            sa.Column("status", sa.String(20), nullable=False, server_default="active"),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
            sa.Column("updated_at", sa.DateTime(timezone=True)),
        )
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_knowledge_documents_active_source ON knowledge_documents "
        "(source_type, source_ref, doc_category, coalesce(origin, ''), coalesce(change_request_id, '')) "
        "WHERE status = 'active'"
    )
    op.execute("CREATE INDEX IF NOT EXISTS ix_knowledge_documents_scope "
               "ON knowledge_documents (change_request_id, partner_id)")

    if "message_attachments" not in tables:
        op.create_table(
            "message_attachments",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("message_id", sa.String(36),
                      sa.ForeignKey("negotiation_messages.id", ondelete="CASCADE"), nullable=False),
            sa.Column("blob_sha256", sa.String(64), sa.ForeignKey("blobs.sha256"), nullable=False),
            sa.Column("filename", sa.String(500), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        )
    op.execute("CREATE INDEX IF NOT EXISTS ix_message_attachments_message_id "
               "ON message_attachments (message_id)")

    _upgrade_document_chunks(insp)
    _upgrade_threads(bind, insp)
    _upgrade_messages(insp)

    _backfill_documents(bind)
    _backfill_messages()


def _upgrade_document_chunks(insp) -> None:
    cols = _columns(insp, "document_chunks")
    if "document_id" not in cols:
        op.add_column("document_chunks", sa.Column("document_id", sa.String(36)))
        op.create_foreign_key("fk_document_chunks_document_id", "document_chunks", "knowledge_documents",
                              ["document_id"], ["id"], ondelete="CASCADE")
    if "change_request_id" not in cols:
        op.add_column("document_chunks", sa.Column("change_request_id", sa.String(36)))
    if "partner_id" not in cols:
        op.add_column("document_chunks", sa.Column("partner_id", sa.String(36)))
    op.execute("CREATE INDEX IF NOT EXISTS ix_document_chunks_document_id ON document_chunks (document_id)")
    op.execute("CREATE INDEX IF NOT EXISTS ix_document_chunks_scope "
               "ON document_chunks (change_request_id, partner_id)")
    op.execute("DROP INDEX IF EXISTS ix_document_chunks_embedding")


def _upgrade_threads(bind, insp) -> None:
    if "uq_negotiation_threads_change_partner_kind" in _uniques(insp, "negotiation_threads"):
        return
    dupes = bind.execute(sa.text(
        "SELECT id, keep_id, status FROM ("
        "  SELECT id, status, first_value(id) OVER ("
        "    PARTITION BY change_request_id, partner_id, kind ORDER BY created_at, id) AS keep_id"
        "  FROM negotiation_threads) t "
        "WHERE id <> keep_id"
    )).all()
    for dup_id, keep_id, status in dupes:
        bind.execute(sa.text("UPDATE negotiation_messages SET thread_id = :k WHERE thread_id = :d"),
                     {"k": keep_id, "d": dup_id})
        if status == "open":
            bind.execute(sa.text("UPDATE negotiation_threads SET status = 'open' WHERE id = :k"), {"k": keep_id})
        bind.execute(sa.text("DELETE FROM negotiation_threads WHERE id = :d"), {"d": dup_id})
        log.info("negotiation_threads: merged duplicate %s into %s", dup_id, keep_id)
    op.create_unique_constraint("uq_negotiation_threads_change_partner_kind", "negotiation_threads",
                                ["change_request_id", "partner_id", "kind"])


def _upgrade_messages(insp) -> None:
    cols = _columns(insp, "negotiation_messages")
    plain = {"direction": sa.String(10), "author_user_id": sa.String(36), "seq": sa.Integer}
    for name, type_ in plain.items():
        if name not in cols:
            op.add_column("negotiation_messages", sa.Column(name, type_))
    linked = {"a2a_message_id": "a2a_messages", "reply_to_id": "negotiation_messages",
              "draft_of_id": "negotiation_messages"}
    for name, target in linked.items():
        if name not in cols:
            op.add_column("negotiation_messages", sa.Column(name, sa.String(36)))
            op.create_foreign_key(f"fk_negotiation_messages_{name}", "negotiation_messages", target,
                                  [name], ["id"], ondelete="SET NULL")


def _backfill_documents(bind) -> None:
    op.execute(f"""
        INSERT INTO knowledge_documents
            (id, source_type, source_ref, doc_category, origin, title, change_request_id, status, created_at)
        SELECT gen_random_uuid()::text, g.source_type, g.source_file, g.doc_category, g.origin,
               left(regexp_replace(g.source_file, '^.*/', ''), 500), g.change_id, 'active', g.first_at
        FROM (
            SELECT c.source_file, c.doc_category, {_SOURCE_TYPE} AS source_type, {_ORIGIN} AS origin,
                   cr.id AS change_id, min(c.created_at) AS first_at
            FROM document_chunks c
            LEFT JOIN change_requests cr ON cr.id = c.metadata->>'change_request_id'
            WHERE c.document_id IS NULL
              AND (c.metadata->>'change_request_id' IS NULL OR cr.id IS NOT NULL)
            GROUP BY 1, 2, 3, 4, 5
        ) g
        ON CONFLICT DO NOTHING
    """)

    # Link in id-ordered batches so a large corpus is not one giant UPDATE.
    # Chunks scoped to a change that no longer exists stay unlinked.
    after = ""
    while True:
        last = bind.execute(sa.text(
            "SELECT max(id) FROM (SELECT id FROM document_chunks WHERE id > :after ORDER BY id LIMIT :n) b"
        ), {"after": after, "n": _BATCH}).scalar()
        if last is None:
            break
        bind.execute(sa.text(f"""
            UPDATE document_chunks c
            SET document_id = d.id, change_request_id = d.change_request_id, partner_id = d.partner_id
            FROM knowledge_documents d
            WHERE c.id > :after AND c.id <= :last AND c.document_id IS NULL
              AND d.status = 'active'
              AND d.source_type = {_SOURCE_TYPE}
              AND d.source_ref = c.source_file
              AND d.doc_category = c.doc_category
              AND coalesce(d.origin, '') = coalesce({_ORIGIN}, '')
              AND coalesce(d.change_request_id, '') = coalesce(c.metadata->>'change_request_id', '')
        """), {"after": after, "last": last})
        after = last


def _backfill_messages() -> None:
    op.execute("""
        UPDATE negotiation_messages m SET seq = r.rn
        FROM (SELECT id, row_number() OVER (PARTITION BY thread_id ORDER BY created_at, id) AS rn
              FROM negotiation_messages) r
        WHERE m.id = r.id AND NOT EXISTS (
            SELECT 1 FROM negotiation_messages s WHERE s.thread_id = m.thread_id AND s.seq IS NOT NULL)
    """)
    op.execute("""
        UPDATE negotiation_messages SET direction = CASE role
            WHEN 'partner' THEN 'inbound' WHEN 'po_approved' THEN 'outbound' ELSE 'internal' END
        WHERE direction IS NULL
    """)
    op.execute("UPDATE negotiation_messages SET author_user_id = approved_by "
               "WHERE author_user_id IS NULL AND approved_by IS NOT NULL")
    # A partner message's A2A row carries the same correlation id in its payload
    # (top level, or under `payload` for the wrapped envelope).
    op.execute("""
        UPDATE negotiation_messages m SET a2a_message_id = x.a2a_id
        FROM (
            SELECT DISTINCT ON (m2.id) m2.id AS message_id, a.id AS a2a_id
            FROM negotiation_messages m2
            JOIN negotiation_threads t ON t.id = m2.thread_id
            JOIN a2a_messages a ON a.partner_id = t.partner_id
                AND a.change_request_id = t.change_request_id
                AND a.direction = 'inbound'
                AND coalesce(a.payload->'payload'->>'correlation_id', a.payload->>'correlation_id')
                    = m2.correlation_id
            WHERE m2.role = 'partner' AND m2.correlation_id IS NOT NULL AND m2.a2a_message_id IS NULL
            ORDER BY m2.id, a.created_at
        ) x
        WHERE m.id = x.message_id
    """)
    # The same links the before_flush hook in app/models/phase_c.py makes for new
    # rows: a draft or sent reply points at the latest earlier partner message with
    # its correlation id (or counter-proposal); a sent reply also at its draft.
    for column, key, source_role, which in (
        ("reply_to_id", "correlation_id", "partner",
         "m.role IN ('ai_draft', 'po_approved') AND m.correlation_id IS NOT NULL"),
        ("reply_to_id", "counter_proposal_id", "partner",
         "m.role IN ('ai_draft', 'po_approved') AND m.correlation_id IS NULL AND m.counter_proposal_id IS NOT NULL"),
        ("draft_of_id", "correlation_id", "ai_draft",
         "m.role = 'po_approved' AND m.correlation_id IS NOT NULL"),
    ):
        op.execute(f"""
            UPDATE negotiation_messages m SET {column} = (
                SELECT s.id FROM negotiation_messages s
                WHERE s.thread_id = m.thread_id AND s.role = '{source_role}'
                  AND s.{key} = m.{key} AND s.seq < m.seq
                ORDER BY s.seq DESC LIMIT 1)
            WHERE m.{column} IS NULL AND {which}
        """)
    op.execute("ALTER TABLE negotiation_messages DROP CONSTRAINT IF EXISTS uq_negotiation_messages_thread_seq")
    op.create_unique_constraint("uq_negotiation_messages_thread_seq", "negotiation_messages", ["thread_id", "seq"])


def downgrade() -> None:
    op.execute("ALTER TABLE negotiation_messages DROP CONSTRAINT IF EXISTS uq_negotiation_messages_thread_seq")
    for name in ("a2a_message_id", "reply_to_id", "draft_of_id"):
        op.execute(f"ALTER TABLE negotiation_messages DROP CONSTRAINT IF EXISTS fk_negotiation_messages_{name}")
    for name in ("direction", "author_user_id", "a2a_message_id", "reply_to_id", "draft_of_id", "seq"):
        op.execute(f"ALTER TABLE negotiation_messages DROP COLUMN IF EXISTS {name}")
    # Merged duplicate threads are not split back apart.
    op.execute("ALTER TABLE negotiation_threads DROP CONSTRAINT IF EXISTS uq_negotiation_threads_change_partner_kind")

    op.execute("CREATE INDEX IF NOT EXISTS ix_document_chunks_embedding "
               "ON document_chunks USING hnsw (embedding vector_cosine_ops)")
    op.execute("DROP INDEX IF EXISTS ix_document_chunks_scope")
    op.execute("DROP INDEX IF EXISTS ix_document_chunks_document_id")
    op.execute("ALTER TABLE document_chunks DROP CONSTRAINT IF EXISTS fk_document_chunks_document_id")
    for name in ("document_id", "change_request_id", "partner_id"):
        op.execute(f"ALTER TABLE document_chunks DROP COLUMN IF EXISTS {name}")

    op.execute("DROP TABLE IF EXISTS message_attachments")
    op.execute("DROP TABLE IF EXISTS knowledge_documents")
    op.execute("DROP TABLE IF EXISTS blobs")
