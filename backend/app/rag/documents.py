# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Versioned source documents for retrieval chunks.

A chunk's `source_file` equals its document's `source_ref`. Writers that know
their source (knowledge-base ingest, uploads) call `open_version` before adding
chunks. Code ingestion writes chunks first and calls `link_unlinked_chunks`
afterwards, which also covers any other writer that predates documents.
"""
import logging
from pathlib import PurePosixPath

from sqlalchemy import update
from sqlalchemy.orm import Session

from app.models.change_request import ChangeRequest
from app.models.document_chunk import CODE_SOURCE_CATEGORIES, DocumentChunk
from app.models.knowledge_document import DocumentStatus, KnowledgeDocument, SourceType
from app.rag.ingestion import UPLOAD_PREFIX

logger = logging.getLogger(__name__)
_LINK_BATCH = 1000


def source_type_for(source_file: str, doc_category: str) -> str:
    if source_file.startswith(UPLOAD_PREFIX):
        return SourceType.KB_UPLOAD
    if doc_category in CODE_SOURCE_CATEGORIES:
        return SourceType.CODE
    return SourceType.KB_FILE


def active_document(
    db: Session, source_type: str, source_ref: str, doc_category: str,
    *, origin: str | None = None, change_request_id: str | None = None,
) -> KnowledgeDocument | None:
    return db.query(KnowledgeDocument).filter(
        KnowledgeDocument.source_type == source_type,
        KnowledgeDocument.source_ref == source_ref,
        KnowledgeDocument.doc_category == doc_category,
        KnowledgeDocument.origin.is_(None) if origin is None else KnowledgeDocument.origin == origin,
        KnowledgeDocument.change_request_id.is_(None) if change_request_id is None
        else KnowledgeDocument.change_request_id == change_request_id,
        KnowledgeDocument.status == DocumentStatus.ACTIVE,
    ).first()


def open_version(
    db: Session, *, source_type: str, source_ref: str, doc_category: str,
    title: str | None = None, content_sha256: str | None = None, blob_sha256: str | None = None,
    origin: str | None = None, change_request_id: str | None = None, partner_id: str | None = None,
) -> KnowledgeDocument:
    """Make a new active version of this source, superseding the current one. Flushes.

    The superseded version's chunks are left for the caller to purge once the
    new chunks are in, so the swap commits as one transaction.
    """
    current = active_document(db, source_type, source_ref, doc_category,
                              origin=origin, change_request_id=change_request_id)
    if current is not None:
        current.status = DocumentStatus.SUPERSEDED
        db.flush()
    doc = KnowledgeDocument(
        source_type=source_type, source_ref=source_ref, doc_category=doc_category,
        title=title or PurePosixPath(source_ref).name, content_sha256=content_sha256,
        blob_sha256=blob_sha256, origin=origin, change_request_id=change_request_id,
        partner_id=partner_id, status=DocumentStatus.ACTIVE,
    )
    db.add(doc)
    db.flush()
    return doc


def mark_deleted(db: Session, chunk_ids: list[str]) -> None:
    """Mark the active documents behind these chunks deleted. Flushes; the caller purges and commits."""
    doc_ids = {row[0] for row in db.query(DocumentChunk.document_id)
               .filter(DocumentChunk.id.in_(chunk_ids), DocumentChunk.document_id.isnot(None))
               .distinct()}
    if doc_ids:
        db.execute(update(KnowledgeDocument)
                   .where(KnowledgeDocument.id.in_(doc_ids), KnowledgeDocument.status == DocumentStatus.ACTIVE)
                   .values(status=DocumentStatus.DELETED))
        db.flush()


def link_unlinked_chunks(db: Session) -> int:
    """Attach every chunk that has no document to one, creating documents as needed. Commits.

    Chunks group by path, category, repository and change. A group reuses the
    active document with the same identity, so re-indexing a code file keeps
    its document. Returns the number of chunks linked.
    """
    groups: dict[tuple, list[str]] = {}
    rows = db.query(DocumentChunk.id, DocumentChunk.source_file, DocumentChunk.doc_category,
                    DocumentChunk.metadata_).filter(DocumentChunk.document_id.is_(None))
    for chunk_id, source_file, doc_category, meta in rows:
        meta = meta or {}
        source_type = source_type_for(source_file, doc_category)
        origin = meta.get("repo_id") if source_type == SourceType.CODE else None
        groups.setdefault((source_type, source_file, doc_category, origin,
                           meta.get("change_request_id")), []).append(chunk_id)

    change_ids = {key[4] for key in groups if key[4]}
    live_changes = {row[0] for row in db.query(ChangeRequest.id).filter(ChangeRequest.id.in_(change_ids))}
    linked = 0
    for (source_type, source_ref, doc_category, origin, change_id), chunk_ids in groups.items():
        if change_id and change_id not in live_changes:
            # Left unlinked rather than made global: these chunks belong to a deleted change.
            logger.warning("Not linking %d chunk(s) of %s: change %s no longer exists",
                           len(chunk_ids), source_ref, change_id)
            continue
        doc = active_document(db, source_type, source_ref, doc_category,
                              origin=origin, change_request_id=change_id)
        if doc is None:
            doc = open_version(db, source_type=source_type, source_ref=source_ref,
                               doc_category=doc_category, origin=origin, change_request_id=change_id)
        for start in range(0, len(chunk_ids), _LINK_BATCH):
            db.execute(update(DocumentChunk)
                       .where(DocumentChunk.id.in_(chunk_ids[start:start + _LINK_BATCH]))
                       .values(document_id=doc.id, change_request_id=doc.change_request_id,
                               partner_id=doc.partner_id))
        linked += len(chunk_ids)
    db.commit()
    return linked
