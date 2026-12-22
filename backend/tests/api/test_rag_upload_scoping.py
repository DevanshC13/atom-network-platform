# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Knowledge-base upload and delete routes, and the purge they share.

Three bugs pinned here:
* ``DELETE /rag/chunks`` and ``DELETE /rag/file`` spared only ``java_source``, so
  clearing the knowledge base also wiped indexed Python, TypeScript and JavaScript code.
* An upload replaced every chunk with the same bare filename in any category, so two
  documents called ``guide.md`` in different categories could not coexist.
* Deleting chunks left their text in ``change_request_contexts.retrieved_chunks``.

Also pins upload versioning: each original is kept, and only one version is active.
"""
from __future__ import annotations

import asyncio
import io
from datetime import datetime, timezone

import pytest

from app.models.document_chunk import CODE_SOURCE_CATEGORIES, DocCategory, DocumentChunk

KB = DocCategory.NETWORK_PRODUCT_DOC
OTHER = DocCategory.API_DESIGN_KNOWLEDGE


@pytest.fixture
def db(monkeypatch, tmp_path):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    import app.models  # noqa: F401 — register models
    import app.models.phase_c  # noqa: F401 — tables the document foreign keys name
    from app.core.database import Base
    from app.models.change_request_context import ChangeRequestContext
    from app.models.knowledge_document import Blob, KnowledgeDocument
    from app.core.config import settings
    from app.rag import purge

    monkeypatch.setattr(purge, "_invalidate_bm25", lambda: None)
    monkeypatch.setattr(settings, "artifacts_dir", str(tmp_path))
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine, tables=[
        Blob.__table__, KnowledgeDocument.__table__, DocumentChunk.__table__, ChangeRequestContext.__table__])
    s = sessionmaker(bind=engine, expire_on_commit=False)()
    yield s
    s.close()


def _chunk(db, source_file, category, cid=None):
    c = DocumentChunk(source_file=source_file, doc_category=category, content="body", chunk_index=0)
    if cid:
        c.id = cid
    db.add(c)
    return c


def _left(db):
    return sorted((c.doc_category, c.source_file) for c in db.query(DocumentChunk))


def test_clearing_the_knowledge_base_keeps_every_code_category(db):
    from app.api.rag import clear_chunks
    for cat in CODE_SOURCE_CATEGORIES:
        _chunk(db, f"repo/{cat}.src", cat)
    _chunk(db, "docs/a.md", KB)
    db.commit()

    assert clear_chunks(db, None) == {"deleted_chunks": 1}
    assert {c for c, _ in _left(db)} == set(CODE_SOURCE_CATEGORIES)


def test_deleting_a_file_leaves_code_with_the_same_name(db):
    from app.api.rag import delete_file_chunks
    _chunk(db, "shared/util.py", DocCategory.PYTHON_SOURCE)
    _chunk(db, "shared/util.py", KB)
    db.commit()

    assert delete_file_chunks("shared/util.py", db, None)["chunks_deleted"] == 1
    assert _left(db) == [(DocCategory.PYTHON_SOURCE, "shared/util.py")]


def test_purge_drops_deleted_chunks_from_context_snapshots(db):
    from app.models.change_request_context import ChangeRequestContext
    from app.models.knowledge_document import Blob, KnowledgeDocument
    from app.core.config import settings
    from app.rag.purge import purge_chunks
    _chunk(db, "docs/a.md", KB, cid="gone")
    _chunk(db, "docs/b.md", KB, cid="kept")
    ctx = ChangeRequestContext(change_request_id="chg-1", last_refreshed_at=datetime.now(timezone.utc), retrieved_chunks=[
        {"id": "gone", "content": "secret"}, {"id": "kept", "content": "fine"}])
    db.add(ctx)
    db.commit()

    assert purge_chunks(db, ["gone"]) == 1
    db.refresh(ctx)
    assert [c["id"] for c in ctx.retrieved_chunks] == ["kept"]
    assert [c.id for c in db.query(DocumentChunk)] == ["kept"]


GUIDE = b"# Guide\n\n" + b"This guide explains how the escalation feature behaves for partners. " * 3


def _upload(db, monkeypatch, name, category, body=GUIDE, embed=None):
    from fastapi import UploadFile

    from app.api import rag
    monkeypatch.setattr(rag, "embed_texts", embed or (lambda texts: [[0.0] * 768 for _ in texts]))
    return asyncio.run(rag.upload_document(UploadFile(io.BytesIO(body), filename=name), category, db, None))


def test_same_name_uploads_in_two_categories_coexist(db, monkeypatch):
    first = _upload(db, monkeypatch, "guide.md", KB)
    _upload(db, monkeypatch, "guide.md", OTHER)
    _upload(db, monkeypatch, "guide.md", KB)  # replaces only its own category's copy

    assert first["source_file"] == f"uploads/{KB}/guide.md"
    assert {(c, f) for c, f in _left(db)} == {(KB, f"uploads/{KB}/guide.md"), (OTHER, f"uploads/{OTHER}/guide.md")}


def test_a_failed_embedding_keeps_the_stored_version(db, monkeypatch):
    _upload(db, monkeypatch, "guide.md", KB)
    before = _left(db)

    def broken(_texts):
        raise RuntimeError("embedding backend down")

    with pytest.raises(RuntimeError):
        _upload(db, monkeypatch, "guide.md", KB, body=GUIDE + b" Revised.", embed=broken)
    assert _left(db) == before


def _docs(db):
    from app.models.knowledge_document import KnowledgeDocument
    return db.query(KnowledgeDocument).order_by(KnowledgeDocument.created_at).all()


def test_an_upload_keeps_its_original_and_versions_the_document(db, monkeypatch):
    from app.services import blob_store
    v2 = GUIDE + b" Revised."
    _upload(db, monkeypatch, "guide.md", KB)
    _upload(db, monkeypatch, "guide.md", KB, body=v2)

    old, new = _docs(db)
    assert (old.status, new.status) == ("superseded", "active")
    assert {c.document_id for c in db.query(DocumentChunk)} == {new.id}
    assert blob_store.read(new.blob_sha256) == v2
    assert blob_store.read(old.blob_sha256) == GUIDE, "the superseded original stays retrievable"


def test_reuploading_identical_bytes_changes_nothing(db, monkeypatch):
    _upload(db, monkeypatch, "guide.md", KB)
    chunk_ids = {c.id for c in db.query(DocumentChunk)}

    again = _upload(db, monkeypatch, "guide.md", KB)
    assert again["unchanged"] is True
    assert {c.id for c in db.query(DocumentChunk)} == chunk_ids
    assert len(_docs(db)) == 1


def test_deleting_an_uploaded_file_marks_its_document_deleted(db, monkeypatch):
    from app.api.rag import delete_file_chunks
    source_file = _upload(db, monkeypatch, "guide.md", KB)["source_file"]

    delete_file_chunks(source_file, db, None)
    assert [d.status for d in _docs(db)] == ["deleted"]
    assert db.query(DocumentChunk).count() == 0
