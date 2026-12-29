# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Conversations for the certification console: one partner on one change, id
``<change_id>:<partner_id>``.

The timeline is assembled on every read, never stored twice:

  * the conversation log (``negotiation_messages``) of the pair's threads:
    general → negotiation, blocker → blocker, cert → certification. A partner
    row with a correlation id is a question; one linked to a counter-proposal
    or a blocker renders as a card keyed like the Negotiation tab
    (``cert_console_rollout.Negotiation.open_items``), so deciding in one
    clears the other. Order and reply links come from the log's ``seq`` and
    ``reply_to_id``;
  * kit sends (outbound ``change_communication``) as system lines;
  * every other A2A message of the pair as an agent row.

Shapes mirror ``frontend/.../Console/common/mock/conversationApi.js``. Unread
is computed in the browser from ``lastBankAt``. Unsent AI drafts are rows
(``draft: True``) that never count as the authority having answered. "Mark as
handled" is a marker row (``event_kind='handled'``).
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.change_request import ChangeRequest
from app.models.phase_c import (
    ORIGINATOR_AUTHORITY, A2ADirection, A2AMessage, A2ATaskType, Blocker, BlockerStatus, ChangePartnerAssignment, CounterProposal,
    CounterProposalStatus, NegotiationMessage, NegotiationRole, NegotiationThread, PartnerAgent,
)
from app.models.user import User
from app.services import cert_console_rollout as ro
from app.services.negotiation_service import get_or_create_thread

CHANNEL = {"general": "negotiation", "blocker": "blocker", "cert": "certification"}
THREAD_KIND = {v: k for k, v in CHANNEL.items()}
# Task types already shown as chat lines (from the log) or as kit lines.
CHAT_TASKS = {"query", "cert_query", "clarification_response", "counter_proposal", "counter_decision",
              "blocker", "blocker_report", "blocker_status_update", "blocker_resolution", "change_communication"}
TXN_TASKS = {"txn_request", "txn_response", "txn_ack"}
CERT_CHANNEL_FROM = {"ready_for_certification", "certifying", "certified", "ready_for_production", "in_production"}
DECIDED = ("accepted", "rejected", "countered_back")
# Log event kinds shown as the A2A message they went out as.
EVENT_TASK = {"resolution": "counter_decision", "proposal": "counter_proposal"}
# The partner's answer to the authority's own counter-offer.
OFFER_STATUS = {"open": "Your counter-offer · waiting for the partner", "accepted": "Your counter-offer · accepted by the partner",
                "rejected": "Your counter-offer · declined by the partner"}
CP_STATUS = {"accepted": "Accepted", "answered": "Answered", "rejected": "Not accepted", "countered_back": "Counter-offer sent · waiting for the partner"}
# A2AMessage.status of an outbound task → chat delivery state ('sent' = handed over, not yet acknowledged).
DELIVERY = {"delivered": "delivered", "completed": "delivered", "delivery_failed": "failed", "failed": "failed",
            "pending": "queued"}
HANDLED = "handled"
# Resolver actions that read a message as asking for a change rather than for an answer.
CHANGE_REQUEST_ACTIONS = ("refine_kit", "placeholder", "wait_for_round_close")
AUTHORITY = "Authority"


def split_id(conv_id: str) -> tuple[str, str]:
    cr, _, pid = (conv_id or "").partition(":")
    return cr, pid


def _short_payload(inner: dict) -> dict:
    """Agent payloads for display: drop embedded files (a signed document travels base64)."""
    return {k: v for k, v in inner.items() if not (isinstance(v, str) and len(v) > 2000)}


@dataclass
class Head:
    cr_id: str
    cr_title: str
    partner_id: str
    partner_name: str
    org_id: str
    partner_types: list
    status: str


def heads(db: Session, change_ids: list[str] | None = None, partner_id: str | None = None) -> list[Head]:
    """One per partner assignment: the conversations that exist."""
    q = (select(ChangePartnerAssignment, ChangeRequest, PartnerAgent)
         .join(ChangeRequest, ChangeRequest.id == ChangePartnerAssignment.change_request_id)
         .join(PartnerAgent, PartnerAgent.id == ChangePartnerAssignment.partner_id))
    if change_ids is not None:
        q = q.where(ChangePartnerAssignment.change_request_id.in_(change_ids))
    if partner_id:
        q = q.where(ChangePartnerAssignment.partner_id == partner_id)
    return [Head(cr.id, cr.title or "Change", p.id, p.name, p.cert_agent_partner_id or "",
                 p.partner_type or [], ro._sval(a.status))
            for a, cr, p in db.execute(q)]


class Pair:
    """Everything one conversation needs, loaded once. `negotiation` is shared across a change's partners."""

    def __init__(self, db: Session, h: Head, negotiation: ro.Negotiation, users: dict[str, str]):
        self.db, self.h, self.neg, self.users = db, h, negotiation, users
        threads = db.scalars(select(NegotiationThread).where(
            NegotiationThread.change_request_id == h.cr_id, NegotiationThread.partner_id == h.partner_id)).all()
        self.kind_of = {t.id: t.kind for t in threads}
        self.nms = db.scalars(select(NegotiationMessage).where(NegotiationMessage.thread_id.in_(list(self.kind_of)))
                              .order_by(NegotiationMessage.created_at, NegotiationMessage.seq)).all() if threads else []
        self.a2a = db.scalars(select(A2AMessage).where(
            A2AMessage.change_request_id == h.cr_id, A2AMessage.partner_id == h.partner_id)
            .order_by(A2AMessage.created_at)).all()
        self.cps = {c.id: c for c in negotiation.cps if c.partner_id == h.partner_id}
        self.blockers = {b.id: b for b in db.scalars(select(Blocker).where(
            Blocker.change_request_id == h.cr_id, Blocker.partner_id == h.partner_id))}
        mine = [x for x in negotiation.open_items() if any(b["id"] == h.partner_id for b in x["banks"])]
        self.open_q = {x["key"] for x in mine if x["kind"] == "question"}
        self.open_cp_keys = {x["key"] for x in mine if x["kind"] != "question"}

    def _cp_key(self, cp: CounterProposal) -> str:
        cluster = self.neg.cluster_of.get(cp.id)
        key = f"cluster:{cluster}" if cluster else f"cp:{self.h.partner_id}:{cp.id}"
        return key

    def messages(self) -> list[dict]:
        h, out = self.h, []
        self.log_of: dict[str, str] = {}   # shown id → negotiation_messages.id, for partner rows
        shown: dict[str, str] = {}         # log row id → the id it is shown under
        q_ids: dict[str, str] = {}         # correlation_id → shown id of the partner's question
        cp_msg: dict[str, str] = {}        # counter_proposal_id → shown id of the partner's request
        shadows = {c.id: c for c in self.neg.all_cps if c.partner_id == h.partner_id and ro.is_chat_shadow(c)}
        shadow_of_q = {(c.payload or {}).get("query_id"): c for c in shadows.values()}
        hints = self.hints()
        frozen = self.neg.stage() == "frozen"
        # The authority's counter-offer → the partner question it answers (via the chat copy it countered).
        shadow_q_by_cpid = {c.counter_proposal_id: (c.payload or {}).get("query_id") for c in shadows.values()}
        offer_q = {c.id: shadow_q_by_cpid.get((c.payload or {}).get("in_response_to"))
                   for c in self.cps.values() if c.originator == ORIGINATOR_AUTHORITY and isinstance(c.payload, dict)}
        # Questions whose counter-offer the partner declined: the ask is the authority's to settle again.
        # Only the latest offer counts: once countered again, an earlier refusal is history.
        latest_offer: dict[str, CounterProposal] = {}
        for c in sorted((c for c in self.cps.values() if offer_q.get(c.id)), key=lambda c: c.created_at):
            latest_offer[offer_q[c.id]] = c
        declined_q = {q for q, c in latest_offer.items() if ro._sval(c.status) == "rejected"}
        from app.services.cert_console_decide import norm
        first_ask: dict[tuple, str] = {}   # (normalised text, round) → shown id of the partner's first open copy
        first_any: dict[tuple, tuple] = {}  # (normalised text, round) → (shown id, decided?) of the first copy
        first_text: dict[str, str] = {}    # normalised text → shown id of the first copy, any round
        # Authority rows carry no link to the A2A task they went out as; pair them by text, in order.
        sent: dict[str, list[A2AMessage]] = {}
        for a in self.a2a:
            if ro._sval(a.direction) == "outbound" and a.task_type in CHAT_TASKS:
                inner = ro._inner(a.payload)
                t = inner.get("response") or inner.get("notes") or inner.get("message")
                if isinstance(t, str) and t:
                    sent.setdefault(t, []).append(a)
        drafts: list[NegotiationMessage] = []
        authority_at: dict[str, datetime] = {}  # thread → when the authority last wrote (or marked it handled)
        for m in self.nms:
            channel = self.kind_of.get(m.thread_id, "general")
            kind = CHANNEL.get(channel, "negotiation")
            role = ro._sval(m.role)
            base = {"kind": kind, "text": m.content, "at": ro._iso(m.created_at), "state": None}
            if role == NegotiationRole.AI_DRAFT.value:
                drafts.append(m)
                continue
            if role != NegotiationRole.PARTNER.value:
                authority_at[m.thread_id] = m.created_at
            if m.event_kind == HANDLED:
                out.append({"id": f"handled:{m.id}", "from": "system", "handled": True, "kind": kind, "task": HANDLED,
                            "text": f"Marked as handled by {self.users.get(m.approved_by or '', AUTHORITY)}"
                                    " — nothing was sent to the partner",
                            "at": ro._iso(m.created_at)})
                continue
            if role == NegotiationRole.PARTNER.value:
                msg = {"id": f"nm:{m.id}", "from": "bank", "by": h.partner_name, "task": "query", **base}
                cp = self.cps.get(m.counter_proposal_id) if m.counter_proposal_id else None
                b = self.blockers.get(m.blocker_id) if m.blocker_id else None
                if cp is not None:
                    st = ro._sval(cp.status)
                    key = self._cp_key(cp)
                    offer = cp.originator == ORIGINATOR_AUTHORITY
                    is_open = st == "open" and key in self.open_cp_keys and not offer
                    status = (OFFER_STATUS.get(st, st.capitalize()) if offer else
                              "Waiting for your decision" if is_open else
                              "Not decided · negotiation frozen" if st == "open" and frozen else
                              CP_STATUS.get(st, st.capitalize()))
                    msg.update(task="counter_proposal", card={
                        "type": "offer" if offer else "request", "key": key, "cpId": cp.id,
                        "status": status, "open": is_open})
                    cp_msg.setdefault(cp.id, msg["id"])
                elif b is not None and m.event_kind in (None, "blocker"):
                    is_open = b.status == BlockerStatus.OPEN
                    msg.update(task="blocker", card={
                        "type": "blocker", "key": f"blocker:{h.partner_id}:{b.id}",
                        "status": "Open" if is_open else "Resolved", "open": is_open})
                elif m.correlation_id and m.correlation_id not in q_ids:
                    key = f"question:{h.partner_id}:{channel}:{m.correlation_id}"
                    shadow = shadow_of_q.get(m.correlation_id)
                    st = ro._sval(shadow.status) if shadow is not None else None
                    shown_id = f"q:{channel}:{m.correlation_id}"
                    text_key = norm(shadow.justification) if shadow is not None else ""
                    same = (text_key, shadow.negotiation_round) if text_key else None
                    ask = same if st == "open" else None
                    repeat_of = first_ask.get(ask) if ask else None
                    if ask and not repeat_of:
                        first_ask[ask] = shown_id
                    decided = st in DECIDED and shadow.id in self.neg.decided_chat_copies()
                    # A copy settled together with a decided earlier one says so, instead of showing no status.
                    first = first_any.get(same) if same and st != "open" else None
                    settled_with = first[0] if first and first[1] and st in DECIDED else None
                    if same:
                        first_any.setdefault(same, (shown_id, decided))
                    asked_before = first_text.get(text_key) if text_key and first_text.get(text_key) not in (
                        None, repeat_of, first and first[0]) else None
                    if text_key:
                        first_text.setdefault(text_key, shown_id)
                    declined = st == "countered_back" and m.correlation_id in declined_q
                    status = ("Counter-offer declined by the partner · decide again" if declined
                              else CP_STATUS.get(st) if decided or settled_with else None)
                    msg.update(id=shown_id, task="cert_query" if channel == "cert" else "query",
                               question={"key": key, "open": key in self.open_q, "unknown": False,
                                         "decidable": (st == "open" and not repeat_of or declined) and not frozen,
                                         "declined": declined and not frozen,
                                         "repeatOf": repeat_of or settled_with, "askedBefore": asked_before,
                                         "decided": status,
                                         "asked": 1 + len(self.repeats_of(shadow)) if st == "open" and not repeat_of else 1},
                               hints=hints.get(m.correlation_id) or [])
                    q_ids[m.correlation_id] = msg["id"]
                shown[m.id] = msg["id"]
                self.log_of[msg["id"]] = m.id
                out.append(msg)
            else:
                # A counter-offer is written twice (closing the ask, opening the offer) with the same
                # text; the offer row carries it.
                if m.event_kind == "resolution" and m.counter_proposal_id in shadows                         and ro._sval(shadows[m.counter_proposal_id].status) == "countered_back":
                    continue
                reply = shown.get(m.reply_to_id) if m.reply_to_id else None
                reply = reply or (q_ids.get(m.correlation_id) if m.correlation_id else None) \
                    or (cp_msg.get(m.counter_proposal_id) if m.counter_proposal_id else None) \
                    or (q_ids.get((shadows[m.counter_proposal_id].payload or {}).get("query_id"))
                        if m.counter_proposal_id in shadows else None)                     or q_ids.get(offer_q.get(m.counter_proposal_id))
                row = {"id": f"nm:{m.id}", "from": "authority",
                       "by": self.users.get(m.author_user_id or m.approved_by or "", AUTHORITY),
                       "task": EVENT_TASK.get(m.event_kind, m.event_kind) or "clarification_response",
                       "replyTo": reply, "mine": True, **base}
                a = sent[m.content].pop(0) if sent.get(m.content) else None
                if a is not None:
                    # Unknown (no matching task) stays None: the UI must not imply delivered.
                    row["state"] = DELIVERY.get(a.status, "sent")
                    row["deliveryError"] = a.error_code
                shown[m.id] = row["id"]
                out.append(row)

        # The unsent draft for a partner message. Shown while still useful: its question is open, or
        # (no question to pair with) nobody at the authority has written in that thread since.
        by_id = {x["id"]: x for x in out}
        for m in drafts:
            qid = (shown.get(m.reply_to_id) if m.reply_to_id else None) \
                or (q_ids.get(m.correlation_id) if m.correlation_id else None)
            question = (by_id.get(qid) or {}).get("question") if qid else None
            if question is not None and not question["open"]:
                continue
            if not qid and m.thread_id in authority_at and authority_at[m.thread_id] >= m.created_at:
                continue
            out.append({"id": f"draft:{m.id}", "from": "authority", "draft": True, "by": "Atom", "task": "ai_draft",
                        "kind": CHANNEL.get(self.kind_of.get(m.thread_id, "general"), "negotiation"),
                        "text": m.content, "at": ro._iso(m.created_at), "state": None, "replyTo": qid})

        shipped: set = set()
        for a in self.a2a:
            inner = ro._inner(a.payload)
            if a.task_type == "change_communication" and ro._sval(a.direction) == "outbound":
                v = ro._kit_version(a.payload)
                text = (f"Kit v{v} sent again" if v in shipped else f"Kit v{v} sent · feedback window opened") if v else "Kit sent"
                shipped.add(v)
                out.append({"id": f"kit:{a.id}", "from": "system", "kind": "negotiation", "task": "kit_shipped",
                            "text": text, "at": ro._iso(a.created_at)})
                continue
            if a.task_type in CHAT_TASKS or a.task_type in TXN_TASKS:
                continue
            inbound = ro._sval(a.direction) == "inbound"
            text = inner.get("summary") or inner.get("message") or inner.get("notes") or ""
            out.append({"id": f"a2a:{a.id}", "from": "bank" if inbound else "authority", "agent": True,
                        "by": f"{h.partner_name} agent" if inbound else "Atom", "kind": "a2a", "task": a.task_type,
                        "text": text if isinstance(text, str) else "", "at": ro._iso(a.created_at),
                        "latencyMs": a.latency_ms, "status": a.status, "payload": _short_payload(inner)})
        out.sort(key=lambda m: m["at"] or "")
        return out

    def repeats_of(self, cp: CounterProposal | None) -> list[CounterProposal]:
        if cp is None:
            return []
        from app.services.cert_console_decide import repeats
        return repeats(self, cp)

    def hints(self) -> dict[str, list[dict]]:
        """Advisory notes per partner question (correlation id): what the resolver made of it, a BRD
        conflict it found, and other partners asking about the same thing. Nothing here decides."""
        from app.models.resolver_recommendation import ResolverRecommendation
        corr_of = {a.id: ro.query_correlation(a) for a in self.a2a
                   if ro._sval(a.direction) == "inbound" and a.task_type in ("query", "cert_query")}
        out: dict[str, list[dict]] = {}
        recs = self.db.scalars(select(ResolverRecommendation).where(
            ResolverRecommendation.a2a_message_id.in_(list(corr_of)))
            .order_by(ResolverRecommendation.created_at)).all() if corr_of else []
        latest = {r.a2a_message_id: r for r in recs}
        for aid, r in latest.items():
            try:
                body = json.loads(r.content)
            except ValueError:
                continue
            notes = out.setdefault(corr_of[aid], [])
            if body.get("recommended_action") in CHANGE_REQUEST_ACTIONS:
                notes.append({"type": "change_request", "text": "Looks like a change request"})
            conflict = body.get("brd_conflict")
            if isinstance(conflict, dict):
                notes.append({"type": "brd_conflict",
                              "text": f"Conflicts with mandatory requirement {conflict.get('requirement') or ''}".strip(),
                              "why": conflict.get("reason") or ""})
        for c in self.neg.all_cps:
            if c.partner_id != self.h.partner_id or not ro.is_chat_shadow(c) or c.id not in self.neg.cluster_of:
                continue
            cluster = self.neg.cluster_of[c.id]
            others = sorted({x.partner_id for x in self.neg.all_cps if self.neg.cluster_of.get(x.id) == cluster}
                            - {self.h.partner_id})
            if others:
                out.setdefault((c.payload or {}).get("query_id"), []).append({
                    "type": "others", "text": f"{len(others)} other partner{'s' if len(others) > 1 else ''} asked about this",
                    "convs": [{"id": f"{self.h.cr_id}:{o}", "bank": self.neg.names.get(o, o)} for o in others]})
        return out

    def cflow_id(self) -> str | None:
        """The latest attempt's certification flow, for the links to Explorer and A2A traffic."""
        from app.models.phase_c import CertRun
        return self.db.scalar(select(CertRun.cflow_id).where(
            CertRun.change_request_id == self.h.cr_id, CertRun.partner_id == self.h.partner_id,
            CertRun.cflow_id.is_not(None)).order_by(CertRun.run_number.desc()).limit(1))

    def channels(self) -> list[str]:
        kinds = set(self.kind_of.values())
        ch = []
        if "general" in kinds or any(a.task_type == "change_communication" for a in self.a2a):
            ch.append("negotiation")
        if "blocker" in kinds or self.blockers:
            ch.append("blocker")
        if "cert" in kinds or self.h.status in CERT_CHANNEL_FROM:
            ch.append("certification")
        return ch or ["negotiation"]

    def conversation(self) -> dict:
        h = self.h
        return {"id": f"{h.cr_id}:{h.partner_id}", "crId": h.cr_id, "bankId": h.partner_id, "bank": h.partner_name,
                "orgId": h.org_id, "crTitle": h.cr_title, "status": h.status, "cflowId": self.cflow_id(),
                "channels": self.channels(), "messages": self.messages()}


def users(db: Session) -> dict[str, str]:
    return {u.id: (u.full_name or u.username) for u in db.scalars(select(User))}


def pair(db: Session, cr_id: str, partner_id: str) -> Pair | None:
    found = heads(db, [cr_id], partner_id)
    cr = db.get(ChangeRequest, cr_id)
    if not found or cr is None:
        return None
    return Pair(db, found[0], ro.Negotiation(db, cr), users(db))


def said(msgs: list[dict]) -> list[dict]:
    """What people said, in order: no agent traffic, system lines or unsent AI drafts."""
    return [m for m in msgs if m["from"] != "system" and not m.get("agent") and not m.get("draft")]


def has_open(msgs: list[dict]) -> bool:
    return any((m.get("question") or {}).get("open") or (m.get("question") or {}).get("declined")
               or (m.get("card") or {}).get("open") for m in msgs)


def waiting(msgs: list[dict]) -> bool:
    if has_open(msgs):
        return True
    # "Mark as handled" ends the wait the partner's last line started, until the partner writes again.
    people = [m for m in msgs if m.get("handled") or (m["from"] != "system" and not m.get("agent") and not m.get("draft"))]
    return bool(people) and people[-1]["from"] == "bank"


def _open_by(msgs: list[dict]) -> dict:
    """Open items by what settles them: requests/blockers are decided in Negotiation, questions answered by Reply."""
    out = {"request": 0, "blocker": 0, "question": 0}
    for m in msgs:
        if (m.get("question") or {}).get("open"):
            out["question"] += 1
        elif (m.get("card") or {}).get("open"):
            out[m["card"]["type"]] += 1
    return out


def _desc(s: str | None):
    return tuple(-ord(c) for c in (s or ""))


def _left(r: dict) -> str:
    return r["deadline"] or "~"   # no open round sorts after any deadline


SORTS = {
    # Waiting on the authority first; among those, the partner whose round closes soonest.
    "waiting": lambda r: (not r["waiting"], _left(r) if r["waiting"] else "", _desc(r["at"])),
    "deadline": lambda r: (_left(r), _desc(r["at"])),
    "newest": lambda r: _desc(r["at"]),
    "oldest": lambda r: r["at"] or "",
    "bank": lambda r: (r["bank"].lower(), r["crTitle"].lower()),
}


def _partner_type(types: list) -> str:
    from app.services.cert_console_partners import partner_type_of
    return partner_type_of(types)


def list_conversations(db: Session, change_ids: list[str], f: dict) -> dict:
    """The inbox over the given changes (the caller's visible ones)."""
    names = users(db)
    negotiations = {cr.id: ro.Negotiation(db, cr)
                    for cr in db.scalars(select(ChangeRequest).where(ChangeRequest.id.in_(change_ids)))}
    q = (f.get("q") or "").lower().strip()
    rows = []
    for h in heads(db, list(negotiations)):
        msgs = Pair(db, h, negotiations[h.cr_id], names).messages()
        people = said(msgs)
        last = (people or [m for m in msgs if m["from"] != "system" and not m.get("draft")] or msgs or [None])[-1]
        if last is None:
            continue
        kind = f.get("kind")
        match = ((not f.get("cr") or h.cr_id == f["cr"])
                 and (not f.get("ptype") or _partner_type(h.partner_types) == f["ptype"])
                 and (not q or q in h.partner_name.lower() or q in h.org_id.lower() or q in h.cr_title.lower())
                 and (any(m.get("agent") for m in msgs) if kind == "a2a" else not kind or any(m["kind"] == kind for m in msgs)))
        bank_msgs = [m for m in msgs if m["from"] == "bank" and not m.get("agent")]
        neg = negotiations[h.cr_id]
        offers = [c for c in neg.all_cps if c.partner_id == h.partner_id and c.originator == ORIGINATOR_AUTHORITY
                  and c.status == CounterProposalStatus.OPEN]
        rounds = [r.deadline_at for r in neg.rounds if r.partner_id == h.partner_id and r.status == "open"]
        rows.append({
            "id": f"{h.cr_id}:{h.partner_id}", "crId": h.cr_id, "bankId": h.partner_id, "bank": h.partner_name,
            "orgId": h.org_id, "crTitle": h.cr_title,
            "last": {"text": last.get("task") if last.get("agent") else last["text"], "from": last["from"],
                     "kind": last["kind"], "agent": bool(last.get("agent")), "by": last.get("by")},
            "at": last["at"], "waiting": waiting(msgs),
            "open": sum(_open_by(msgs).values()), "openBy": _open_by(msgs),
            "lastBankAt": bank_msgs[-1]["at"] if bank_msgs else None, "unread": False, "match": match,
            "awaitingPartner": len(offers), "deadline": ro._iso(min(rounds)) if rounds else None,
        })
    shown = [r for r in rows if r["match"] and (not f.get("waiting") or r["waiting"])
             and (not f.get("awaitingPartner") or r["awaitingPartner"])]
    shown.sort(key=SORTS.get(f.get("sort") or "waiting", SORTS["waiting"]))
    page, size = max(1, int(f.get("page") or 1)), int(f.get("pageSize") or 25)
    return {"items": shown[(page - 1) * size: page * size], "total": len(shown), "all": len(rows),
            "waiting": sum(r["waiting"] for r in rows), "awaitingPartner": sum(bool(r["awaitingPartner"]) for r in rows),
            "page": page, "pageSize": size}


# ── Sending: the single write path for authority → partner chat ───────────

class Refused(Exception):
    pass


def reply_plan(p: Pair, channel: str, reply_to: str | None) -> dict:
    """What a chat message becomes: {kind, correlation_id?, blocker_id?, note?}.

    A reply to a partner question answers that one message (`send_to_bank` with its correlation id).
    Anything else on the negotiation / certification channels is a note: delivered, settles nothing.
    Blocker messages go through the negotiation respond endpoint."""
    msgs = {m["id"]: m for m in p.messages()}
    target = msgs.get(reply_to) if reply_to else None
    if reply_to and target is None:
        raise Refused("The message you replied to is no longer in this conversation")
    if target and target.get("question"):
        _, ch, corr = reply_to.split(":", 2)
        return {"kind": ch, "correlation_id": corr}
    card = (target or {}).get("card") or {}
    if card.get("type") == "request" and p.neg.stage() == "frozen":
        # Nothing can change the kit after the freeze, but the partner can still be told something.
        return {"kind": THREAD_KIND.get(channel, "general"), "note": True}
    if card.get("type") == "request":
        raise Refused("Choose Accept, Counter-offer or Reject to settle this request")
    if card.get("type") == "blocker":
        return {"kind": "blocker", "blocker_id": card["key"].split(":", 2)[2]}
    if (target or {}).get("kind") == "blocker" or channel == "blocker":
        return {"kind": "blocker"}
    return {"kind": THREAD_KIND.get(channel, "general"), "note": True}


async def send_to_bank(db: Session, cr_id: str, partner_id: str, kind: str, text: str, user,
                       correlation_id: str | None = None) -> None:
    """Authority → partner chat on the negotiation / certification channel, as a clarification_response.

    With `correlation_id` it answers that ONE partner message: its query row is completed and the
    counter-proposal minted for it (`cert_console_rollout.is_chat_shadow`) is settled. Without, it is a
    note (message_kind=NOTE) that answers nothing. Unlike phase_c.approve_and_respond it never sweeps
    the channel's other pending queries or open counter-proposals."""
    from app.services.partner_dispatch import notify_partner

    thread = get_or_create_thread(db, cr_id, partner_id, kind)
    db.add(NegotiationMessage(thread_id=thread.id, role=NegotiationRole.PO_APPROVED, content=text,
                              approved_by=user.id, correlation_id=correlation_id))
    now = datetime.now(timezone.utc)
    if correlation_id:
        for q in db.scalars(select(A2AMessage).where(
                A2AMessage.change_request_id == cr_id, A2AMessage.partner_id == partner_id,
                A2AMessage.direction == A2ADirection.INBOUND, A2AMessage.task_type.in_(["query", "cert_query"]),
                A2AMessage.status.in_(["submitted", "working"]))):
            if correlation_id in (ro._inner(q.payload).get("correlation_id"), q.id):
                q.status = "completed"
        for cp in db.scalars(select(CounterProposal).where(
                CounterProposal.change_request_id == cr_id, CounterProposal.partner_id == partner_id,
                CounterProposal.status == CounterProposalStatus.OPEN)):
            payload = cp.payload if isinstance(cp.payload, dict) else {}
            if ro.is_chat_shadow(cp) and correlation_id in (payload.get("query_id"), payload.get("correlation_id")):
                cp.status, cp.resolved_at, cp.resolved_by, cp.resolution_text = (
                    CounterProposalStatus.ANSWERED, now, user.id, text)
    partner = db.get(PartnerAgent, partner_id)
    if partner:
        payload = {"change_id": cr_id, "channel": kind, "response": text, "responded_at": now.isoformat(),
                   "generation_mode": "human_authored",
                   "approver": {"role": getattr(user.role, "value", str(user.role)),
                                "name": user.full_name or user.username, "email": user.email,
                                "approved_at": now.isoformat()}}
        if correlation_id:
            payload.update(query_id=correlation_id, correlation_id=correlation_id,
                           references=[{"type": "query", "id": correlation_id, "relation": "answers"}])
        else:
            payload["message_kind"] = "NOTE"
        await notify_partner(partner.id, A2ATaskType.CLARIFICATION_RESPONSE.value, payload, change_id=cr_id,
                             label=partner.name, correlation_id=correlation_id, context="console message")
    db.commit()


def mark_handled(db: Session, cr_id: str, partner_id: str, user) -> int:
    """Close the wait on a conversation without writing to the partner.

    A marker row (PO_APPROVED, event_kind='handled', nothing sent) in every thread the partner
    spoke last in, so each "partner spoke last" rule reads it as answered until the partner writes again."""
    n = 0
    for t in db.scalars(select(NegotiationThread).where(
            NegotiationThread.change_request_id == cr_id, NegotiationThread.partner_id == partner_id)).all():
        last = db.scalars(select(NegotiationMessage).where(
            NegotiationMessage.thread_id == t.id, NegotiationMessage.role != NegotiationRole.AI_DRAFT)
            .order_by(NegotiationMessage.seq.desc(), NegotiationMessage.created_at.desc())).first()
        if last is not None and ro._sval(last.role) == NegotiationRole.PARTNER.value:
            db.add(NegotiationMessage(thread_id=t.id, role=NegotiationRole.PO_APPROVED,
                                      content="Marked as handled — nothing was sent to the partner.",
                                      approved_by=user.id, event_kind=HANDLED))
            n += 1
    db.commit()
    return n
