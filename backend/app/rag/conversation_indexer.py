# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Make negotiation messages retrievable, scoped to their change and partner.

What is indexed: messages written by a partner or sent by the authority
(`partner`, `po_approved`) that carry free text. AI drafts were never sent,
and structured events (counters, blockers, decisions) have their own records.

Each message becomes one `knowledge_documents` row (`source_type`
`conversation`, `source_ref` `nm:<message id>`, which is also the stable
citation id) with the change and partner of its thread, so only a retrieval
scoped to that partner can see it (app/rag/scope.py).

A sent answer is indexed together with the question it replies to
(`reply_to_id`). On its own an answer rarely repeats the question's words
("Only from 203.0.113.0/24." for "which IP ranges?"), so it ranked below the
question or was dropped by the keyword-overlap filter. The citation stays
the answer's own id.

`reindex_missing` is the only trigger: a Celery beat sweep runs it every
minute and indexes whatever has no document yet, so a crash or an embedding
outage just means the next sweep picks the message up.
"""
from __future__ import annotations

import logging

from sqlalchemy import and_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.change_request import ChangeRequest
from app.models.document_chunk import DocCategory, DocumentChunk
from app.models.knowledge_document import DocumentStatus, KnowledgeDocument, SourceType
from app.models.phase_c import NegotiationMessage, NegotiationRole, NegotiationThread, PartnerAgent
from app.rag.documents import open_version

logger = logging.getLogger(__name__)

SOURCE_PREFIX = "nm:"
ONE_CHUNK_MAX_CHARS = 1500
QUESTION_MAX_CHARS = 600
REDACTED = "[removed at the partner's request]"
_INDEXED_ROLES = (NegotiationRole.PARTNER, NegotiationRole.PO_APPROVED)


def _source_ref(message_id: str) -> str:
    return f"{SOURCE_PREFIX}{message_id}"


def _pieces(text: str) -> list[str]:
    # Not chunk_file's splitter alone: it drops text under 80 characters, and
    # "Confirmed, go ahead." is exactly the kind of reply worth finding.
    if len(text) <= ONE_CHUNK_MAX_CHARS:
        return [text]
    from app.rag.chunking import _get_fallback_splitter
    return [p.strip() for p in _get_fallback_splitter().split_text(text) if p.strip()]


def _questions(db: Session, messages: list[NegotiationMessage]) -> dict[str, str]:
    """The partner question each sent answer replies to, trimmed, by question id."""
    ids = {m.reply_to_id for m in messages if m.reply_to_id and m.role == NegotiationRole.PO_APPROVED}
    if not ids:
        return {}
    found = {}
    for qid, content in db.execute(
            select(NegotiationMessage.id, NegotiationMessage.content)
            .where(NegotiationMessage.id.in_(ids), NegotiationMessage.role == NegotiationRole.PARTNER)):
        text = (content or "").strip()
        if text and text != REDACTED:
            found[qid] = text if len(text) <= QUESTION_MAX_CHARS else text[:QUESTION_MAX_CHARS].rstrip() + "…"
    return found


def _missing(db: Session, limit: int) -> list[str]:
    """Indexable messages with no document of any status (a deleted one is an erasure tombstone)."""
    doc = KnowledgeDocument
    rows = db.execute(
        select(NegotiationMessage.id)
        .outerjoin(doc, and_(doc.source_type == SourceType.CONVERSATION,
                             doc.source_ref == SOURCE_PREFIX + NegotiationMessage.id))
        .where(doc.id.is_(None),
               NegotiationMessage.role.in_(_INDEXED_ROLES),
               NegotiationMessage.event_kind.is_(None),
               NegotiationMessage.content != REDACTED)
        .order_by(NegotiationMessage.created_at)
        .limit(limit)
    )
    return [row[0] for row in rows]


def index_messages(db: Session, message_ids: list[str]) -> int:
    """Index these messages (already-indexed or ineligible ones are skipped). Commits. Returns messages indexed."""
    from app.rag.embeddings import embed_texts

    rows = db.execute(
        select(NegotiationMessage, NegotiationThread, PartnerAgent.name, ChangeRequest.title)
        .join(NegotiationThread, NegotiationThread.id == NegotiationMessage.thread_id)
        .join(PartnerAgent, PartnerAgent.id == NegotiationThread.partner_id)
        .join(ChangeRequest, ChangeRequest.id == NegotiationThread.change_request_id)
        .where(NegotiationMessage.id.in_(message_ids),
               NegotiationMessage.role.in_(_INDEXED_ROLES),
               NegotiationMessage.event_kind.is_(None))
    ).all()
    questions = _questions(db, [m for m, *_ in rows])

    indexed = 0
    for msg, thread, partner_name, change_title in rows:
        body = (msg.content or "").strip()
        if not body or body == REDACTED:
            continue
        header = f"[{partner_name} / {change_title or thread.change_request_id} / {msg.created_at:%Y-%m-%d}]"
        question = questions.get(msg.reply_to_id)
        prefix = f"{header}\nQuestion: {question}\nAnswer: " if question else f"{header}\n"
        texts = [prefix + piece for piece in _pieces(body)]
        vectors = embed_texts(texts)
        if any(not any(v) for v in vectors):
            # embed_texts answers a failure with a zero vector, which no query can
            # ever match. Leave the message undocumented so the next sweep retries.
            logger.warning("conversation index: embedding failed for message %s; will retry", msg.id)
            continue
        try:
            with db.begin_nested():
                doc = open_version(
                    db, source_type=SourceType.CONVERSATION, source_ref=_source_ref(msg.id),
                    doc_category=DocCategory.CONVERSATION, title=f"{partner_name}: {body[:80]}",
                    change_request_id=thread.change_request_id, partner_id=thread.partner_id,
                )
                for i, (text, vector) in enumerate(zip(texts, vectors)):
                    db.add(DocumentChunk(
                        source_file=doc.source_ref, doc_category=DocCategory.CONVERSATION,
                        content=text, embedding=vector, chunk_index=i, document_id=doc.id,
                        change_request_id=doc.change_request_id, partner_id=doc.partner_id,
                        metadata_={"message_id": msg.id, "thread_kind": thread.kind,
                                   "role": msg.role.value, "sent_at": msg.created_at.isoformat(),
                                   "reply_to_id": msg.reply_to_id if question else None},
                    ))
        except IntegrityError:
            logger.info("conversation index: message %s was indexed concurrently", msg.id)
            continue
        indexed += 1
    db.commit()
    if indexed:
        from app.rag.purge import _invalidate_bm25
        _invalidate_bm25()   # the in-memory BM25 index only sees new chunks after a generation bump
    return indexed


def reindex_missing(db: Session, limit: int = 200) -> int:
    """Index up to `limit` messages that have no document yet. Commits."""
    ids = _missing(db, limit)
    return index_messages(db, ids) if ids else 0


def erase_partner_conversations(db: Session, partner_id: str) -> dict:
    """Remove a partner's conversations from retrieval and redact the stored text. Commits.

    Leaves the documents as `deleted` tombstones and the messages as
    `REDACTED`, so the indexer never brings them back. The copies inside the
    A2A audit log (`a2a_messages.payload`) are not touched: their integrity
    hashes are the record of what was received.
    """
    from app.rag.purge import purge_chunks

    doc_ids = [row[0] for row in db.execute(select(KnowledgeDocument.id).where(
        KnowledgeDocument.source_type == SourceType.CONVERSATION,
        KnowledgeDocument.partner_id == partner_id))]
    chunk_ids = [row[0] for row in db.execute(
        select(DocumentChunk.id).where(DocumentChunk.document_id.in_(doc_ids)))] if doc_ids else []
    if doc_ids:
        db.execute(update(KnowledgeDocument).where(KnowledgeDocument.id.in_(doc_ids))
                   .values(status=DocumentStatus.DELETED))
    thread_ids = select(NegotiationThread.id).where(NegotiationThread.partner_id == partner_id)
    redacted = db.execute(update(NegotiationMessage)
                          .where(NegotiationMessage.thread_id.in_(thread_ids))
                          .values(content=REDACTED, ai_draft=None)).rowcount
    db.flush()
    if chunk_ids:
        purge_chunks(db, chunk_ids)   # commits, and drops snapshot / graph / BM25 copies
    else:
        db.commit()
    return {"documents": len(doc_ids), "chunks": len(chunk_ids), "messages_redacted": redacted}
