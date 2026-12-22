# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Conversation indexing: which messages become retrievable, under whose scope,
what an embedding outage does, and that erasure leaves nothing behind."""
from __future__ import annotations

import os
import subprocess
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from app.models.document_chunk import DocCategory, DocumentChunk
from app.models.phase_c import NegotiationMessage, NegotiationRole, NegotiationThread

VEC = [0.1] * 768


def _seed(s):
    from app.models.change_request import ChangeRequest
    from app.models.phase_c import PartnerAgent

    s.add(ChangeRequest(id="cr-1", initial_prompt="p", created_by="u", title="Escalation API"))
    for pid, name in (("p-1", "Olive Bank"), ("p-2", "Teal Bank")):
        s.add(PartnerAgent(id=pid, name=name))
        s.add(NegotiationThread(id=f"t-{pid}", change_request_id="cr-1", partner_id=pid, kind="general"))
    s.flush()

    def msg(mid, pid, role, content, **kw):
        s.add(NegotiationMessage(id=mid, thread_id=f"t-{pid}", role=role, content=content, **kw))
    msg("q1", "p-1", NegotiationRole.PARTNER, "Does the escalation API need a separate callback endpoint?", correlation_id="c-1")
    msg("d1", "p-1", NegotiationRole.AI_DRAFT, "Draft: reuse the dispute callback.")
    msg("a1", "p-1", NegotiationRole.PO_APPROVED, "Confirmed.", correlation_id="c-1")
    msg("e1", "p-1", NegotiationRole.PARTNER, "Release freeze until January.", event_kind="proposal")
    msg("q2", "p-2", NegotiationRole.PARTNER, "Does the escalation API need a separate callback endpoint?")
    s.commit()


@pytest.fixture
def db(monkeypatch):
    from app.core.database import Base
    from app.models.change_request import ChangeRequest
    from app.models.change_request_context import ChangeRequestContext
    from app.models.knowledge_document import KnowledgeDocument
    from app.models.phase_c import PartnerAgent
    from app.rag import embeddings, purge

    monkeypatch.setattr(embeddings, "embed_texts", lambda texts: [VEC for _ in texts])
    bumps = []
    monkeypatch.setattr(purge, "_invalidate_bm25", lambda: bumps.append(1))
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine, tables=[t.__table__ for t in (
        ChangeRequest, PartnerAgent, NegotiationThread, NegotiationMessage,
        KnowledgeDocument, DocumentChunk, ChangeRequestContext)])
    s = sessionmaker(bind=engine, expire_on_commit=False)()
    _seed(s)
    s.info["bm25_bumps"] = bumps
    yield s
    s.close()


def _indexed(db):
    return sorted(c.metadata_["message_id"] for c in db.query(DocumentChunk))


def test_only_sent_free_text_is_indexed_once(db):
    from app.rag.conversation_indexer import reindex_missing

    assert reindex_missing(db) == 3
    assert _indexed(db) == ["a1", "q1", "q2"], "drafts and structured events stay out"
    assert db.info["bm25_bumps"], "new chunks must reach the in-memory BM25 index"
    assert reindex_missing(db) == 0


def test_chunks_carry_the_threads_scope_and_a_readable_header(db):
    from app.rag.conversation_indexer import reindex_missing
    from app.rag.scope import RetrievalScope, allowed_ids

    reindex_missing(db)
    q1 = db.query(DocumentChunk).filter(DocumentChunk.source_file == "nm:q1").one()
    assert (q1.change_request_id, q1.partner_id, q1.doc_category) == ("cr-1", "p-1", DocCategory.CONVERSATION)
    assert q1.content.startswith("[Olive Bank / Escalation API / ")

    ids = [c.id for c in db.query(DocumentChunk)]
    sees = {c.source_file for c in db.query(DocumentChunk).filter(
        DocumentChunk.id.in_(allowed_ids(db, ids, RetrievalScope("cr-1", "p-1"))))}
    assert sees == {"nm:q1", "nm:a1"}
    assert allowed_ids(db, ids, None) == set(), "no scope means no partner conversation"


def test_a_sent_answer_carries_the_question_it_answers(db):
    from app.rag.conversation_indexer import reindex_missing

    db.add(NegotiationMessage(id="a2", thread_id="t-p-2", role=NegotiationRole.PO_APPROVED, content="Not needed."))
    db.commit()
    reindex_missing(db)
    a1 = db.query(DocumentChunk).filter(DocumentChunk.source_file == "nm:a1").one()
    assert "Question: Does the escalation API need a separate callback endpoint?\nAnswer: Confirmed." in a1.content
    assert a1.metadata_["reply_to_id"] == "q1"
    a2 = db.query(DocumentChunk).filter(DocumentChunk.source_file == "nm:a2").one()
    assert "Question:" not in a2.content and a2.metadata_["reply_to_id"] is None, "unlinked answers stand alone"
    q1 = db.query(DocumentChunk).filter(DocumentChunk.source_file == "nm:q1").one()
    assert "Answer:" not in q1.content, "the question is still indexed on its own"


def test_a_long_question_is_trimmed_in_the_answers_chunk(db):
    from app.rag.conversation_indexer import QUESTION_MAX_CHARS, reindex_missing

    db.add(NegotiationMessage(id="q9", thread_id="t-p-1", role=NegotiationRole.PARTNER,
                              content="word " * QUESTION_MAX_CHARS, correlation_id="c-9"))
    db.add(NegotiationMessage(id="a9", thread_id="t-p-1", role=NegotiationRole.PO_APPROVED,
                              content="Short answer.", correlation_id="c-9"))
    db.commit()
    reindex_missing(db)
    a9 = db.query(DocumentChunk).filter(DocumentChunk.source_file == "nm:a9").one()
    question = a9.content.split("Question: ", 1)[1].split("\nAnswer: ")[0]
    assert len(question) <= QUESTION_MAX_CHARS + 1 and question.endswith("…")


def test_a_failed_embedding_leaves_the_message_for_the_next_sweep(db, monkeypatch):
    from app.rag import conversation_indexer, embeddings

    monkeypatch.setattr(embeddings, "embed_texts", lambda texts: [[0.0] * 768 for _ in texts])
    assert conversation_indexer.reindex_missing(db) == 0
    assert db.query(DocumentChunk).count() == 0

    monkeypatch.setattr(embeddings, "embed_texts", lambda texts: [VEC for _ in texts])
    assert conversation_indexer.reindex_missing(db) == 3


def test_a_long_message_is_split_and_a_short_one_kept_whole(db):
    from app.rag.conversation_indexer import ONE_CHUNK_MAX_CHARS, reindex_missing

    db.add(NegotiationMessage(id="long", thread_id="t-p-1", role=NegotiationRole.PARTNER,
                              content="The callback must be idempotent. " * (ONE_CHUNK_MAX_CHARS // 20)))
    db.commit()
    reindex_missing(db)
    assert db.query(DocumentChunk).filter(DocumentChunk.source_file == "nm:long").count() > 1
    assert db.query(DocumentChunk).filter(DocumentChunk.source_file == "nm:a1").one().content.endswith("Confirmed.")


def test_erasure_removes_chunks_and_snapshots_and_is_not_undone(db):
    from app.models.change_request_context import ChangeRequestContext
    from app.models.knowledge_document import KnowledgeDocument
    from app.rag.conversation_indexer import REDACTED, erase_partner_conversations, reindex_missing

    reindex_missing(db)
    p1_chunks = [c.id for c in db.query(DocumentChunk).filter(DocumentChunk.partner_id == "p-1")]
    ctx = ChangeRequestContext(change_request_id="cr-1", last_refreshed_at=datetime.now(timezone.utc),
                               retrieved_chunks=[{"id": cid, "content": "x"} for cid in p1_chunks])
    db.add(ctx)
    db.commit()

    result = erase_partner_conversations(db, "p-1")
    assert result["chunks"] == 2 and result["messages_redacted"] == 4
    db.refresh(ctx)
    assert ctx.retrieved_chunks == []
    assert _indexed(db) == ["q2"], "the other partner is untouched"
    assert {d.status for d in db.query(KnowledgeDocument).filter_by(partner_id="p-1")} == {"deleted"}
    assert {m.content for m in db.query(NegotiationMessage).filter_by(thread_id="t-p-1")} == {REDACTED}
    assert reindex_missing(db) == 0, "erased messages must not be indexed again"


# ── Postgres: real hybrid search over indexed messages ──────────────────────

DATABASE_URL = os.environ.get("DATABASE_URL", "")


@pytest.mark.skipif(not DATABASE_URL.startswith("postgresql"), reason="needs pgvector and tsvector")
def test_indexed_conversations_are_found_only_in_their_partners_scope(monkeypatch):
    from app.core.config import settings
    from app.rag import bm25_search, embeddings, hybrid_search, purge
    from app.rag.conversation_indexer import erase_partner_conversations, reindex_missing
    from app.rag.scope import RetrievalScope

    name = f"conv_{uuid.uuid4().hex[:10]}"
    admin = create_engine(DATABASE_URL, isolation_level="AUTOCOMMIT")
    with admin.connect() as c:
        c.execute(text(f'CREATE DATABASE "{name}"'))
    url = make_url(DATABASE_URL).set(database=name).render_as_string(hide_password=False)
    engine = create_engine(url)
    try:
        subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], check=True, capture_output=True,
                       cwd=Path(__file__).resolve().parents[2], env={**os.environ, "DATABASE_URL": url})
        s = sessionmaker(bind=engine, expire_on_commit=False)()
        with engine.begin() as c:
            c.execute(text("INSERT INTO users (id, username, email, password_hash, role, is_active, created_at) "
                           "VALUES ('u', 'u', 'u@example.test', 'x', 'admin', true, now())"))
            c.execute(text("INSERT INTO change_requests (id, initial_prompt, created_by, status, created_at) "
                           "VALUES ('cr-1', 'p', 'u', 'completed', now())"))
        with engine.begin() as c:
            for pid, pname in (("p-1", "Olive Bank"), ("p-2", "Teal Bank")):
                c.execute(text("INSERT INTO partner_agents (id, name, partner_type) "
                               "VALUES (:id, :n, '[\"participant\"]')"), {"id": pid, "n": pname})
                c.execute(text("INSERT INTO negotiation_threads (id, change_request_id, partner_id, kind, status, "
                               "created_at) VALUES (:t, 'cr-1', :p, 'general', 'open', now())"),
                          {"t": f"t-{pid}", "p": pid})
        for pid in ("p-1", "p-2"):
            s.add(NegotiationMessage(id=f"q-{pid}", thread_id=f"t-{pid}", role=NegotiationRole.PARTNER,
                                     content="Does the escalation callback need its own endpoint?"))
        s.commit()

        monkeypatch.setattr(embeddings, "embed_texts", lambda texts: [VEC for _ in texts])
        monkeypatch.setattr(hybrid_search, "embed_query", lambda q: VEC)
        monkeypatch.setattr(settings, "bm25_backend", "tsvector")
        monkeypatch.setattr(purge, "_invalidate_bm25", lambda: None)
        bm25_search._reset_tsv_probe_for_tests()
        assert reindex_missing(s) == 2

        def found(scope):
            return {r["source_file"] for r in hybrid_search.hybrid_retrieve(
                "escalation callback endpoint", s, top_k=10, scope=scope)}
        assert found(RetrievalScope("cr-1", "p-1")) == {"nm:q-p-1"}
        assert found(RetrievalScope("cr-1", "p-2")) == {"nm:q-p-2"}
        assert found(None) == set()

        erase_partner_conversations(s, "p-1")
        assert found(RetrievalScope("cr-1", "p-1")) == set()
        left = s.execute(text("SELECT count(*) FROM document_chunks WHERE partner_id = 'p-1'")).scalar()
        assert left == 0
        s.close()
    finally:
        bm25_search._reset_tsv_probe_for_tests()
        engine.dispose()
        with admin.connect() as c:
            c.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        admin.dispose()
