# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT
"""Deciding a partner's ask from its conversation: a reply that carries Accept, Counter-offer or Reject.

A chat line the partner sent before the freeze has a counter-proposal copy
(``cert_console_rollout.is_chat_shadow``); deciding the line decides that copy. A structured
counter-proposal is decided from its card the same way. Each verdict sends exactly one message,
through the existing per-partner paths in ``app.api.phase_c``, carrying the partner's ``query_id``
when the ask came from chat. The partner's repeats of the same ask in the same round are settled
together with it, without sending again.
"""
from __future__ import annotations

import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.phase_c import (
    A2ADirection, A2AMessage, CounterProposal, CounterProposalStatus, PartnerAgent,
)
from app.services import cert_console_rollout as ro
from app.services.cert_console_conv import Pair, Refused

VERDICTS = ("accept", "counter", "reject")
_SETTLED = {"accept": CounterProposalStatus.ACCEPTED, "reject": CounterProposalStatus.REJECTED,
            "counter": CounterProposalStatus.COUNTERED_BACK}


def norm(text: str | None) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (text or "").lower()).strip()


def _query_id(cp: CounterProposal) -> str | None:
    p = cp.payload if isinstance(cp.payload, dict) else {}
    return p.get("query_id") or p.get("correlation_id")


def target_cp(p: Pair, reply_to: str | None) -> CounterProposal:
    """The open counter-proposal a decision on message `reply_to` settles."""
    target = next((m for m in p.messages() if m["id"] == reply_to), None) if reply_to else None
    if target is None or target["from"] != "bank" or target.get("agent"):
        raise Refused("Pick the partner message you are deciding")
    question, card = target.get("question"), target.get("card") or {}
    if question:
        if question.get("repeatOf"):
            raise Refused("This repeats an earlier message — decide that one and both are settled")
        corr = reply_to.split(":", 2)[2]
        # After the partner declines a counter-offer, its ask (countered back) is settled again.
        want = CounterProposalStatus.COUNTERED_BACK if question.get("declined") else CounterProposalStatus.OPEN
        cp = next((c for c in p.neg.all_cps if c.partner_id == p.h.partner_id and ro.is_chat_shadow(c)
                   and c.status == want and _query_id(c) == corr), None)
        if cp is None:
            raise Refused("This message has no open request to decide — reply to it instead")
        return cp
    if card.get("type") == "request" and card.get("open") and card.get("cpId"):
        cp = p.cps.get(card["cpId"])
        if cp is not None and cp.status == CounterProposalStatus.OPEN:
            return cp
    raise Refused("This message has no open request to decide")


def repeats(p: Pair, cp: CounterProposal) -> list[CounterProposal]:
    """The partner's other open copies of the same ask in the same round."""
    key = norm(cp.justification)
    return [c for c in p.neg.all_cps if c.id != cp.id and c.partner_id == cp.partner_id
            and c.status == CounterProposalStatus.OPEN and c.originator == cp.originator
            and c.negotiation_round == cp.negotiation_round and key and norm(c.justification) == key]


def _complete_queries(db: Session, cr_id: str, partner_id: str, query_ids: set) -> None:
    for q in db.scalars(select(A2AMessage).where(
            A2AMessage.change_request_id == cr_id, A2AMessage.partner_id == partner_id,
            A2AMessage.direction == A2ADirection.INBOUND, A2AMessage.task_type.in_(["query", "cert_query"]),
            A2AMessage.status.in_(["submitted", "working"]))):
        if {ro._inner(q.payload).get("correlation_id"), q.id} & query_ids:
            q.status = "completed"


async def _tell_repeats(db: Session, p: Pair, cp: CounterProposal, extra: list[CounterProposal],
                        verdict: str, text: str) -> None:
    """Each repeated question gets its own answer, tied to its own query_id, so none stays pending on
    the partner. Accept/Reject repeat the decision; a counter-offer goes out once, and the repeats are
    answered with a pointer to it."""
    from app.api import phase_c as pc
    from app.services.partner_dispatch import notify_partner
    partner = db.get(PartnerAgent, p.h.partner_id)
    if partner is None:
        return
    for c in extra:
        if verdict in ("accept", "reject"):
            await pc._send_counter_decision(partner, p.h.cr_id, c, verdict.upper(), text, db)
            continue
        qid = _query_id(c)
        await notify_partner(partner.id, "clarification_response", {
            "change_id": p.h.cr_id, "channel": "general", "query_id": qid, "correlation_id": qid,
            "response": f"Answered together with your earlier message: {text}",
            "references": [{"type": "query", "id": qid, "relation": "answers"},
                           {"type": "counter_proposal", "id": cp.counter_proposal_id, "relation": "see"}],
            "generation_mode": "human_authored", "responded_at": pc.utcnow().isoformat(),
        }, change_id=p.h.cr_id, label=partner.name, correlation_id=qid, context="console repeat answer")


async def decide(db: Session, p: Pair, reply_to: str | None, verdict: str, text: str, user) -> dict:
    """Settle one partner ask (and its same-round repeats) with `verdict`; `text` is the reply the partner reads."""
    from app.api import phase_c as pc
    from app.services.negotiation_service import record_linked_message

    if verdict not in VERDICTS:
        raise Refused("Unknown decision")
    if p.neg.stage() == "frozen":
        raise Refused("The negotiation is frozen: nothing can change the kit now. Reply to answer instead")
    cp = target_cp(p, reply_to)
    if cp.status == CounterProposalStatus.COUNTERED_BACK:
        cp.status = CounterProposalStatus.OPEN  # reopened: the partner declined the counter-offer
        db.flush()
    extra = repeats(p, cp)
    cr_id, pid = p.h.cr_id, p.h.partner_id
    qids = {q for q in [_query_id(cp)] + [_query_id(c) for c in extra] if q}
    if verdict == "reject":
        await pc.reject_counter_proposal(cr_id, pid, cp.id, pc.CounterRejectRequest(rationale=text), db, user)
    elif verdict == "counter":
        await pc.counter_back_proposal(cr_id, pid, cp.id, pc.CounterBackRequest(justification=text), db, user)
    else:
        cp.status, cp.resolved_at, cp.resolved_by, cp.resolution_text = (
            CounterProposalStatus.ACCEPTED, pc.utcnow(), user.id, text)
        record_linked_message(db, change_request_id=cr_id, partner_id=pid, role="po_approved", content=text,
                              event_kind="resolution", counter_proposal_id=cp.id, approved_by=user.id,
                              correlation_id=_query_id(cp))
        db.commit()
        partner = db.get(PartnerAgent, pid)
        if partner:
            await pc._send_counter_decision(partner, cr_id, cp, "ACCEPT", text, db)
    now = pc.utcnow()
    for c in extra:
        c.status, c.resolved_at, c.resolved_by, c.resolution_text = _SETTLED[verdict], now, user.id, text
    _complete_queries(db, cr_id, pid, qids)
    db.commit()
    await _tell_repeats(db, p, cp, extra, verdict, text)
    return {"ok": True, "decision": verdict, "settled": 1 + len(extra)}
