# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Scoped retrieval: a retrieval sees shared knowledge plus its own change and
partner, never another partner's chunks, and no scope means no partner data."""
from __future__ import annotations

import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from app.models.document_chunk import DocCategory, DocumentChunk
from app.rag.scope import RetrievalScope, allowed_ids, scope_sql

KB = DocCategory.NETWORK_PRODUCT_DOC

# id -> (change, partner)
CHUNKS = {
    "shared":     (None, None),
    "change-1":   ("cr-1", None),
    "change-2":   ("cr-2", None),
    "partner-1":  ("cr-1", "p-1"),
    "partner-2":  ("cr-1", "p-2"),
}


# ── The predicate itself ─────────────────────────────────────────────────────

def test_no_scope_hides_only_partner_data():
    params: dict = {}
    assert scope_sql(None, params) == "AND partner_id IS NULL"
    assert params == {}


def test_a_scope_admits_shared_rows_and_binds_its_values():
    params: dict = {}
    sql = scope_sql(RetrievalScope("cr-1", "p-1"), params)
    assert sql == ("AND (change_request_id IS NULL OR change_request_id = :scope_change_request_id) "
                   "AND (partner_id IS NULL OR partner_id = :scope_partner_id)")
    assert params == {"scope_change_request_id": "cr-1", "scope_partner_id": "p-1"}


def test_values_are_bound_never_inlined():
    params: dict = {}
    sql = scope_sql(RetrievalScope("x' OR '1'='1", None), params)
    assert "OR '1'='1" not in sql


# ── Against a real table (SQLite) ────────────────────────────────────────────

@pytest.fixture
def db():
    import app.models  # noqa: F401 — register models
    import app.models.phase_c  # noqa: F401 — tables the document foreign keys name
    from app.core.database import Base
    from app.models.knowledge_document import KnowledgeDocument

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine, tables=[KnowledgeDocument.__table__, DocumentChunk.__table__])
    s = sessionmaker(bind=engine)()
    for cid, (change, partner) in CHUNKS.items():
        s.add(DocumentChunk(id=cid, source_file=f"{cid}.md", doc_category=KB, chunk_index=0,
                            content=f"escalation reference timeline {cid}", change_request_id=change,
                            partner_id=partner))
    s.commit()
    yield s
    s.close()


@pytest.mark.parametrize("scope, expected", [
    (None, {"shared", "change-1", "change-2"}),
    (RetrievalScope("cr-1", "p-1"), {"shared", "change-1", "partner-1"}),
    (RetrievalScope("cr-1", None), {"shared", "change-1"}),
    (RetrievalScope(None, "p-1"), {"shared"}),
    (RetrievalScope("cr-1", "p-2", include_global=False), {"partner-2"}),
])
def test_allowed_ids(db, scope, expected):
    assert allowed_ids(db, list(CHUNKS), scope) == expected


def test_rank_bm25_scoped_search_pages_past_out_of_scope_hits(db, monkeypatch):
    from app.core.config import settings
    from app.rag import bm25_search

    monkeypatch.setattr(settings, "bm25_backend", "rank_bm25")
    monkeypatch.setattr(bm25_search, "_read_remote_generation", lambda: 0)
    monkeypatch.setattr(bm25_search, "_SCOPE_PAGE", 1)  # every page but one is out of scope
    for name in ("_bm25", "_chunk_ids", "_corpus_tokens", "_local_generation"):  # restored afterwards
        monkeypatch.setattr(bm25_search, name, getattr(bm25_search, name))
    bm25_search.build_index(db)

    # "partner" is in two chunks only; a term in every chunk scores zero under BM25.
    hits = bm25_search.search("partner", top_k=5, db=db,
                              scope=RetrievalScope("cr-1", "p-2", include_global=False))
    assert [cid for cid, _ in hits] == ["partner-2"]


def test_graph_pass_honours_categories_and_scope(db, monkeypatch):
    from app.core.config import settings
    from app.rag import retrieval

    monkeypatch.setattr(settings, "use_query_understanding", False)
    monkeypatch.setattr(settings, "use_reranker", False)
    monkeypatch.setattr(settings, "use_graph_retrieval", True)
    monkeypatch.setattr(retrieval, "hybrid_retrieve", lambda *a, **kw: [])

    def row(cid, category=KB):
        return {"id": cid, "doc_category": category, "source_file": "f", "content": "c",
                "chunk_index": 0, "score": 1.0, "parent_symbol_id": None}
    monkeypatch.setattr("app.rag.graph_retriever.graph_retrieve", lambda *a, **kw: [
        row("shared"), row("partner-1"), row("partner-2"), row("code", DocCategory.JAVA_SOURCE)])

    out = retrieval.retrieve("q", db, top_k=10, categories=[KB], scope=RetrievalScope("cr-1", "p-1"))
    assert sorted(r["id"] for r in out) == ["partner-1", "shared"]


# ── End to end on Postgres ───────────────────────────────────────────────────

DATABASE_URL = os.environ.get("DATABASE_URL", "")


@pytest.fixture()
def pg_session():
    name = f"scope_{uuid.uuid4().hex[:10]}"
    admin = create_engine(DATABASE_URL, isolation_level="AUTOCOMMIT")
    with admin.connect() as c:
        c.execute(text(f'CREATE DATABASE "{name}"'))
    url = make_url(DATABASE_URL).set(database=name).render_as_string(hide_password=False)
    engine = create_engine(url)
    try:
        subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], check=True, capture_output=True,
                       cwd=Path(__file__).resolve().parents[2], env={**os.environ, "DATABASE_URL": url})
        vec = "[" + ",".join(["0.1"] * 768) + "]"
        with engine.begin() as c:
            for cid, (change, partner) in CHUNKS.items():
                c.execute(text(
                    "INSERT INTO document_chunks (id, source_file, doc_category, content, chunk_index, "
                    "embedding, change_request_id, partner_id, created_at) "
                    "VALUES (:id, :f, :cat, :body, 0, CAST(:vec AS vector), :c, :p, now())"),
                    {"id": cid, "f": f"{cid}.md", "cat": KB, "vec": vec, "c": change, "p": partner,
                     "body": f"Escalation reference timeline for {cid}."})
        s = sessionmaker(bind=engine)()
        yield s
        s.close()
    finally:
        engine.dispose()
        with admin.connect() as c:
            c.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        admin.dispose()


@pytest.mark.skipif(not DATABASE_URL.startswith("postgresql"), reason="needs pgvector and tsvector")
def test_hybrid_retrieve_never_returns_another_partners_chunk(pg_session, monkeypatch):
    from app.core.config import settings
    from app.rag import bm25_search, hybrid_search

    monkeypatch.setattr(settings, "bm25_backend", "tsvector")
    monkeypatch.setattr(hybrid_search, "embed_query", lambda q: [0.1] * 768)
    bm25_search._reset_tsv_probe_for_tests()

    def ids(scope):
        return {r["id"] for r in hybrid_search.hybrid_retrieve(
            "escalation reference timeline", pg_session, top_k=10, scope=scope)}

    try:
        assert ids(None) == {"shared", "change-1", "change-2"}
        assert ids(RetrievalScope("cr-1", "p-1")) == {"shared", "change-1", "partner-1"}
        assert ids(RetrievalScope("cr-1", "p-2", include_global=False)) == {"partner-2"}
    finally:
        bm25_search._reset_tsv_probe_for_tests()
