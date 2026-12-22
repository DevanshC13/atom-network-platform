# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Source documents behind the retrieval chunks, and the stored originals.

A `KnowledgeDocument` is one version of one source: a knowledge-base file, an
upload, a code file, and later a conversation message. Its chunks point at it
and go with it (`document_chunks.document_id`, ON DELETE CASCADE). Replacing a
source marks the old version `superseded` instead of overwriting it, so at most
one version per source is `active` (enforced by a partial unique index).

A source is identified by type, ref and category, plus `origin` (the
repository a code file was indexed from) and the change it is scoped to: the
same path can be indexed from several repositories, or per change.
"""
from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, Index, String, func, text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.models.base import TimestampMixin, generate_uuid, utcnow


class SourceType:
    KB_FILE = "kb_file"
    KB_UPLOAD = "kb_upload"
    CHANGE_ARTIFACT = "change_artifact"
    CONVERSATION = "conversation"
    CODE = "code"


class DocumentStatus:
    ACTIVE = "active"
    SUPERSEDED = "superseded"
    DELETED = "deleted"


class Blob(Base):
    """An original file, stored once by content hash (see services/blob_store.py)."""
    __tablename__ = "blobs"

    sha256: Mapped[str] = mapped_column(String(64), primary_key=True)
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False)
    mime: Mapped[str | None] = mapped_column(String(200), nullable=True)
    storage_uri: Mapped[str] = mapped_column(String(1000), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)


class KnowledgeDocument(Base, TimestampMixin):
    __tablename__ = "knowledge_documents"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    source_type: Mapped[str] = mapped_column(String(30), nullable=False)
    source_ref: Mapped[str] = mapped_column(String(1000), nullable=False)
    doc_category: Mapped[str] = mapped_column(String(100), nullable=False)
    origin: Mapped[str | None] = mapped_column(String(100), nullable=True)
    title: Mapped[str | None] = mapped_column(String(500), nullable=True)
    change_request_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("change_requests.id", ondelete="CASCADE"), nullable=True)
    partner_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("partner_agents.id", ondelete="CASCADE"), nullable=True)
    content_sha256: Mapped[str | None] = mapped_column(String(64), nullable=True)
    blob_sha256: Mapped[str | None] = mapped_column(String(64), ForeignKey("blobs.sha256"), nullable=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default=DocumentStatus.ACTIVE)

    __table_args__ = (
        Index(
            "uq_knowledge_documents_active_source",
            "source_type", "source_ref", "doc_category",
            func.coalesce(text("origin"), ""), func.coalesce(text("change_request_id"), ""),
            unique=True,
            postgresql_where=text("status = 'active'"),
            sqlite_where=text("status = 'active'"),
        ),
        Index("ix_knowledge_documents_scope", "change_request_id", "partner_id"),
    )


class MessageAttachment(Base):
    """A file attached to a conversation message. Schema only; nothing writes it yet."""
    __tablename__ = "message_attachments"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    message_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("negotiation_messages.id", ondelete="CASCADE"), nullable=False, index=True)
    blob_sha256: Mapped[str] = mapped_column(String(64), ForeignKey("blobs.sha256"), nullable=False)
    filename: Mapped[str] = mapped_column(String(500), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
