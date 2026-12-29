# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Deciding a partner's ask from its conversation, and the read-only Decisions tally.

A reply can carry Accept, Counter-offer or Reject (``app.services.cert_console_decide``). Each
verdict sends exactly one message to the partner, tied to the partner's own question, and settles
the partner's same-round repeats with it. A plain reply only answers. The tally
(``cert_console_rollout.tally``) lists what a person decided, per partner, and what partners owe.
"""
from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

CID, P1, P2 = "chg-1", "p-1", "p-2"
T0 = datetime(2026, 12, 1, tzinfo=timezone.utc)


@pytest.fixture
def db():
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool

    import app.models  # noqa: F401 — register models
    from app.core.database import Base
    from app.models.change_request import ChangeRequest
    from app.models.phase_c import (
        A2AMessage, Blocker, ChangePartnerAssignment, CounterProposal, NegotiationCluster,
        NegotiationClusterMember, NegotiationMessage, NegotiationRoundState, NegotiationThread,
        PartnerAgent,
    )
    from app.models.resolver_recommendation import ResolverRecommendation
    from app.models.user import User

    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine, tables=[t.__table__ for t in (
        User, ChangeRequest, PartnerAgent, ChangePartnerAssignment, A2AMessage, Blocker, CounterProposal,
        NegotiationCluster, NegotiationClusterMember, NegotiationRoundState, NegotiationThread,
        NegotiationMessage, ResolverRecommendation,
    )])
    s = sessionmaker(bind=engine)()
    s.add(User(id="u1", username="pm", email="pm@example.invalid", password_hash="x", full_name="Priya PM", role="admin"))
    s.add(ChangeRequest(id=CID, initial_prompt="x", title="Escalation API", created_by="u1", negotiation_version=1))
    for pid, name in ((P1, "Olive Partner"), (P2, "Birch Partner")):
        s.add(PartnerAgent(id=pid, name=name, endpoint_url="https://partner.invalid"))
        s.add(ChangePartnerAssignment(id=f"a-{pid}", change_request_id=CID, partner_id=pid, status="received"))
    s.add(A2AMessage(change_request_id=CID, partner_id=P1, direction="outbound", task_type="change_communication",
                     status="delivered", created_at=T0, payload={"payload": {"kit_version": 1}}))
    s.commit()
    yield s
    s.close()


@pytest.fixture
def sent(monkeypatch):
    out = []

    async def fake_notify(partner_id, task_type, payload, **kw):
        out.append(SimpleNamespace(partner=partner_id, task=task_type, payload=payload))

    import app.api.phase_c as pc
    import app.services.partner_dispatch as pd
    monkeypatch.setattr(pc, "notify_partner", fake_notify)
    monkeypatch.setattr(pd, "notify_partner", fake_notify)
    return out


USER = SimpleNamespace(id="u1", role=SimpleNamespace(value="admin"), full_name="Priya PM", username="pm",
                       email="pm@example.invalid")


def _question(db, pid, corr, text, at=2, shadow=True, rnd=1):
    """An inbound chat line, its log row and (before the freeze) its counter-proposal copy."""
    from app.models.phase_c import A2AMessage, CounterProposal, NegotiationMessage
    from app.services.negotiation_service import get_or_create_thread
    db.add(A2AMessage(id=f"q-{corr}", change_request_id=CID, partner_id=pid, direction="inbound", task_type="query",
                      status="submitted", created_at=T0 + timedelta(minutes=at),
                      payload={"payload": {"message": text, "correlation_id": corr, "query_id": corr}}))
    t = get_or_create_thread(db, CID, pid, "general")
    db.add(NegotiationMessage(thread_id=t.id, role="partner", content=text, correlation_id=corr,
                              created_at=T0 + timedelta(minutes=at)))
    if shadow:
        db.add(CounterProposal(
            id=f"shadow-{corr}", change_request_id=CID, partner_id=pid, assignment_id=f"a-{pid}",
            counter_proposal_id=f"cp-{corr}", status="open", originator="partner", justification=text,
            negotiation_round=rnd, payload={"message": text, "query_id": corr}, created_at=T0 + timedelta(minutes=at)))
    db.commit()


def _pair(db, pid=P1):
    from app.services import cert_console_conv as cv
    return cv.pair(db, CID, pid)


def _decide(db, reply_to, verdict, text, pid=P1):
    from app.services import cert_console_decide as cd
    return asyncio.run(cd.decide(db, _pair(db, pid), reply_to, verdict, text, USER))


def _cp(db, cp_id):
    from app.models.phase_c import CounterProposal
    db.expire_all()
    return db.get(CounterProposal, cp_id)


def test_accept_sends_one_decision_for_the_partners_question(db, sent):
    _question(db, P1, "c1", "Relax the callback to 5 minutes")
    r = _decide(db, "q:general:c1", "accept", "Yes, 5 minutes is fine")
    assert r["settled"] == 1
    [m] = sent
    assert m.payload["message_kind"] == "COUNTER_DECISION" and m.payload["decision"] == "ACCEPT"
    assert m.payload["query_id"] == "c1" and m.payload["resolution_text"] == "Yes, 5 minutes is fine"
    cp = _cp(db, "shadow-c1")
    assert cp.status.value == "accepted" and cp.resolution_text == "Yes, 5 minutes is fine"
    # the question is no longer open, and the timeline shows the decision on it
    q = next(x for x in _pair(db).messages() if x["id"] == "q:general:c1")
    assert q["question"]["open"] is False and q["question"]["decided"] == "Accepted"


def test_reject_and_counter_each_send_one_message_with_the_query_id(db, sent):
    _question(db, P1, "c1", "Drop the signature check")
    _question(db, P1, "c2", "Go live three weeks later", at=3)
    _decide(db, "q:general:c1", "reject", "The signature check is mandatory")
    _decide(db, "q:general:c2", "counter", "Two weeks later is possible")
    assert [(m.payload["message_kind"], m.payload.get("decision")) for m in sent] == [
        ("COUNTER_DECISION", "REJECT"), ("COUNTER_PROPOSAL", "COUNTER")]
    assert [m.payload["query_id"] for m in sent] == ["c1", "c2"]
    assert _cp(db, "shadow-c2").status.value == "countered_back"


def test_repeats_in_the_same_round_are_settled_together_and_each_is_told(db, sent):
    _question(db, P1, "c1", "Relax the callback to 5 minutes!")
    _question(db, P1, "c2", "relax the callback to 5 minutes", at=3)
    _question(db, P1, "c3", "Relax the callback to 5 minutes", at=4, rnd=2)   # a later round is its own ask
    qs = {x["id"]: x["question"] for x in _pair(db).messages() if x.get("question")}
    assert qs["q:general:c1"]["asked"] == 2 and qs["q:general:c1"]["decidable"]
    assert qs["q:general:c2"]["repeatOf"] == "q:general:c1" and not qs["q:general:c2"]["decidable"]
    assert qs["q:general:c3"]["decidable"] and qs["q:general:c3"]["repeatOf"] is None
    r = _decide(db, "q:general:c1", "reject", "No")
    assert r["settled"] == 2
    # one decision per question, each tied to its own query, so neither stays pending on the partner
    assert [(m.payload.get("decision"), m.payload["query_id"]) for m in sent] == [("REJECT", "c1"), ("REJECT", "c2")]
    assert _cp(db, "shadow-c2").status.value == "rejected"
    assert _cp(db, "shadow-c3").status.value == "open"
    open_q = {x["id"]: x["question"]["open"] for x in _pair(db).messages() if x.get("question")}
    assert open_q == {"q:general:c1": False, "q:general:c2": False, "q:general:c3": True}


def test_a_question_without_a_copy_cannot_be_decided(db, sent):
    from app.services.cert_console_conv import Refused
    _question(db, P1, "c1", "After the freeze: where is the test pack?", shadow=False)
    with pytest.raises(Refused):
        _decide(db, "q:general:c1", "accept", "ok")
    assert sent == []


def test_a_plain_reply_answers_and_is_not_a_decision(db, sent):
    from app.models.change_request import ChangeRequest
    from app.services import cert_console_conv as cv
    from app.services import cert_console_rollout as ro
    _question(db, P1, "c1", "Is a separate endpoint needed?")
    asyncio.run(cv.send_to_bank(db, CID, P1, "general", "No, reuse the existing one", USER, correlation_id="c1"))
    assert _cp(db, "shadow-c1").status.value == "answered"
    t = ro.tally(ro.Negotiation(db, db.get(ChangeRequest, CID)))
    assert t["decided"] == [] and t["next"] == []


def test_a_structured_request_card_is_decided_by_its_counter_id(db, sent):
    from app.models.phase_c import CounterProposal, NegotiationMessage
    from app.services.negotiation_service import get_or_create_thread
    db.add(CounterProposal(id="cp-form", change_request_id=CID, partner_id=P1, assignment_id=f"a-{P1}",
                           counter_proposal_id="counter-form", status="open", originator="partner",
                           justification="Timeline: +2 weeks", payload={"counter_proposal_id": "counter-form"},
                           created_at=T0 + timedelta(minutes=5)))
    t = get_or_create_thread(db, CID, P1, "general")
    db.add(NegotiationMessage(thread_id=t.id, role="partner", content="Timeline: +2 weeks", counter_proposal_id="cp-form",
                              created_at=T0 + timedelta(minutes=5)))
    db.commit()
    card = next(x for x in _pair(db).messages() if x.get("card"))
    assert card["card"]["cpId"] == "cp-form" and card["card"]["open"]
    _decide(db, card["id"], "accept", "Two weeks agreed")
    [m] = sent
    assert m.payload["decision"] == "ACCEPT" and m.payload["query_id"] is None
    assert m.payload["in_response_to"] == "counter-form"


def test_hints_are_advisory_and_name_other_partners(db, sent):
    from app.models.phase_c import NegotiationCluster, NegotiationClusterMember
    from app.models.resolver_recommendation import ResolverRecommendation
    _question(db, P1, "c1", "Can the timeout be 5 minutes?")
    _question(db, P2, "c2", "We need a 5 minute timeout", at=3)
    db.add(ResolverRecommendation(change_request_id=CID, partner_id=P1, a2a_message_id="q-c1", message_type="query",
                                  content=json.dumps({"recommended_action": "wait_for_round_close",
                                                      "brd_conflict": {"requirement": "R-7", "reason": "30s is mandated"}})))
    db.add(NegotiationCluster(id="cl-1", change_request_id=CID, cluster_key="timeout", category="limits",
                              topic_summary="Longer timeout"))
    db.add(NegotiationClusterMember(cluster_id="cl-1", counter_proposal_id="shadow-c1", partner_id=P1))
    db.add(NegotiationClusterMember(cluster_id="cl-1", counter_proposal_id="shadow-c2", partner_id=P2))
    db.commit()
    q = next(x for x in _pair(db).messages() if x["id"] == "q:general:c1")
    assert [h["type"] for h in q["hints"]] == ["change_request", "brd_conflict", "others"]
    assert q["hints"][2]["convs"] == [{"id": f"{CID}:{P2}", "bank": "Birch Partner"}]
    assert sent == [] and _cp(db, "shadow-c1").status.value == "open"


def test_tally_lists_decisions_per_partner_offers_waiting_and_kit_changes(db, sent):
    from app.models.change_request import ChangeRequest
    from app.models.phase_c import NegotiationCluster, NegotiationClusterMember
    from app.services import cert_console_rollout as ro
    _question(db, P1, "c1", "Go live later")
    _question(db, P2, "c2", "Go live later please", at=3)
    _question(db, P1, "c3", "Drop the signature", at=4)
    db.add(NegotiationCluster(id="cl-1", change_request_id=CID, cluster_key="t", category="timeline",
                              topic_summary="Later go-live"))
    db.add(NegotiationClusterMember(cluster_id="cl-1", counter_proposal_id="shadow-c1", partner_id=P1))
    db.add(NegotiationClusterMember(cluster_id="cl-1", counter_proposal_id="shadow-c2", partner_id=P2))
    db.commit()
    _decide(db, "q:general:c1", "accept", "Agreed, 2 weeks")
    _decide(db, "q:general:c2", "counter", "One week", pid=P2)
    _decide(db, "q:general:c3", "reject", "Mandatory")

    t = ro.tally(ro.Negotiation(db, db.get(ChangeRequest, CID)))
    assert sorted((d["bank"]["id"], d["verdict"]) for d in t["decided"]) == [(P1, "accept"), (P1, "reject"), (P2, "modify")]
    assert all(d["convId"] == f"{CID}:{d['bank']['id']}" and d["by"] == "Priya PM" for d in t["decided"])
    [g] = t["groups"]
    assert g["topic"] == "Later go-live" and g["verdicts"] == {"accept": 1, "modify": 1}
    [w] = t["waitingOnPartners"]
    assert w["bank"]["id"] == P2 and w["terms"] == "One week" and w["deadline"]
    assert t["counts"] == {"waitingOnYou": 0, "waitingOnPartners": 1, "decided": 3}
    [line] = t["next"]
    assert line["key"] == "cluster:cl-1" and line["banks"] == 2


def test_an_old_answer_recorded_as_accepted_is_not_a_decision(db, sent):
    """Before `answered` existed, a reply marked the chat copy accepted, with no resolution entry."""
    from app.models.change_request import ChangeRequest
    from app.services import cert_console_rollout as ro
    _question(db, P1, "c1", "Is a separate endpoint needed?")
    cp = _cp(db, "shadow-c1")
    cp.status, cp.resolved_at, cp.resolution_text = "accepted", T0 + timedelta(hours=1), "No, reuse it"
    db.commit()
    t = ro.tally(ro.Negotiation(db, db.get(ChangeRequest, CID)))
    assert t["decided"] == [] and t["next"] == []


def test_a_declined_counter_offer_does_not_go_into_the_kit(db, sent):
    from app.models.change_request import ChangeRequest
    from app.models.phase_c import CounterProposal
    from app.services import cert_console_rollout as ro
    _question(db, P1, "c1", "Go live later")
    _decide(db, "q:general:c1", "counter", "One week")
    offer = db.query(CounterProposal).filter_by(originator="npci").one()
    t = ro.tally(ro.Negotiation(db, db.get(ChangeRequest, CID)))
    assert [(d["partnerAnswer"], d["intoKit"]) for d in t["decided"]] == [("waiting", True)]
    offer.status = "rejected"
    db.commit()
    t = ro.tally(ro.Negotiation(db, db.get(ChangeRequest, CID)))
    assert [(d["partnerAnswer"], d["intoKit"]) for d in t["decided"]] == [("declined", False)]
    assert t["next"] == [] and t["waitingOnPartners"] == []


def test_conversation_list_shows_offers_waiting_on_the_partner(db, sent):
    from app.services import cert_console_conv as cv
    _question(db, P2, "c2", "Go live later")
    _decide(db, "q:general:c2", "counter", "One week", pid=P2)
    out = cv.list_conversations(db, [CID], {"awaitingPartner": True})
    assert [r["bankId"] for r in out["items"]] == [P2]
    assert out["items"][0]["awaitingPartner"] == 1
    assert out["awaitingPartner"] == 1


def test_a_counter_offer_opens_no_new_round(db, sent):
    from app.models.phase_c import NegotiationRoundState
    _question(db, P2, "c2", "Go live later")
    _decide(db, "q:general:c2", "counter", "One week", pid=P2)
    assert db.query(NegotiationRoundState).count() == 0


def test_a_counter_offer_answers_its_question_once_in_the_timeline(db, sent):
    _question(db, P1, "c1", "Go live later")
    _decide(db, "q:general:c1", "counter", "One week")
    mine = [x for x in _pair(db).messages() if x.get("mine")]
    assert len(mine) == 1 and mine[0]["task"] == "counter_proposal"
    assert mine[0]["replyTo"]


def test_repeat_counter_offers_answer_each_repeat(db, sent):
    _question(db, P1, "c1", "Go live later")
    _question(db, P1, "c2", "go live later", at=3)
    _decide(db, "q:general:c1", "counter", "One week")
    assert [(m.payload.get("message_kind") or m.task, m.payload.get("query_id")) for m in sent][1] ==         ("clarification_response", "c2")


def test_nothing_is_decided_after_the_freeze(db, sent):
    import pytest
    from app.models.change_request import ChangeRequest
    from app.services.cert_console_decide import Refused
    _question(db, P1, "c1", "Go live later")
    db.get(ChangeRequest, CID).negotiation_frozen_at = datetime.now(timezone.utc)
    db.commit()
    q = next(x for x in _pair(db).messages() if x["id"] == "q:general:c1")
    assert q["question"]["decidable"] is False
    with pytest.raises(Refused):
        _decide(db, "q:general:c1", "accept", "Yes")
    assert sent == []


def test_the_next_kit_is_planned_from_each_partners_decisions(db, sent):
    from app.services.negotiation_extended import collect_round_outcomes
    _question(db, P1, "c1", "Go live later")
    _question(db, P2, "c2", "Drop the signature check")
    _decide(db, "q:general:c1", "accept", "Two weeks later is fine")
    _decide(db, "q:general:c2", "reject", "The signature check is mandatory", pid=P2)
    out = {o["topic"]: o for o in collect_round_outcomes(CID, db)}
    assert len(out) == 2
    rationales = sorted(o["rationale"] for o in out.values())
    assert rationales == ["Birch Partner: not accepted — The signature check is mandatory",
                          "Olive Partner: accepted — Two weeks later is fine"]


def test_a_declined_counter_offer_is_planned_as_not_adopted(db, sent):
    from app.models.phase_c import CounterProposal
    from app.services.negotiation_extended import collect_round_outcomes
    _question(db, P1, "c1", "Go live later")
    _decide(db, "q:general:c1", "counter", "One week")
    db.query(CounterProposal).filter_by(originator="npci").one().status = "rejected"
    db.commit()
    [o] = collect_round_outcomes(CID, db)
    assert o["decision"] == "reject"


def test_continue_round_closes_only_structured_partner_counters(db, sent):
    from app.models.phase_c import CounterProposal
    from app.services.negotiation_extended import structured_partner_asks
    _question(db, P1, "c1", "Go live later")                       # chat copy: stays open
    _question(db, P2, "c2", "Ask", shadow=False)
    db.add(CounterProposal(id="form-1", change_request_id=CID, partner_id=P2, assignment_id=f"a-{P2}",
                           counter_proposal_id="cp-form-1", status="open", originator="partner",
                           justification="Longer timeout", negotiation_round=1,
                           payload={"counter_proposal_id": "cp-form-1"}))
    db.add(CounterProposal(id="offer-1", change_request_id=CID, partner_id=P2, assignment_id=f"a-{P2}",
                           counter_proposal_id="cp-offer-1", status="open", originator="npci",
                           justification="One week", negotiation_round=1, payload={"in_response_to": "x"}))
    db.commit()
    assert [c.id for c in structured_partner_asks(CID, db)] == ["form-1"]


def _questions(db, pid=P1):
    return {x["id"]: x["question"] for x in _pair(db, pid).messages() if x.get("question")}


def _waiting_on_you(db):
    from app.models.change_request import ChangeRequest
    from app.services import cert_console_rollout as ro
    return ro.tally(ro.Negotiation(db, db.get(ChangeRequest, CID)))["counts"]["waitingOnYou"]


def test_a_declined_counter_offer_is_the_authoritys_to_decide_again(db, sent):
    from app.models.phase_c import CounterProposal
    _question(db, P1, "c1", "Go live later")
    _decide(db, "q:general:c1", "counter", "One week")
    assert not _questions(db)["q:general:c1"]["declined"]
    db.query(CounterProposal).filter_by(originator="npci").one().status = "rejected"
    db.commit()
    q = _questions(db)["q:general:c1"]
    assert q["declined"] and q["decidable"] and "declined by the partner" in q["decided"]
    assert _waiting_on_you(db) == 1
    _decide(db, "q:general:c1", "counter", "Ten days, then")
    assert [m.payload.get("decision") for m in sent] == ["COUNTER", "COUNTER"]
    # The new offer is open: the earlier refusal no longer makes the ask the authority's.
    q = _questions(db)["q:general:c1"]
    assert not q["declined"] and not q["decidable"]
    assert _waiting_on_you(db) == 0


def test_a_declined_offer_cannot_be_decided_after_the_freeze(db, sent):
    from app.models.change_request import ChangeRequest
    from app.models.phase_c import CounterProposal
    _question(db, P1, "c1", "Go live later")
    _decide(db, "q:general:c1", "counter", "One week")
    db.query(CounterProposal).filter_by(originator="npci").one().status = "rejected"
    db.get(ChangeRequest, CID).negotiation_frozen_at = datetime.now(timezone.utc)
    db.commit()
    q = _questions(db)["q:general:c1"]
    assert not q["declined"] and not q["decidable"]
    assert _waiting_on_you(db) == 0


def test_a_repeat_settled_with_its_original_says_so_and_a_later_round_links_back(db, sent):
    _question(db, P1, "c1", "Relax the callback")
    _question(db, P1, "c2", "relax the callback", at=3)
    _question(db, P1, "c3", "Relax the callback", at=4, rnd=2)
    _decide(db, "q:general:c1", "reject", "No")
    qs = _questions(db)
    assert qs["q:general:c2"]["repeatOf"] == "q:general:c1" and qs["q:general:c2"]["decided"] == "Not accepted"
    assert qs["q:general:c3"]["askedBefore"] == "q:general:c1" and qs["q:general:c3"]["decidable"]
    assert qs["q:general:c1"]["askedBefore"] is None


def test_a_request_card_after_the_freeze_can_be_answered_with_a_note(db, sent):
    from app.models.change_request import ChangeRequest
    from app.models.phase_c import CounterProposal, NegotiationMessage
    from app.services import cert_console_conv as cv
    from app.services.negotiation_service import get_or_create_thread
    db.add(CounterProposal(id="cp-form", change_request_id=CID, partner_id=P1, assignment_id=f"a-{P1}",
                           counter_proposal_id="counter-form", status="open", originator="partner",
                           justification="Timeline: +2 weeks", payload={"counter_proposal_id": "counter-form"},
                           created_at=T0 + timedelta(minutes=5)))
    t = get_or_create_thread(db, CID, P1, "general")
    db.add(NegotiationMessage(thread_id=t.id, role="partner", content="Timeline: +2 weeks", counter_proposal_id="cp-form",
                              created_at=T0 + timedelta(minutes=5)))
    db.commit()
    card = next(x for x in _pair(db).messages() if x.get("card"))
    with pytest.raises(cv.Refused):
        cv.reply_plan(_pair(db), "negotiation", card["id"])
    db.get(ChangeRequest, CID).negotiation_frozen_at = datetime.now(timezone.utc)
    db.commit()
    assert cv.reply_plan(_pair(db), "negotiation", card["id"])["note"] is True


def test_decisions_link_to_their_message_and_groups_count_banks(db, sent):
    from app.models.change_request import ChangeRequest
    from app.services import cert_console_rollout as ro
    _question(db, P1, "c1", "Go live later")
    _decide(db, "q:general:c1", "accept", "Fine")
    [d] = ro.tally(ro.Negotiation(db, db.get(ChangeRequest, CID)))["decided"]
    assert d["msgId"] == "q:general:c1"
    assert any(x["id"] == d["msgId"] for x in _pair(db).messages())


def test_the_conversation_links_to_the_latest_attempt(db, sent):
    from app.models.phase_c import CertRun
    CertRun.__table__.create(db.get_bind(), checkfirst=True)
    assert _pair(db).conversation()["cflowId"] is None
    for n, flow in ((1, "flow-a"), (2, "flow-b")):
        db.add(CertRun(id=f"r{n}", change_request_id=CID, partner_id=P1, run_number=n, cflow_id=flow, status="completed"))
    db.commit()
    assert _pair(db).conversation()["cflowId"] == "flow-b"


def test_conversations_filter_on_the_same_partner_types_as_the_rest_of_the_console(db, sent):
    from app.models.phase_c import PartnerAgent
    from app.services import cert_console_conv as cv
    db.get(PartnerAgent, P1).partner_type = ["issuer_bank"]
    db.get(PartnerAgent, P2).partner_type = ["payment_service_provider"]
    db.commit()
    _question(db, P1, "c1", "Go live later")
    _question(db, P2, "c2", "Go live later")
    assert [r["bankId"] for r in cv.list_conversations(db, [CID], {"ptype": "bank"})["items"]] == [P1]
    assert [r["bankId"] for r in cv.list_conversations(db, [CID], {"ptype": "psp"})["items"]] == [P2]
