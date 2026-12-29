# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Certification console negotiation read model, and replies aimed at one partner question.

The read model (``app.services.cert_console_rollout``) lists what partners asked for on a
change. A partner's chat question arrives twice — as the inbound query and as the
counter-proposal ``ensure_cp_for_query`` mints for it — and must be listed once, as a
question. A reply to one question (``approve_and_respond`` with ``query_correlation_id``)
must settle that question and its copy only, not the partner's other open asks.
"""
from __future__ import annotations

import asyncio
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
    from app.models.user import User
    from app.models.phase_c import (
        A2AMessage, Blocker, ChangePartnerAssignment, CounterProposal, NegotiationCluster,
        NegotiationClusterMember, NegotiationMessage, NegotiationRoundState, NegotiationThread,
        PartnerAgent,
    )

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine, tables=[t.__table__ for t in (
        ChangeRequest, PartnerAgent, ChangePartnerAssignment, A2AMessage, Blocker, CounterProposal,
        NegotiationCluster, NegotiationClusterMember, NegotiationRoundState, NegotiationThread,
        NegotiationMessage, User,
    )])
    s = sessionmaker(bind=engine)()
    s.add(ChangeRequest(id=CID, initial_prompt="x", title="Escalation API", created_by="u1", negotiation_version=1))
    for pid, name in ((P1, "Olive Partner"), (P2, "Birch Partner")):
        s.add(PartnerAgent(id=pid, name=name, endpoint_url="https://partner.invalid"))
        s.add(ChangePartnerAssignment(id=f"a-{pid}", change_request_id=CID, partner_id=pid, status="received"))
    s.commit()
    yield s
    s.close()


def _ship(db, pid, status="delivered", version=1):
    from app.models.phase_c import A2AMessage
    db.add(A2AMessage(
        change_request_id=CID, partner_id=pid, direction="outbound", task_type="change_communication",
        status=status, created_at=T0,
        payload={"payload": {"kit_version": version, "product_kit": [{"doc_type": "faq"}, {"doc_type": "tsd"}]}},
    ))


def _counter(db, pid, cp_id, text, **kw):
    from app.models.phase_c import CounterProposal
    cp = CounterProposal(
        id=cp_id, change_request_id=CID, partner_id=pid, assignment_id=f"a-{pid}", counter_proposal_id=f"counter-{cp_id}",
        status=kw.pop("status", "open"), originator=kw.pop("originator", "partner"), justification=text,
        payload=kw.pop("payload", {"counter_proposal_id": f"counter-{cp_id}"}), created_at=T0 + timedelta(minutes=1),
        **kw,
    )
    db.add(cp)
    return cp


def _question(db, pid, corr, text, msg_id=None):
    """An inbound query plus the counter-proposal copy the authority mints for it."""
    from app.models.phase_c import A2AMessage
    db.add(A2AMessage(
        id=msg_id or f"q-{corr}", change_request_id=CID, partner_id=pid, direction="inbound", task_type="query",
        status="submitted", created_at=T0 + timedelta(minutes=2),
        payload={"payload": {"message": text, "correlation_id": corr, "query_id": corr}},
    ))
    _counter(db, pid, f"shadow-{corr}", text, payload={"message": text, "query_id": corr})


def _view(db):
    from app.models.change_request import ChangeRequest
    from app.models.user import User
    from app.services import cert_console_rollout as ro
    return ro.Negotiation(db, db.get(ChangeRequest, CID))


def test_nothing_is_open_before_the_kit_ships(db):
    from app.services.cert_console_rollout import requests_view
    _counter(db, P1, "cp-1", "Move go-live by three weeks")
    db.commit()
    v = requests_view(_view(db))
    assert v["stage"] == "not_shipped"
    assert v["open"] == [] and v["canDecide"] is False


def test_a_question_is_listed_once_and_keyed_for_the_reply(db):
    from app.services.cert_console_rollout import requests_view
    _ship(db, P1)
    _counter(db, P1, "cp-1", "Move go-live by three weeks")
    _question(db, P1, "corr-1", "Is a separate callback endpoint needed?")
    db.commit()

    v = requests_view(_view(db))
    assert v["stage"] == "round_closed"
    assert [(x["kind"], x["key"]) for x in v["open"]] == [
        ("single", f"cp:{P1}:cp-1"),
        ("question", f"question:{P1}:general:corr-1"),
    ]
    assert v["open"][1]["topic"] == "Is a separate callback endpoint needed?"
    assert v["open"][0]["banks"] == [{"id": P1, "name": "Olive Partner", "orgId": P1}]  # no org id: keyed by id


def test_clustered_requests_from_two_partners_are_one_shared_item(db):
    from app.models.phase_c import NegotiationCluster, NegotiationClusterMember
    from app.services.cert_console_rollout import requests_view
    _ship(db, P1)
    _ship(db, P2)
    _counter(db, P1, "cp-1", "Three more weeks")
    _counter(db, P2, "cp-2", "Two more weeks")
    db.add(NegotiationCluster(id="cl-1", change_request_id=CID, cluster_key="timeline", category="timeline",
                              topic_summary="Later go-live", ai_recommendation="modify", ai_summary="Both ask for time"))
    db.add(NegotiationClusterMember(cluster_id="cl-1", counter_proposal_id="cp-1", partner_id=P1))
    db.add(NegotiationClusterMember(cluster_id="cl-1", counter_proposal_id="cp-2", partner_id=P2))
    db.commit()

    [item] = requests_view(_view(db))["open"]
    assert item["key"] == "cluster:cl-1" and item["kind"] == "shared" and item["count"] == 2
    assert item["topic"] == "Later go-live"
    assert item["rec"] == {"verdict": "modify", "why": "Both ask for time", "modifyTo": None}


def test_blockers_auto_decisions_and_decided_requests(db):
    from app.models.phase_c import Blocker
    from app.services.cert_console_rollout import requests_view
    _ship(db, P1)
    db.add(Blocker(id="b-1", change_request_id=CID, partner_id=P1, assignment_id=f"a-{P1}", blocker_id="BLK-1", severity="high",
                   status="open", description="Test certificate expired"))
    _counter(db, P1, "cp-auto", "Skip the extra check", status="rejected", auto_disposition="auto_rejected",
             resolved_at=T0 + timedelta(hours=1))
    _counter(db, P1, "cp-esc", "Needs a person", auto_disposition="escalated_to_pm")
    _counter(db, P1, "cp-done", "Kickoff a week later", status="accepted", resolved_at=T0 + timedelta(hours=2),
             resolution_text="Fine")
    db.commit()

    v = requests_view(_view(db))
    assert [x["key"] for x in v["open"]] == [f"cp:{P1}:cp-esc", f"blocker:{P1}:b-1"]
    assert [(x["key"], x["how"]) for x in v["auto"]] == [("auto:cp-auto", "Rejected automatically")]
    assert [(x["key"], x["verdict"]) for x in v["decided"]] == [(f"cp:{P1}:cp-done", "accept")]


def test_kit_history_counts_only_sends_that_reached_a_partner(db):
    from app.services.cert_console_rollout import kit_overview
    _ship(db, P1)
    _ship(db, P2, status="pending")
    db.commit()
    k = kit_overview(_view(db))
    assert [(s["version"], s["partners"], s["items"]) for s in k["ships"]] == [(1, 1, 2)]


def test_a_reply_to_one_question_leaves_the_partners_other_asks_open(db, monkeypatch):
    """Two open questions and a real request from one partner; the reply names the first question."""
    from app.api import phase_c as pc
    from app.models.phase_c import A2AMessage, CounterProposal, NegotiationMessage, NegotiationThread

    _counter(db, P1, "cp-real", "Move go-live by three weeks")
    _question(db, P1, "corr-1", "First question")
    _question(db, P1, "corr-2", "Second question")
    db.add(NegotiationThread(id="t-1", change_request_id=CID, partner_id=P1, kind="general"))
    for corr in ("corr-1", "corr-2"):
        db.add(NegotiationMessage(thread_id="t-1", role="partner", content=corr, correlation_id=corr))
    db.commit()

    sent = []

    async def fake_notify(*args, **kwargs):
        sent.append(kwargs.get("correlation_id"))

    monkeypatch.setattr(pc, "notify_partner", fake_notify)
    monkeypatch.setattr(pc, "get_negotiation_thread", lambda *a, **k: {})
    user = SimpleNamespace(id="u1", role="admin", full_name="Operator", username="op", email="op@example.com")

    asyncio.run(pc.approve_and_respond(
        CID, P1, pc.NegotiationRespondRequest(response_text="Reuse it.", query_correlation_id="corr-1"),
        db, user, kind="general"))

    assert sent == ["corr-1"]
    status = {m.id: m.status for m in db.query(A2AMessage).filter(A2AMessage.task_type == "query")}
    assert status == {"q-corr-1": "completed", "q-corr-2": "submitted"}
    cps = {cp.id: str(getattr(cp.status, "value", cp.status)) for cp in db.query(CounterProposal)}
    assert cps == {"cp-real": "open", "shadow-corr-1": "answered", "shadow-corr-2": "open"}
