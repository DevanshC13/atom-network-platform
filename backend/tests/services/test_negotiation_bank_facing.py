# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""What the partner receives, and what is recorded, when the Authority handles negotiation.

- A copy minted from a partner's chat line is never decided automatically: not by
  the BRD classifier, not by the feasibility resolver, not by a cluster decision.
- A decision on a counter raised from a query names that query (ruling of 20 Nov),
  and both counter variants carry the general channel.
- A partner's silence, or the PM ending a round early, never accepts the partner's
  own asks.
- The cluster analyzer gives no recommendation rather than a made-up "modify".
"""
from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

CID, PID = "chg-1", "p-1"
QUERY_PAYLOAD = {"query_id": "q-77", "question": "Can the window be 8 s?", "message": "Can the window be 8 s?"}
COUNTER_PAYLOAD = {"counter_proposal_id": "counter-1", "justification": "need 8 s"}


@pytest.fixture
def factory():
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool

    import app.models  # noqa: F401 — register models
    from app.core.database import Base
    from app.models.authority_policy import AuthorityPolicy
    from app.models.brd import BRD
    from app.models.change_request import ChangeRequest
    from app.models.escalation_ticket import EscalationTicket
    from app.models.phase_c import (
        A2AMessage, BRDRequirement, ChangePartnerAssignment, CounterProposal, NegotiationCluster,
        NegotiationClusterMember, NegotiationMessage, NegotiationRoundState, NegotiationThread, PartnerAgent,
    )
    from app.models.resolver_recommendation import ResolverRecommendation
    from app.models.tech_spec import TechSpec

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=[t.__table__ for t in (
        ChangeRequest, PartnerAgent, ChangePartnerAssignment, A2AMessage, CounterProposal, NegotiationCluster,
        NegotiationClusterMember, NegotiationRoundState, NegotiationThread, NegotiationMessage, BRDRequirement,
        ResolverRecommendation, EscalationTicket, AuthorityPolicy, BRD, TechSpec,
    )])
    return sessionmaker(bind=engine)


@pytest.fixture
def db(factory):
    from app.models.change_request import ChangeRequest
    from app.models.phase_c import ChangePartnerAssignment, PartnerAgent

    s = factory()
    s.add(ChangeRequest(id=CID, initial_prompt="x", created_by="u1", negotiation_version=1))
    s.add(PartnerAgent(id=PID, name="Olive", endpoint_url="http://example", api_key="k"))
    s.add(ChangePartnerAssignment(id="a-1", change_request_id=CID, partner_id=PID))
    s.commit()
    yield s
    s.close()


@pytest.fixture
def sent(monkeypatch):
    calls = []

    async def _notify(partner_id, task_type, payload, **kw):
        calls.append((task_type, payload))
        return {"ok": True}

    monkeypatch.setattr("app.api.phase_c.notify_partner", _notify)
    monkeypatch.setattr("app.services.partner_dispatch.notify_partner", _notify)
    monkeypatch.setattr("app.services.negotiation_service.record_linked_message", lambda *a, **k: None)
    return calls


def _cp(db, cp_id, payload, *, originator="partner", counter_id=None, classification=None):
    from app.models.phase_c import CounterProposal, CounterProposalStatus

    cp = CounterProposal(id=cp_id, change_request_id=CID, partner_id=PID, assignment_id="a-1",
                         counter_proposal_id=counter_id or f"wire-{cp_id}", status=CounterProposalStatus.OPEN,
                         originator=originator, negotiation_round=1, justification="need 8 s",
                         payload=payload, brd_classification=classification)
    db.add(cp)
    db.commit()
    return cp


def _status(db):
    from app.models.phase_c import CounterProposal
    db.expire_all()
    return {cp.id: str(getattr(cp.status, "value", cp.status)) for cp in db.query(CounterProposal)}


# ── Nothing is decided automatically from a chat line ───────────────────────

def _classify_as_violation(db, monkeypatch):
    from app.models.phase_c import AutoDisposition, NegotiationCluster
    from app.services import negotiation_extended as ne

    async def _classify(cp, db_, brd_text=""):
        return "mandatory_violation", AutoDisposition.AUTO_REJECTED.value, {"requirement": "Cutoff", "reason": "x"}

    cluster = NegotiationCluster(id="cl-1", change_request_id=CID, cluster_key="k", category="general",
                                 topic_summary="Window", partner_count=0)
    db.add(cluster)
    db.commit()

    async def _route(cp, category, db_):
        return cluster

    async def _summary(cluster_, db_):
        return None

    monkeypatch.setattr("app.agents.negotiation_classifier.classify_counter_proposal", _classify)
    monkeypatch.setattr(ne, "_route_to_cluster", _route)
    monkeypatch.setattr(ne, "_refresh_cluster_ai_summary", _summary)
    monkeypatch.setattr("app.services.notifications.notify_mandatory_rejection", lambda *a, **k: None)
    return ne


def test_a_chat_line_that_conflicts_with_a_mandatory_requirement_is_not_answered_automatically(db, sent, monkeypatch):
    ne = _classify_as_violation(db, monkeypatch)
    cp = _cp(db, "chat", QUERY_PAYLOAD)
    asyncio.run(ne.classify_and_cluster_cp(cp, db))
    assert sent == []
    assert _status(db) == {"chat": "open"}
    assert cp.auto_disposition == "auto_rejected"   # still recorded, as a hint


def test_a_structured_counter_that_conflicts_is_still_rejected_automatically(db, sent, monkeypatch):
    ne = _classify_as_violation(db, monkeypatch)
    cp = _cp(db, "real", COUNTER_PAYLOAD, counter_id="counter-1")
    asyncio.run(ne.classify_and_cluster_cp(cp, db))
    assert [(t, p["decision"]) for t, p in sent] == [("counter_decision", "REJECT")]
    assert _status(db) == {"real": "rejected"}


def test_the_resolver_records_a_brd_conflict_on_a_chat_line_and_sends_nothing(factory, db, sent, monkeypatch):
    from app.agents import feasibility_resolver as fr
    from app.models.phase_c import A2AMessage, BRDRequirement
    from app.models.resolver_recommendation import ResolverRecommendation

    db.add(BRDRequirement(id="r1", change_request_id=CID, label="Cutoff", is_mandatory=True))
    db.add(A2AMessage(id="m1", change_request_id=CID, partner_id=PID, direction="inbound", task_type="query",
                      status="submitted", payload={"payload": {**QUERY_PAYLOAD, "correlation_id": "q-77"}}))
    db.commit()

    async def _violates(reqs, text, payload, brd):
        return True, "Cutoff", "asks to move a fixed cutoff"

    async def _resolve(**kw):
        return {"recommended_action": "clarify_inline", "draft_response": "The cutoff is fixed.", "_meta": {}}

    async def _impact(**kw):
        return {"needs_doc_change": False}

    monkeypatch.setattr("app.core.database.SessionLocal", factory)
    monkeypatch.setattr("app.agents.negotiation_classifier._ai_mandatory_violation_check", _violates)
    monkeypatch.setattr(fr, "resolve_message", _resolve)
    monkeypatch.setattr("app.agents.doc_impact.assess_doc_impact", _impact)
    monkeypatch.setattr("app.services.product_kit_query.latest_kit_docs", lambda *a, **k: [])
    monkeypatch.setattr("app.rag.retrieval.retrieve", lambda *a, **k: [])

    asyncio.run(fr.auto_resolve_background("m1", CID))

    assert sent == []
    db.expire_all()
    (rec,) = db.query(ResolverRecommendation).all()
    content = json.loads(rec.content)
    assert content["recommended_action"] == "clarify_inline"
    assert content["brd_conflict"] == {"requirement": "Cutoff", "reason": "asks to move a fixed cutoff"}


def test_a_cluster_decision_settles_real_requests_and_leaves_chat_lines_to_be_answered(db, sent):
    from fastapi import BackgroundTasks

    from app.api import negotiation_mgmt as nm
    from app.models.phase_c import NegotiationCluster, NegotiationClusterMember

    _cp(db, "real", COUNTER_PAYLOAD, counter_id="counter-1")
    _cp(db, "chat", QUERY_PAYLOAD)
    db.add(NegotiationCluster(id="cl-1", change_request_id=CID, cluster_key="k", category="general",
                              topic_summary="Window", partner_count=1))
    for cp_id in ("real", "chat"):
        db.add(NegotiationClusterMember(id=f"m-{cp_id}", cluster_id="cl-1", counter_proposal_id=cp_id,
                                        partner_id=PID))
    db.commit()

    bg = BackgroundTasks()
    asyncio.run(nm.decide_cluster(CID, "cl-1", nm.ClusterDecisionRequest(decision="accept", decision_text="Fine."),
                                  bg, db, SimpleNamespace(id="u1")))
    assert _status(db) == {"real": "accepted", "chat": "open"}
    assert [t.kwargs["counter_proposal_id"] for t in bg.tasks] == ["counter-1"]


# ── query_id and channel on decisions (ruling of 20 Nov) ────────────────────

def test_the_originating_query_is_named_only_for_a_query_raised_counter():
    from app.services.negotiation_extended import originating_query_id

    assert originating_query_id(SimpleNamespace(payload=QUERY_PAYLOAD)) == "q-77"
    assert originating_query_id(SimpleNamespace(payload={"correlation_id": "q-9", "message": "x"})) == "q-9"
    assert originating_query_id(SimpleNamespace(payload=COUNTER_PAYLOAD)) is None
    assert originating_query_id(SimpleNamespace(payload=None)) is None


def test_the_product_owners_decision_carries_channel_and_query_id(db, sent):
    from app.api.phase_c import _send_counter_decision
    from app.models.phase_c import PartnerAgent

    cp = _cp(db, "chat", QUERY_PAYLOAD)
    asyncio.run(_send_counter_decision(db.get(PartnerAgent, PID), CID, cp, "ACCEPT", "agreed", db))
    ((task_type, payload),) = sent
    assert task_type == "clarification_response"
    assert (payload["message_kind"], payload["channel"], payload["query_id"]) == ("COUNTER_DECISION", "general", "q-77")


def test_a_decision_on_a_partner_counter_names_no_query(db, sent):
    from app.api.phase_c import _send_counter_decision
    from app.models.phase_c import PartnerAgent

    cp = _cp(db, "real", COUNTER_PAYLOAD, counter_id="counter-1")
    asyncio.run(_send_counter_decision(db.get(PartnerAgent, PID), CID, cp, "REJECT", "no", db))
    ((_, payload),) = sent
    assert payload["channel"] == "general" and payload["query_id"] is None


def test_the_automatic_decision_names_the_originating_query(db, sent):
    from app.models.phase_c import AutoDisposition
    from app.services import negotiation_extended as ne

    cp = _cp(db, "chat", QUERY_PAYLOAD, counter_id="counter-1")
    asyncio.run(ne._auto_resolve_cp(cp, AutoDisposition.AUTO_ACCEPTED.value, db))
    ((task_type, payload),) = sent
    assert task_type == "counter_decision"
    assert (payload["decision"], payload["in_response_to"], payload["query_id"]) == ("ACCEPT", "counter-1", "q-77")


def test_the_counter_back_variant_carries_the_general_channel(db, sent):
    from app.api.phase_c import CounterBackRequest, counter_back_proposal

    _cp(db, "real", COUNTER_PAYLOAD, counter_id="counter-1")
    asyncio.run(counter_back_proposal(CID, PID, "real", CounterBackRequest(justification="7 s"),
                                      db, SimpleNamespace(id="u1", email="pm@x", username="pm")))
    variants = [p for t, p in sent if t == "clarification_response"]
    assert [(p["message_kind"], p["channel"]) for p in variants] == [("COUNTER_PROPOSAL", "general")]


# ── Silence and ending a round early ────────────────────────────────────────

def test_silence_accepts_the_authoritys_counter_but_never_the_partners_own_ask(db, monkeypatch):
    from app.models.phase_c import ORIGINATOR_AUTHORITY, NegotiationRoundState
    from app.services.negotiation_extended import apply_silent_acceptances

    monkeypatch.setattr("app.services.notifications.notify_round_silently_closed", lambda *a, **k: None)
    _cp(db, "ask", QUERY_PAYLOAD)
    _cp(db, "theirs", COUNTER_PAYLOAD, counter_id="counter-1")
    _cp(db, "ours", {"counter_proposal_id": "authority-counter-1"}, originator=ORIGINATOR_AUTHORITY)
    db.add(NegotiationRoundState(change_request_id=CID, partner_id=PID, round_number=1, status="open",
                                 started_at=datetime.now(timezone.utc) - timedelta(days=1),
                                 deadline_at=datetime.now(timezone.utc) - timedelta(minutes=5)))
    db.commit()

    affected, _ = apply_silent_acceptances(db)
    assert affected == [f"{CID}:{PID}"]
    assert _status(db) == {"ask": "open", "theirs": "open", "ours": "accepted"}


def test_ending_a_round_early_leaves_undecided_partner_asks_open(db):
    from app.models.phase_c import ORIGINATOR_AUTHORITY
    from app.services.negotiation_extended import finalize_negotiation

    _cp(db, "ask", QUERY_PAYLOAD)
    _cp(db, "theirs", COUNTER_PAYLOAD, counter_id="counter-1")
    _cp(db, "violation", {"counter_proposal_id": "counter-2"}, counter_id="counter-2",
        classification="mandatory_violation")
    _cp(db, "ours", {"counter_proposal_id": "authority-counter-1"}, originator=ORIGINATOR_AUTHORITY)

    finalize_negotiation(CID, "u1", db)
    db.commit()
    assert _status(db) == {"ask": "open", "theirs": "open", "violation": "rejected", "ours": "accepted"}


# ── Cluster analyzer ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("reply, expected", [
    ('{"summary": "s", "recommendation": "Accept", "confidence": 0.8}', "accept"),
    ('{"summary": "s", "confidence": 0.8}', None),
    ('{"summary": "s", "recommendation": "escalate"}', None),
])
def test_the_analyzer_only_recommends_what_the_model_said(monkeypatch, reply, expected):
    from app.agents import cluster_analyzer as ca

    async def _llm(**kw):
        return reply

    monkeypatch.setattr(ca, "call_llm", _llm)
    out = asyncio.run(ca.analyze_cluster("general", "Window", ["need 8 s"], ["Olive"]))
    assert out["recommendation"] == expected


def test_the_analyzer_gives_no_recommendation_when_the_model_fails(monkeypatch):
    from app.agents import cluster_analyzer as ca

    async def _llm(**kw):
        raise RuntimeError("model down")

    monkeypatch.setattr(ca, "call_llm", _llm)
    out = asyncio.run(ca.analyze_cluster("general", "Window", ["need 8 s"], ["Olive"]))
    assert out["recommendation"] is None
