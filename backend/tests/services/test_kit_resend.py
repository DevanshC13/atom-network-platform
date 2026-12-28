# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Sending any kit version to any partner (ship-kit and new-version-and-ship).

Two gaps closed here:

* An earlier version could not be sent: the console always sends the chosen items, and ship-kit
  could only build a kit with chosen items for the current version. Every send now keeps what it
  sent in the version's publication, and an earlier version goes out from that copy.
* A new version went to every partner on the change with every item, whatever was chosen. It now
  goes to the chosen partners and items only; a partner not on the change yet is assigned.
"""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest
from fastapi import BackgroundTasks, HTTPException

CID, P1, P2, P3 = "chg-1", "p-1", "p-2", "p-3"
USER = SimpleNamespace(id="u1")


@pytest.fixture
def db():
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    import app.models  # noqa: F401 — register models
    from app.core.database import Base
    from app.models.change_request import ChangeRequest
    from app.models.kit_publication import KitPublication
    from app.models.kit_revision_plan import KitRevisionPlan
    from app.models.phase_c import AssignmentStatusHistory, ChangePartnerAssignment, PartnerAgent

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine, tables=[t.__table__ for t in (
        ChangeRequest, PartnerAgent, ChangePartnerAssignment, KitPublication, KitRevisionPlan,
        AssignmentStatusHistory,
    )])
    s = sessionmaker(bind=engine)()
    s.add(ChangeRequest(id=CID, initial_prompt="x", title="Escalation API", created_by="u1",
                        status="completed", negotiation_version=1))
    for pid in (P1, P2, P3):
        s.add(PartnerAgent(id=pid, name=pid, endpoint_url="https://partner.invalid"))
    s.add(ChangePartnerAssignment(id="a-1", change_request_id=CID, partner_id=P1, status="received"))
    s.add(ChangePartnerAssignment(id="a-2", change_request_id=CID, partner_id=P2, status="received"))
    s.commit()
    yield s
    s.close()


def _doc(dt, content):
    return {"doc_type": dt, "content": content, "version": 1}


@pytest.fixture
def sent(monkeypatch):
    """Every kit ship-kit sends, as (partner, doc types, kit version label)."""
    from app.api import phase_c
    out = []

    async def notify(pid, task_type, kit, **kw):
        out.append((pid, sorted(d["doc_type"] for d in kit["documents"]), kit.get("label")))
        return SimpleNamespace(delivered=True, reference="t", status="delivered")

    monkeypatch.setattr(phase_c, "notify_partner", notify)
    return out


def _builder(monkeypatch, docs, label):
    from app.services import change_dispatch

    def build(cr, db, *, change_summary="", include_doc_types=None):
        keep = [d for d in docs if include_doc_types is None or d["doc_type"] in include_doc_types]
        return {"documents": keep, "negotiation_version": cr.negotiation_version, "label": label}
    monkeypatch.setattr(change_dispatch, "build_kit_envelope", build)


def _ship(db, pids, version, items):
    from app.api import phase_c
    return asyncio.run(phase_c.ship_kit(CID, phase_c.ShipKitRequest(
        partner_ids=pids, negotiation_version=version, include_doc_types=items), db, USER, BackgroundTasks()))


def test_every_send_is_kept_and_an_earlier_version_goes_out_as_sent(db, sent, monkeypatch):
    from app.models.change_request import ChangeRequest
    _builder(monkeypatch, [_doc("faq", "v1 faq"), _doc("tsd", "v1 tsd")], "v1")
    _ship(db, [P1], 1, ["faq"])
    _ship(db, [P2], 1, ["tsd"])                     # item by item: both are kept for v1
    db.get(ChangeRequest, CID).negotiation_version = 2
    db.commit()
    _builder(monkeypatch, [_doc("faq", "v2 faq"), _doc("tsd", "v2 tsd")], "v2")
    sent.clear()
    _ship(db, [P3], 1, ["faq", "tsd"])
    assert sent == [(P3, ["faq", "tsd"], "v1")]     # the v1 copy, not a rebuild from v2 documents
    sent.clear()
    _ship(db, [P3], 1, ["tsd"])
    assert sent == [(P3, ["tsd"], "v1")]


def test_an_earlier_version_with_no_copy_is_refused_plainly(db, sent, monkeypatch):
    from app.models.change_request import ChangeRequest
    db.get(ChangeRequest, CID).negotiation_version = 2
    db.commit()
    with pytest.raises(HTTPException) as e:
        _ship(db, [P1], 1, ["faq"])
    assert e.value.status_code == 404 and "No copy of v1" in e.value.detail
    assert sent == []


def test_a_new_version_goes_to_the_chosen_partners_only(db, monkeypatch):
    from app.api import negotiation_mgmt as nm
    from app.models.phase_c import ChangePartnerAssignment
    from app.services import change_dispatch
    calls = []

    async def dispatch(cr, envelope, group, db, user_id, *, mode):
        calls.append((mode, sorted(a.partner_id for a in group), sorted(d["doc_type"] for d in envelope["documents"])))
        return {"partners_notified": len(group), "partners_failed": 0, "partners_skipped": 0,
                "results": [{"partner_id": a.partner_id, "delivered": True} for a in group]}

    monkeypatch.setattr(change_dispatch, "dispatch_kit_to_partners", dispatch)
    from app.models.change_request import ChangeRequest
    cr = db.get(ChangeRequest, CID)
    assignments = db.query(ChangePartnerAssignment).all()
    env = {"documents": [_doc("faq", "x")]}
    out = asyncio.run(nm._ship_new_version_to(cr, env, assignments, [P1, P3, "gone"], db, "u1"))
    assert calls == [("revision", [P1], ["faq"]), ("initial", [P3], ["faq"])]   # P2 is left on its version
    assert (out["partners_notified"], out["partners_skipped"]) == (2, 1)
    assert db.query(ChangePartnerAssignment).filter_by(partner_id=P3).one().status.value == "assigned"
