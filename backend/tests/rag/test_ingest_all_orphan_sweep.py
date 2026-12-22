# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""`ingest_all`'s orphan sweep must not delete rows for a folder it cannot see.

The sweep deletes any chunk whose `source_file` is absent from disk. That is
correct for a file the operator removed, and catastrophic for a whole category
whose DIRECTORY is missing — an unmounted bind mount and a renamed folder look
identical to a deletion, and the sweep commits.

This is not hypothetical. Renaming the `upi_product_docs` folder key while
migration 0139 rewrote those rows to the NEW category value made the corpus
known-to-the-sweep and absent-from-disk in the same step, and one `ingest_all`
run would have dropped every product-doc chunk.

There were no `ingest_all` tests at all before this file, which is also how a
plain `AttributeError` in the sweep's own logging reached a running server:
`DocCategory` is a class of string CONSTANTS, not an Enum, so a `.value` on one
raises — and the only signal was a startup line reading "Startup KB ingest /
BM25 build failed ... 'str' object has no attribute 'value'".
"""
from __future__ import annotations

import pytest

from app.models.document_chunk import DocCategory, DocumentChunk
from app.rag.ingestion import FOLDER_TO_CATEGORY, LEGACY_FOLDER_ALIASES


@pytest.fixture
def db_session():
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    import app.models  # noqa: F401 — register models so metadata is complete
    import app.models.phase_c  # noqa: F401 — tables the document foreign keys name
    from app.core.database import Base
    from app.models.change_request_context import ChangeRequestContext
    from app.models.knowledge_document import KnowledgeDocument

    engine = create_engine("sqlite://")
    # The sweep deletes through purge_chunks, which also rewrites context snapshots.
    Base.metadata.create_all(engine, tables=[
        KnowledgeDocument.__table__, DocumentChunk.__table__, ChangeRequestContext.__table__])
    session = sessionmaker(bind=engine, expire_on_commit=False)()
    try:
        yield session
    finally:
        session.close()


def _chunk(**kw):
    base = dict(
        source_file="network_product_docs/spec.pdf",
        doc_category=DocCategory.NETWORK_PRODUCT_DOC,
        content="body",
        chunk_index=0,
    )
    base.update(kw)
    return DocumentChunk(**base)


def test_doc_category_members_are_plain_strings():
    """Pins the trap directly: `DocCategory` is NOT an Enum.

    Anything that treats a category as one — `.value`, `.name`, iterating the
    class — raises at runtime and, on the ingest path, only as a swallowed
    startup warning.
    """
    assert isinstance(DocCategory.NETWORK_PRODUCT_DOC, str)
    assert not hasattr(DocCategory.NETWORK_PRODUCT_DOC, "value")
    assert all(isinstance(c, str) for c in FOLDER_TO_CATEGORY.values())


def test_sweep_keeps_rows_whose_folder_is_absent(db_session, tmp_path, monkeypatch):
    """An empty knowledge_base must not empty the database.

    Every category's folder is missing here, which is precisely the state an
    unmounted volume produces. Nothing may be deleted, and the run must not
    raise — the logging on this path used to.
    """
    from app.core.config import settings
    from app.rag import ingestion

    monkeypatch.setattr(settings, "knowledge_base_dir", str(tmp_path), raising=False)
    db_session.add(_chunk())
    db_session.commit()

    summary = ingestion.ingest_all(db_session, force=False)

    assert db_session.query(DocumentChunk).count() == 1, (
        "the sweep deleted a category whose folder is merely absent — an "
        "unmounted bind mount is now indistinguishable from a purge")
    assert not summary.get("orphans_removed")


def test_legacy_folder_alias_is_scanned(db_session, tmp_path, monkeypatch, caplog):
    """A file under the SUPERSEDED folder name is still seen, so its row lives.

    A folder name keys a datastore the operator owns — it is in a bind mount,
    not the repo — so it is pinned rather than renamed. Without the alias the
    directory is invisible to the scan while 0139 has already rewritten its rows
    to the new category, and the sweep then treats every one of them as an
    orphan.

    The file has to actually exist: a row whose file is genuinely gone IS an
    orphan, and deleting it is the sweep working correctly.
    """
    import logging

    from app.core.config import settings
    from app.rag import ingestion

    legacy = next(iter(LEGACY_FOLDER_ALIASES))
    (tmp_path / legacy).mkdir()
    (tmp_path / legacy / "old.md").write_text("# spec\n\nbody text\n")
    monkeypatch.setattr(settings, "knowledge_base_dir", str(tmp_path), raising=False)
    # Keep the test off the embedding backend; this is about which folders the
    # scan reaches, not about vectors.
    monkeypatch.setattr(ingestion, "embed_texts",
                        lambda texts: [[0.0] * 768 for _ in texts])
    db_session.add(_chunk(source_file=f"{legacy}/old.md"))
    db_session.commit()

    # force=False deliberately: `force` re-ingests, which deletes and rebuilds
    # the row and would mask whether the SWEEP spared it — the thing under test.
    with caplog.at_level(logging.WARNING, logger="app.rag.ingestion"):
        summary = ingestion.ingest_all(db_session, force=False)

    assert db_session.query(DocumentChunk).count() >= 1, (
        "a file under the legacy folder name was not seen by the scan, so its "
        "row was swept as an orphan")
    assert not summary.get("orphans_removed")
    assert any("superseded folder name" in r.message for r in caplog.records), (
        "the operator was never told to rename the directory")


def test_sweep_spares_uploads_but_removes_real_orphans(db_session, tmp_path, monkeypatch):
    """An API upload has no file on disk by design; a deleted KB file does.

    Uploads used to be stored under their bare filename in a KB category, so the
    next sweep of that category's folder took them for deleted files and dropped
    them. They now live under ``uploads/<category>/`` and the sweep skips them,
    while still removing a row whose file really did disappear.
    """
    from app.core.config import settings
    from app.rag import ingestion, purge

    folder, category = next(iter(FOLDER_TO_CATEGORY.items()))
    (tmp_path / folder).mkdir()
    monkeypatch.setattr(settings, "knowledge_base_dir", str(tmp_path), raising=False)
    monkeypatch.setattr(purge, "_invalidate_bm25", lambda: None)
    upload = ingestion.upload_source_file(category, "guide.pdf")
    db_session.add(_chunk(source_file=upload, doc_category=category))
    db_session.add(_chunk(source_file=f"{folder}/removed.md", doc_category=category))
    db_session.commit()

    summary = ingestion.ingest_all(db_session, force=False)

    assert [r.source_file for r in db_session.query(DocumentChunk)] == [upload]
    assert summary.get("orphans_removed") == 1


BODY = "This section explains how the feature behaves for partners, with enough text to chunk. "


def _kb_file(tmp_path, monkeypatch, name, text):
    from app.core.config import settings
    from app.rag import purge

    folder = next(iter(FOLDER_TO_CATEGORY))
    (tmp_path / folder).mkdir(exist_ok=True)
    (tmp_path / folder / name).write_text(f"# {name}\n\n{text}\n")
    monkeypatch.setattr(settings, "knowledge_base_dir", str(tmp_path), raising=False)
    monkeypatch.setattr(purge, "_invalidate_bm25", lambda: None)
    return f"{folder}/{name}"


def test_reingesting_a_changed_file_versions_its_document(db_session, tmp_path, monkeypatch):
    from app.models.knowledge_document import KnowledgeDocument
    from app.rag import ingestion

    monkeypatch.setattr(ingestion, "embed_texts", lambda texts: [[0.0] * 768 for _ in texts])
    path = _kb_file(tmp_path, monkeypatch, "a.md", BODY * 2)
    ingestion.ingest_all(db_session, force=True)
    _kb_file(tmp_path, monkeypatch, "a.md", BODY * 3)
    ingestion.ingest_all(db_session, force=True)

    docs = db_session.query(KnowledgeDocument).order_by(KnowledgeDocument.created_at).all()
    assert [(d.source_ref, d.status) for d in docs] == [(path, "superseded"), (path, "active")]
    assert docs[0].content_sha256 != docs[1].content_sha256
    assert {c.document_id for c in db_session.query(DocumentChunk)} == {docs[1].id}


def test_a_failed_embed_on_reingest_keeps_the_previous_chunks(db_session, tmp_path, monkeypatch):
    """The old chunks' delete used to be flushed before embedding; when the embed
    failed, the next file's commit committed it and the file left retrieval."""
    from app.rag import ingestion

    monkeypatch.setattr(ingestion, "embed_texts", lambda texts: [[0.0] * 768 for _ in texts])
    a = _kb_file(tmp_path, monkeypatch, "a.md", "ALPHA " + BODY * 2)
    _kb_file(tmp_path, monkeypatch, "b.md", BODY * 2)
    ingestion.ingest_all(db_session, force=True)
    before = {c.id for c in db_session.query(DocumentChunk).filter(DocumentChunk.source_file == a)}

    def embed(texts):
        if any("ALPHA" in t for t in texts):
            raise RuntimeError("embedding backend down")
        return [[0.0] * 768 for _ in texts]
    monkeypatch.setattr(ingestion, "embed_texts", embed)
    summary = ingestion.ingest_all(db_session, force=True)

    db_session.expire_all()
    assert summary["errors"] == 1
    assert {c.id for c in db_session.query(DocumentChunk).filter(DocumentChunk.source_file == a)} == before
