# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT
"""Delete knowledge chunks together with the copies other stores keep of them.

Deleting a ``document_chunks`` row used to leave its text behind in three places:
the retrieval snapshots in ``change_request_contexts.retrieved_chunks``, the
knowledge-graph nodes keyed on the chunk id, and every worker's in-memory BM25
index. Every delete path goes through :func:`purge_chunks` so a removed document
is actually gone from retrieval.
"""
from __future__ import annotations

import logging
from collections.abc import Iterable

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models.change_request_context import ChangeRequestContext
from app.models.document_chunk import DocumentChunk

logger = logging.getLogger(__name__)

_BATCH = 1000


def _batches(ids: list[str]) -> Iterable[list[str]]:
    for i in range(0, len(ids), _BATCH):
        yield ids[i:i + _BATCH]


def _drop_from_snapshots(db: Session, gone: set[str]) -> int:
    touched = 0
    rows = db.query(ChangeRequestContext).filter(ChangeRequestContext.retrieved_chunks.isnot(None)).all()
    for row in rows:
        kept = [c for c in row.retrieved_chunks if not (isinstance(c, dict) and c.get("id") in gone)]
        if len(kept) != len(row.retrieved_chunks):
            row.retrieved_chunks = kept
            touched += 1
    return touched


def _drop_graph_nodes(db: Session, ids: list[str]) -> None:
    # Runs after the chunk delete is committed: a failing AGE call rolls the session back.
    if not settings.use_kg_ingestion:
        return
    from app.kg.client import escape_cypher_literal, is_age_available, run_cypher
    if not is_age_available(db):
        return
    try:
        for batch in _batches(ids):
            listed = ", ".join(escape_cypher_literal(i) for i in batch)
            run_cypher(db, f"MATCH (n) WHERE n.chunk_id IN [{listed}] DETACH DELETE n")
        db.commit()
    except SQLAlchemyError:
        db.rollback()
        logger.warning("purge: graph nodes for %d chunk(s) were not removed", len(ids), exc_info=True)


def _invalidate_bm25() -> None:
    import redis
    try:
        redis.from_url(settings.redis_url, socket_timeout=0.5).incr("bm25:generation")
    except (redis.RedisError, ValueError):
        logger.warning("purge: BM25 index not invalidated; it stays stale until the next ingest or restart")


def purge_chunks(db: Session, ids: Iterable[str]) -> int:
    """Delete these chunks and their derived copies. Commits. Returns chunks deleted."""
    ids = list(dict.fromkeys(ids))
    if not ids:
        return 0
    deleted = 0
    for batch in _batches(ids):
        deleted += db.query(DocumentChunk).filter(DocumentChunk.id.in_(batch)).delete(synchronize_session=False)
    snapshots = _drop_from_snapshots(db, set(ids))
    db.commit()
    _drop_graph_nodes(db, ids)
    _invalidate_bm25()
    logger.info("purge: %d chunk(s) deleted, %d context snapshot(s) updated", deleted, snapshots)
    return deleted
