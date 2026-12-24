# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Console conversations: the timeline read from the conversation log, what a
typed message becomes, the single send path, "mark as handled", and who may
open a conversation."""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

CID, P1, P2 = "chg-1", "p-1", "p-2"
CONV = f"{CID}:{P1}"
T0 = datetime(2026, 12, 1, tzinfo=timezone.utc)
OWNER = SimpleNamespace(id="u1", role="product_owner", full_name="Pat Owner", username="pat", email="pat@example.test")


@pytest.fixture
def db():
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from app.core.database import Base
    from app.models.change_request import ChangeRequest
    from app.models.phase_c import (
        A2AMessage, Blocker, ChangePartnerAssignment, CounterProposal, NegotiationCluster,
        NegotiationClusterMember, NegotiationMessage, NegotiationRoundState, NegotiationThread, PartnerAgent,
    )
    from app.models.resolver_recommendation import ResolverRecommendation
    from app.models.user import User

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine, tables=[t.__table__ for t in (
        User, ChangeRequest, PartnerAgent, ChangePartnerAssignment, A2AMessage, Blocker, CounterProposal,
        NegotiationCluster, NegotiationClusterMember, NegotiationRoundState, NegotiationThread, NegotiationMessage,
        ResolverRecommendation,
    )])
    s = sessionmaker(bind=engine, expire_on_commit=False)()
    s.add(User(id="u1", username="pat", email="pat@example.test", password_hash="!", role="product_owner",
               full_name="Pat Owner"))
    s.add(ChangeRequest(id=CID, initial_prompt="x", title="Escalation API", created_by="u1", negotiation_version=1))
    for pid, name in ((P1, "Olive Partner"), (P2, "Birch Partner")):
        s.add(PartnerAgent(id=pid, name=name, endpoint_url="https://partner.invalid"))
        s.add(ChangePartnerAssignment(id=f"a-{pid}", change_request_id=CID, partner_id=pid, status="received"))
        s.add(NegotiationThread(id=f"t-{pid}", change_request_id=CID, partner_id=pid, kind="general"))
    s.add(A2AMessage(change_request_id=CID, partner_id=P1, direction="outbound", task_type="change_communication",
                     status="delivered", created_at=T0, payload={"payload": {"kit_version": 1}}))
    s.commit()
    yield s
    s.close()


def _ask(db, corr, text, minutes, pid=P1):
    """A partner question as it lands: the inbound query and its conversation-log row."""
    from app.models.phase_c import A2AMessage, NegotiationMessage, NegotiationRole
    db.add(A2AMessage(id=f"a2a-{corr}", change_request_id=CID, partner_id=pid, direction="inbound", task_type="query",
                      status="submitted", created_at=T0 + timedelta(minutes=minutes),
                      payload={"payload": {"message": text, "correlation_id": corr}}))
    db.add(NegotiationMessage(id=f"nm-{corr}", thread_id=f"t-{pid}", role=NegotiationRole.PARTNER, content=text,
                              correlation_id=corr, created_at=T0 + timedelta(minutes=minutes)))
    db.commit()


def _pair(db):
    from app.services import cert_console_conv as cv
    return cv.pair(db, CID, P1)


def _by_id(db):
    return {m["id"]: m for m in _pair(db).messages()}


def test_a_question_is_open_until_answered_and_the_answer_points_at_it(db):
    from app.models.phase_c import A2AMessage, NegotiationMessage, NegotiationRole
    _ask(db, "c1", "Is a separate callback endpoint needed?", 5)
    db.add(NegotiationMessage(id="d1", thread_id=f"t-{P1}", role=NegotiationRole.AI_DRAFT, content="Draft: reuse it.",
                              correlation_id="c1", created_at=T0 + timedelta(minutes=6)))
    db.commit()
    msgs = _by_id(db)
    assert msgs["q:general:c1"]["question"]["open"] is True
    assert msgs["draft:d1"]["replyTo"] == "q:general:c1", "the draft is shown while its question is open"

    db.add(NegotiationMessage(id="r1", thread_id=f"t-{P1}", role=NegotiationRole.PO_APPROVED, content="Reuse it.",
                              approved_by="u1", correlation_id="c1", created_at=T0 + timedelta(minutes=7)))
    db.get(A2AMessage, "a2a-c1").status = "completed"
    db.commit()
    msgs = _by_id(db)
    assert msgs["q:general:c1"]["question"]["open"] is False
    assert msgs["nm:r1"]["replyTo"] == "q:general:c1" and msgs["nm:r1"]["by"] == "Pat Owner"
    assert "draft:d1" not in msgs, "an answered question's draft is gone"
    assert [m["id"] for m in _pair(db).messages()][0].startswith("kit:"), "kit line first, by time"


def test_the_reply_link_comes_from_the_log_not_the_correlation_guess(db):
    from app.models.phase_c import NegotiationMessage, NegotiationRole
    _ask(db, "c1", "First?", 5)
    _ask(db, "c2", "Second?", 6)
    db.add(NegotiationMessage(id="r1", thread_id=f"t-{P1}", role=NegotiationRole.PO_APPROVED, content="Yes.",
                              approved_by="u1", reply_to_id="nm-c1", created_at=T0 + timedelta(minutes=7)))
    db.commit()
    assert _by_id(db)["nm:r1"]["replyTo"] == "q:general:c1"


def test_a_typed_message_answers_only_what_it_replies_to(db):
    from app.services import cert_console_conv as cv
    from app.models.phase_c import CounterProposal
    _ask(db, "c1", "First?", 5)
    db.add(CounterProposal(id="cp-1", change_request_id=CID, partner_id=P1, assignment_id=f"a-{P1}",
                           counter_proposal_id="counter-1", status="open", originator="partner",
                           justification="Move go-live", payload={"counter_proposal_id": "counter-1"}))
    from app.models.phase_c import NegotiationMessage, NegotiationRole
    db.add(NegotiationMessage(id="nm-cp", thread_id=f"t-{P1}", role=NegotiationRole.PARTNER, content="Move go-live",
                              counter_proposal_id="cp-1", created_at=T0 + timedelta(minutes=8)))
    db.commit()
    p = _pair(db)
    assert cv.reply_plan(p, "negotiation", "q:general:c1") == {"kind": "general", "correlation_id": "c1"}
    assert cv.reply_plan(p, "negotiation", None) == {"kind": "general", "note": True}
    assert cv.reply_plan(p, "blocker", None) == {"kind": "blocker"}
    with pytest.raises(cv.Refused, match="Choose Accept, Counter-offer or Reject"):
        cv.reply_plan(p, "negotiation", "nm:nm-cp")
    with pytest.raises(cv.Refused):
        cv.reply_plan(p, "negotiation", "nm:gone")


def test_send_to_bank_settles_one_question_and_logs_the_link(db, monkeypatch):
    from app.models.phase_c import A2AMessage, NegotiationMessage, NegotiationRole
    from app.services import cert_console_conv as cv, partner_dispatch
    sent = []

    async def fake_send(partner_id, kind, payload, **kw):
        sent.append({"partner_id": partner_id, "kind": kind, "payload": payload, **kw})
    monkeypatch.setattr(partner_dispatch, "notify_partner", fake_send)
    _ask(db, "c1", "First?", 5)
    _ask(db, "c2", "Second?", 6)
    asyncio.run(cv.send_to_bank(db, CID, P1, "general", "Yes, reuse it.", OWNER, correlation_id="c1"))

    assert db.get(A2AMessage, "a2a-c1").status == "completed"
    assert db.get(A2AMessage, "a2a-c2").status == "submitted", "the other question stays open"
    reply = db.query(NegotiationMessage).filter_by(role=NegotiationRole.PO_APPROVED).one()
    assert reply.reply_to_id == "nm-c1" and reply.direction == "outbound"
    assert sent[0]["payload"]["correlation_id"] == "c1" and "message_kind" not in sent[0]["payload"]

    asyncio.run(cv.send_to_bank(db, CID, P1, "general", "FYI: new kit next week.", OWNER))
    assert sent[1]["payload"]["message_kind"] == "NOTE"


def test_mark_handled_closes_the_wait_until_the_partner_writes_again(db):
    from app.models.phase_c import NegotiationMessage, NegotiationRole
    from app.services import cert_console_conv as cv
    db.add(NegotiationMessage(id="hi", thread_id=f"t-{P1}", role=NegotiationRole.PARTNER, content="Thanks!",
                              created_at=T0 + timedelta(minutes=5)))
    db.commit()
    assert cv.waiting(_pair(db).messages())
    assert cv.mark_handled(db, CID, P1, OWNER) == 1
    msgs = _pair(db).messages()
    assert not cv.waiting(msgs) and msgs[-1]["handled"]
    assert cv.mark_handled(db, CID, P1, OWNER) == 0, "nothing left to mark"


def test_the_inbox_lists_a_conversation_per_assignment(db):
    from app.services import cert_console_conv as cv
    _ask(db, "c1", "First?", 5)
    out = cv.list_conversations(db, [CID], {"waiting": True})
    assert [r["id"] for r in out["items"]] == [CONV]
    assert out["items"][0]["openBy"]["question"] == 1
    assert out["all"] == 1, "a partner with nothing said or sent yet has no conversation"
    assert cv.list_conversations(db, [], {})["all"] == 0, "only the caller's visible changes"


def test_only_the_changes_creator_or_an_admin_opens_its_conversations(db):
    from app.api.cert_console import _pair as route_pair
    assert route_pair(db, OWNER, CONV).h.partner_name == "Olive Partner"
    with pytest.raises(HTTPException) as e:
        route_pair(db, SimpleNamespace(id="someone-else", role="product_owner"), CONV)
    assert e.value.status_code == 403
    with pytest.raises(HTTPException) as e:
        route_pair(db, OWNER, f"{CID}:no-such-partner")
    assert e.value.status_code == 404


def test_suggestions_are_offered_for_partner_messages_only(db, monkeypatch):
    from app.agents import reply_suggester
    from app.api.cert_console import conversation_suggestions
    asked = []

    async def fake_suggest(db, **kw):
        asked.append(kw)
        return {"notFound": True, "searched": "x", "suggestions": []}
    monkeypatch.setattr(reply_suggester, "suggest", fake_suggest)
    _ask(db, "c1", "First?", 5)
    asyncio.run(conversation_suggestions(CONV, db, OWNER, msgId="q:general:c1"))
    assert asked[0]["message"] == "First?" and asked[0]["message_log_id"] == "nm-c1"
    assert (asked[0]["cr_id"], asked[0]["partner_id"]) == (CID, P1)
    with pytest.raises(HTTPException) as e:
        asyncio.run(conversation_suggestions(CONV, db, OWNER, msgId=_pair(db).messages()[0]["id"]))
    assert e.value.status_code == 404, "a system line is not a partner message"

    async def down(db, **kw):
        raise reply_suggester.SuggestionsUnavailable("model down")
    monkeypatch.setattr(reply_suggester, "suggest", down)
    with pytest.raises(HTTPException) as e:
        asyncio.run(conversation_suggestions(CONV, db, OWNER, msgId="q:general:c1"))
    assert (e.value.status_code, e.value.detail) == (503, "model down")
