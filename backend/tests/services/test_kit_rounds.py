# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Kit versions and their feedback windows.

* Each version gets its own window, even after "Continue" rounds on the previous one.
* A new version carries its files (uploads, ship-time overrides), not only its text.
* A partner already in certification keeps its version.
* Re-sending a version does not drop the asks accepted earlier in it from the next one.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

CID, P1, P2 = "chg-1", "p-1", "p-2"
T0 = datetime(2026, 12, 1, tzinfo=timezone.utc)


@pytest.fixture
def db():
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    import app.models  # noqa: F401 — register models
    from app.core.database import Base
    from app.models.change_request import ChangeRequest
    from app.models.phase_c import ChangePartnerAssignment, CertRun, NegotiationRoundState, PartnerAgent
    from app.models.product_kit import ProductKitDocument
    from app.models.user import User

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine, tables=[t.__table__ for t in (
        User, ChangeRequest, PartnerAgent, ChangePartnerAssignment, CertRun, NegotiationRoundState,
        ProductKitDocument)])
    s = sessionmaker(bind=engine)()
    s.add(ChangeRequest(id=CID, initial_prompt="x", title="Escalation API", created_by="u1"))
    for pid in (P1, P2):
        s.add(PartnerAgent(id=pid, name=pid, endpoint_url="https://p.invalid", partner_type=["participant"]))
    s.commit()
    yield s
    s.close()


def test_each_version_gets_a_window_even_after_continue(db):
    from app.services.negotiation_extended import create_round_state, open_version_round
    r1, made = open_version_round(CID, P1, 1, db)
    assert (r1.round_number, made) == (1, True)
    again, made = open_version_round(CID, P1, 1, db)
    assert (again.id, made) == (r1.id, False)  # a re-send of v1 signals nothing
    create_round_state(CID, P1, 2, db, kit_version=1)  # "Continue" on v1
    r3, made = open_version_round(CID, P1, 2, db)
    assert (r3.round_number, r3.kit_version, made) == (3, 2, True)


def test_a_new_version_keeps_uploaded_files_and_overrides(db):
    from app.api.negotiation_mgmt import _clone_doc
    from app.models.product_kit import ProductKitDocType, ProductKitDocument
    doc = ProductKitDocument(change_request_id=CID, doc_type=ProductKitDocType("product_note"), content="",
                             version=1, negotiation_version=1, source="uploaded",
                             original_filename="note.txt", file_path="/kit/note.txt",
                             override_path="/kit/override.docx", override_filename="override.docx")
    db.add(doc)
    db.commit()
    copy = _clone_doc(doc, 2)
    assert (copy.version, copy.negotiation_version) == (2, 2)
    assert (copy.source, copy.original_filename, copy.file_path) == ("uploaded", "note.txt", "/kit/note.txt")
    assert (copy.override_path, copy.override_filename) == ("/kit/override.docx", "override.docx")
    assert copy.id is None or copy.id != doc.id


def test_partners_in_certification_keep_their_version(db):
    from app.models.phase_c import AssignmentStatus, CertRun, ChangePartnerAssignment
    from app.services.change_dispatch import kit_locked_partners
    db.add(ChangePartnerAssignment(id="a1", change_request_id=CID, partner_id=P1,
                                   status=AssignmentStatus.READY_FOR_CERTIFICATION))
    db.add(ChangePartnerAssignment(id="a2", change_request_id=CID, partner_id=P2, status=AssignmentStatus.RECEIVED))
    db.commit()
    assert kit_locked_partners(db, CID) == {P1}
    db.add(CertRun(id="r1", change_request_id=CID, partner_id=P2, run_number=1, status="completed"))
    db.commit()
    assert kit_locked_partners(db, CID) == {P1, P2}


def _neg(ships, decided):
    from app.services.cert_console_rollout import Negotiation
    n = object.__new__(Negotiation)
    n.cr = SimpleNamespace(negotiation_version=1)
    n.db = None
    n.ships_msgs = ships
    n.decided = lambda: decided
    return n


def _ship(at, pid=P1, by=None):
    return SimpleNamespace(created_at=at, partner_id=pid, sent_by_user_id=by,
                           payload={"payload": {"kit_version": 1, "documents": []}})


def test_resending_a_version_keeps_its_accepted_asks_for_the_next_one():
    accepted = {"intoKit": True, "at": (T0 + timedelta(days=2)).isoformat(), "group": None, "key": "k1",
                "groupTopic": None, "topic": "Longer callback timeout", "verdict": "accept", "note": None}
    n = _neg([_ship(T0), _ship(T0 + timedelta(days=5), pid=P2)], [accepted])
    assert [x["change"] for x in n.kit_changes()] == ["Longer callback timeout"]


def test_version_history_lists_every_send():
    n = _neg([_ship(T0), _ship(T0 + timedelta(seconds=20), pid=P2), _ship(T0 + timedelta(days=5), pid=P2)], [])
    (v1,) = n.ships()
    assert v1["partners"] == 2
    assert [(s["partners"], s["by"]) for s in v1["sends"]] == [(2, "Authority"), (1, "Authority")]
