# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Knowledge documents, the code link pass, and the blob store behind uploads."""
from __future__ import annotations

import pytest
from sqlalchemy import event

from app.models.document_chunk import DocCategory, DocumentChunk


@pytest.fixture
def db(monkeypatch, tmp_path):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    import app.models  # noqa: F401 — register models
    import app.models.phase_c  # noqa: F401 — tables the document foreign keys name
    from app.core.config import settings
    from app.core.database import Base
    from app.models.change_request import ChangeRequest
    from app.models.knowledge_document import Blob, KnowledgeDocument
    from app.models.user import User
    from app.models.phase_c import PartnerAgent

    monkeypatch.setattr(settings, "artifacts_dir", str(tmp_path))
    engine = create_engine("sqlite://")
    event.listen(engine, "connect", lambda conn, _: conn.execute("PRAGMA foreign_keys=ON"))
    Base.metadata.create_all(engine, tables=[
        User.__table__, ChangeRequest.__table__, PartnerAgent.__table__,
        Blob.__table__, KnowledgeDocument.__table__, DocumentChunk.__table__])
    s = sessionmaker(bind=engine, expire_on_commit=False)()
    yield s
    s.close()


def _code(db, path, **meta):
    db.add(DocumentChunk(source_file=path, doc_category=DocCategory.PYTHON_SOURCE,
                         content="def f(): pass", chunk_index=0, metadata_=meta))


def test_deleting_a_document_deletes_its_chunks(db):
    from app.models.knowledge_document import KnowledgeDocument
    from app.rag.documents import open_version

    doc = open_version(db, source_type="kb_file", source_ref="docs/a.md", doc_category=DocCategory.PAST_BRD)
    db.add(DocumentChunk(source_file="docs/a.md", doc_category=DocCategory.PAST_BRD, content="x",
                         chunk_index=0, document_id=doc.id))
    db.commit()

    db.query(KnowledgeDocument).filter(KnowledgeDocument.id == doc.id).delete()
    db.commit()
    assert db.query(DocumentChunk).count() == 0


def test_link_pass_gives_each_repository_its_own_document_and_reuses_it(db):
    from app.models.knowledge_document import KnowledgeDocument
    from app.rag.documents import link_unlinked_chunks

    _code(db, "src/main.py", repo_id="r1")
    _code(db, "src/main.py", repo_id="r2")
    db.commit()
    assert link_unlinked_chunks(db) == 2
    assert sorted(d.origin for d in db.query(KnowledgeDocument)) == ["r1", "r2"]

    _code(db, "src/main.py", repo_id="r1")  # re-indexed file
    db.commit()
    link_unlinked_chunks(db)
    assert db.query(KnowledgeDocument).count() == 2
    r1 = db.query(KnowledgeDocument).filter_by(origin="r1").one()
    assert db.query(DocumentChunk).filter_by(document_id=r1.id).count() == 2


def test_link_pass_copies_change_scope_and_skips_deleted_changes(db):
    from app.models.change_request import ChangeRequest
    from app.rag.documents import link_unlinked_chunks

    from app.models.user import User, UserRole
    db.add(User(id="u", username="u", email="u@example.test", password_hash="x", role=UserRole.ADMIN))
    db.add(ChangeRequest(id="cr-1", initial_prompt="p", created_by="u"))
    _code(db, "Svc.py", change_request_id="cr-1")
    _code(db, "Gone.py", change_request_id="cr-deleted")
    db.commit()

    assert link_unlinked_chunks(db) == 1
    scoped = db.query(DocumentChunk).filter_by(source_file="Svc.py").one()
    assert scoped.change_request_id == "cr-1" and scoped.document_id
    assert db.query(DocumentChunk).filter_by(source_file="Gone.py").one().document_id is None


def test_blob_store_round_trip_and_dedupe(db, tmp_path):
    from app.models.knowledge_document import Blob
    from app.services import blob_store

    first = blob_store.put(db, b"original bytes", "text/plain")
    second = blob_store.put(db, b"original bytes", "text/plain")
    assert first == second
    assert blob_store.read(first) == b"original bytes"
    assert db.query(Blob).count() == 1
    assert len([p for p in (tmp_path / "blobs").rglob("*") if p.is_file()]) == 1


@pytest.mark.parametrize("bad", ["../../etc/passwd", "ab/cd", "A" * 64, ""])
def test_blob_store_rejects_anything_but_a_digest(bad):
    from app.services import blob_store

    with pytest.raises(ValueError):
        blob_store.read(bad)
