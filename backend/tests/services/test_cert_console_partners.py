# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Partner rollout index, header, Partners tab and partner directory
(``app.services.cert_console_partners``).

These were composed in the browser from older endpoints, which could not tell which version a
partner holds, whether it replied, or what kind of participant it is, so every partner showed
"not answered", "bank" and "on the latest version". The read model answers them from the
kit-send messages, the inbound messages and the partner master.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

CID, P1, P2, P3 = "chg-1", "p-1", "p-2", "p-3"
T0 = datetime(2026, 12, 1, tzinfo=timezone.utc)


@pytest.fixture
def db():
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    import app.models  # noqa: F401 — register models
    from app.core.database import Base
    from app.models.change_request import ChangeRequest
    from app.models.user import User
    from app.models.eval_verdict import EvalVerdict
    from app.models.phase_c import (
        A2AMessage, Blocker, CertRun, ChangePartnerAssignment, CounterProposal, NegotiationCluster,
        NegotiationClusterMember, NegotiationMessage, NegotiationRoundState, NegotiationThread,
        PartnerAgent,
    )

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine, tables=[t.__table__ for t in (
        ChangeRequest, PartnerAgent, ChangePartnerAssignment, A2AMessage, Blocker, CounterProposal,
        NegotiationCluster, NegotiationClusterMember, NegotiationRoundState, NegotiationThread,
        NegotiationMessage, User, EvalVerdict, CertRun,
    )])
    s = sessionmaker(bind=engine)()
    s.add(ChangeRequest(id=CID, initial_prompt="x", title="Escalation API", created_by="u1", negotiation_version=2))
    s.add(ChangeRequest(id="chg-other", initial_prompt="x", title="Someone else's", created_by="u2"))
    for pid, name, types, org in ((P1, "Olive Bank", ["participant"], "OLI"),
                                  (P2, "Birch Pay", ["payer_psp"], "BIR"),
                                  (P3, "Cedar Bank", ["remitter"], None)):
        s.add(PartnerAgent(id=pid, name=name, endpoint_url="https://partner.invalid", partner_type=types,
                           cert_agent_partner_id=org))
    s.add(ChangePartnerAssignment(id="a-1", change_request_id=CID, partner_id=P1, status="received"))
    s.add(ChangePartnerAssignment(id="a-2", change_request_id=CID, partner_id=P2, status="received"))
    s.commit()
    yield s
    s.close()


def _ship(db, pid, version, at, status="delivered"):
    from app.models.phase_c import A2AMessage
    db.add(A2AMessage(change_request_id=CID, partner_id=pid, direction="outbound", task_type="change_communication",
                      status=status, created_at=at, payload={"payload": {"kit_version": version}}))


def _inbound(db, pid, at, task_type="query", status="submitted"):
    from app.models.phase_c import A2AMessage
    db.add(A2AMessage(change_request_id=CID, partner_id=pid, direction="inbound", task_type=task_type,
                      status=status, created_at=at, payload={"payload": {"message": "When is the cutover?",
                                                                         "correlation_id": f"c-{at.minute}"}}))


def _rollout(db):
    from app.models.change_request import ChangeRequest
    from app.services import cert_console_partners as rp
    return rp.Rollout(db, db.get(ChangeRequest, CID), rp.Partners(db), now=T0 + timedelta(hours=1))


def _row(rows, pid):
    return next(r for r in rows if r["bankId"] == pid)


def test_version_reply_and_type_come_from_the_data(db):
    _ship(db, P1, 1, T0)
    _ship(db, P1, 2, T0 + timedelta(minutes=10))
    _ship(db, P2, 1, T0)
    _inbound(db, P2, T0 + timedelta(minutes=5))         # replied after v1 reached it
    db.commit()
    rows = _rollout(db).rows()
    olive, birch = _row(rows, P1), _row(rows, P2)
    assert (olive["onVersion"], olive["behind"], olive["responded"]) == (2, False, False)
    assert (birch["onVersion"], birch["behind"], birch["responded"]) == (1, True, True)
    assert (olive["type"], olive["orgId"], birch["type"], birch["orgId"]) == ("bank", "OLI", "psp", "BIR")
    assert birch["openRequests"] == 1 and len(birch["questions"]) == 1


def test_a_kit_that_never_arrived_does_not_count(db):
    _ship(db, P1, 2, T0, status="delivery_failed")
    db.commit()
    assert _row(_rollout(db).rows(), P1)["onVersion"] is None


def test_summary_and_needs(db):
    from app.models.phase_c import NegotiationRoundState
    _ship(db, P1, 2, T0)
    _ship(db, P2, 1, T0)
    _inbound(db, P1, T0 + timedelta(minutes=3))
    db.add(NegotiationRoundState(change_request_id=CID, partner_id=P1, round_number=1, status="open", started_at=T0,
                                 deadline_at=T0 + timedelta(hours=25)))
    db.commit()
    r = _rollout(db)
    s = r.summary()
    assert (s["stage"], s["partners"], s["behind"], s["questions"], s["round"], s["hoursLeft"]) == \
        ("round_open", 2, 1, 1, 1, 24)
    assert s["need"]["kind"] == "questions"
    assert [x["kind"] for x in r.needs(s)["items"]] == ["questions"]


def test_list_covers_only_the_callers_changes(db):
    from app.services import cert_console_partners as rp
    _ship(db, P1, 1, T0)
    db.commit()
    assert [x["crId"] for x in rp.list_rollouts(db, [CID], {})["items"]] == [CID]
    assert rp.list_rollouts(db, [], {})["items"] == []
    assert rp.rollout_needs(db, ["chg-other"])["rows"] == []


def test_partners_tab_filters(db):
    from app.services import cert_console_partners as rp
    _ship(db, P1, 2, T0)
    _ship(db, P2, 1, T0)
    db.commit()
    page = rp.partners_page(_rollout(db), {"status": "behind"})
    assert [x["bankId"] for x in page["items"]] == [P2]


def test_directory_and_paste_list(db):
    from app.models.change_request import ChangeRequest
    from app.services import cert_console_partners as rp
    _ship(db, P1, 2, T0)
    db.commit()
    cr, partners = db.get(ChangeRequest, CID), rp.Partners(db)
    assert [p["id"] for p in rp.directory(db, cr, partners, {"show": "new"})] == [P3]
    assert [p["id"] for p in rp.directory(db, cr, partners, {"show": "behind"})] == [P2]
    res = rp.resolve_list(db, cr, partners, ["oli", "Cedar Bank", "nobody"])
    assert res["ids"] == [P1, P3] and res["excluded"][0]["name"] == "nobody"
    summ = rp.selection_summary(db, cr, partners, [P1, P3], None)
    assert (summ["fresh"], summ["resend"], summ["already"]) == (1, 1, 1)
