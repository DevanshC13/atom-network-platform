# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT
"""Certification console API (``/api/cert-console``): the negotiation part of a change's
partner rollout. Reads come from ``app.services.cert_console_rollout``; every write is routed
to the existing endpoint for its kind, so there is one write path per action.
"""
from __future__ import annotations

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import select

from app.core.change_access import WORKFLOW_ROLES, require_change_access
from app.core.deps import CurrentUser, DbDep
from app.models.change_request import ChangeRequest
from app.models.phase_c import ChangePartnerAssignment
from app.services import cert_console_rollout as ro

router = APIRouter(prefix="/cert-console", tags=["cert-console"],
                   dependencies=[Depends(require_change_access)])


def _negotiation(db, change_id: str) -> ro.Negotiation:
    cr = db.get(ChangeRequest, change_id)
    if not cr:
        raise HTTPException(404, "Change request not found")
    return ro.Negotiation(db, cr)


def _workflow_role(user) -> None:
    # The wrapped handlers carry this as a route dependency, which a direct call skips.
    if user.role not in WORKFLOW_ROLES:
        raise HTTPException(403, "Only a product manager, product owner or admin can decide requests")


def _visible(db, user) -> list[str] | None:
    """The changes a caller's rollout overview covers: every change for an admin, else their own."""
    from app.models.user import UserRole
    if user.role == UserRole.ADMIN:
        return None
    return list(db.scalars(select(ChangeRequest.id).where(ChangeRequest.created_by == user.id)))


def _rollout(db, change_id: str):
    from app.services import cert_console_partners as rp
    cr = db.get(ChangeRequest, change_id)
    if not cr:
        raise HTTPException(404, "Change request not found")
    return rp.Rollout(db, cr, rp.Partners(db))


# Declared before /rollouts/{change_id} so "needs" is not read as a change id.
@router.get("/rollouts")
def list_rollouts(db: DbDep, user: CurrentUser, q: str = "", stage: str = "", needs: str = "",
                  page: int = 1, pageSize: int = Query(20, le=100)):
    from app.services import cert_console_partners as rp
    return rp.list_rollouts(db, _visible(db, user), dict(q=q, stage=stage, needs=needs, page=page, pageSize=pageSize))


@router.get("/rollouts/needs")
def rollout_needs(db: DbDep, user: CurrentUser, cr: str = ""):
    from app.services import cert_console_partners as rp
    return rp.rollout_needs(db, _visible(db, user), cr)


@router.get("/rollouts/{change_id}")
def get_rollout(change_id: str, db: DbDep, _: CurrentUser):
    return _rollout(db, change_id).summary()


@router.get("/rollouts/{change_id}/partners")
def rollout_partners(change_id: str, db: DbDep, _: CurrentUser, q: str = "", status: str = "",
                     page: int = 1, pageSize: int = Query(20, le=100)):
    from app.services import cert_console_partners as rp
    return rp.partners_page(_rollout(db, change_id), dict(q=q, status=status, page=page, pageSize=pageSize))


@router.get("/rollouts/{change_id}/manifest")
def rollout_manifest(change_id: str, db: DbDep, user: CurrentUser, version: int | None = None):
    """The ship manifest (existing endpoint, same checks) plus the version context the send wizard shows."""
    from app.api.change_requests import get_ship_manifest
    from app.services import cert_console_partners as rp
    from app.services.change_dispatch import published_envelope
    r = _rollout(db, change_id)
    v = version or r.version
    out = {"version": v, "latest": r.version, "whatChanged": rp.what_changed(r, v), "evalPassed": None,
           "unavailable": None}
    if v >= r.version:
        return {**out, "items": get_ship_manifest(change_id, db, user)["items"]}
    # An earlier version is resent exactly as it went out, so only what it carried can be picked.
    env = published_envelope(change_id, v, db)
    if env is None:
        return {**out, "items": [], "unavailable": f"No copy of v{v} as it was sent was kept, so it cannot be "
                                                 f"sent again. Send v{r.version} instead."}
    return {**out, "items": [{"doc_type": d.get("doc_type"), "generated": {"version": d.get("version") or 1},
                              "override": None, "asSent": True, "size_bytes": len(str(d.get("content") or ""))}
                             for d in env.get("documents", []) if d.get("doc_type")]}


class DirectoryQuery(BaseModel):
    q: str = ""
    type: str = ""
    show: str = "new"
    version: int | None = None
    ids: list[str] = []
    tokens: list[str] = []   # mode=resolve: pasted org ids / names
    page: int = 1
    pageSize: int = 20
    group: str = ""


@router.post("/rollouts/{change_id}/directory")
def rollout_directory(change_id: str, body: DirectoryQuery, db: DbDep, user: CurrentUser,
                      mode: str = Query("page", pattern="^(page|ids|counts|picked|resolve|summary)$")):
    """Communicate › Who: the partner master as seen from this change. POST because a selection
    can be long. Only the roles that may send a kit see it."""
    from app.services import cert_console_partners as rp
    _workflow_role(user)
    cr = db.get(ChangeRequest, change_id)
    if not cr:
        raise HTTPException(404, "Change request not found")
    partners = rp.Partners(db)
    f = body.model_dump()
    if mode == "resolve":
        return rp.resolve_list(db, cr, partners, body.tokens)
    if mode == "summary":
        return rp.selection_summary(db, cr, partners, body.ids, body.version)
    if mode == "counts":
        return {k: len(rp.directory(db, cr, partners, {**f, "show": k})) for k in ("new", "behind", "assigned", "all")}
    if mode == "picked":
        rows = rp.directory(db, cr, partners, {**f, "show": "selected"})
        order = {pid: i for i, pid in enumerate(reversed(body.ids))}
        rows.sort(key=lambda x: order.get(x["id"], 0))
        if body.group:
            rows = [x for x in rows if (body.group == "new") == (not x["assigned"] and not x["withdrawn"])]
        return rp.page_of(rows, body.page, body.pageSize)
    rows = rp.directory(db, cr, partners, f)
    if mode == "ids":
        return [x["id"] for x in rows if not x["withdrawn"]]
    return rp.page_of(rows, body.page, body.pageSize)


@router.get("/rollouts/{change_id}/requests")
def rollout_requests(change_id: str, db: DbDep, _: CurrentUser):
    return ro.requests_view(_negotiation(db, change_id))


@router.get("/rollouts/{change_id}/decisions")
def rollout_decisions(change_id: str, db: DbDep, _: CurrentUser):
    return ro.tally(_negotiation(db, change_id))


@router.get("/rollouts/{change_id}/kit")
def rollout_kit(change_id: str, db: DbDep, _: CurrentUser):
    return ro.kit_overview(_negotiation(db, change_id))


class DecideBody(BaseModel):
    key: str
    verdict: str          # accept | modify | reject | answer | resolve
    note: str | None = None


@router.post("/rollouts/{change_id}/decide")
async def rollout_decide(change_id: str, body: DecideBody, background: BackgroundTasks, db: DbDep, user: CurrentUser):
    """One decision on one Negotiation-tab item, routed by its key to the endpoint for its kind."""
    from app.api import negotiation_mgmt as nm, phase_c as pc
    kind, _, rest = body.key.partition(":")
    note = (body.note or "").strip()
    if kind in ("cluster", "cp"):
        _workflow_role(user)
        if body.verdict not in ("accept", "modify", "reject"):
            raise HTTPException(422, "A request takes accept, modify or reject")
        if body.verdict == "modify" and not note:
            raise HTTPException(422, "A counter-offer needs its terms")
    if kind == "cluster":
        return await nm.decide_cluster(change_id, rest, nm.ClusterDecisionRequest(
            decision=body.verdict, decision_text=note or None,
            modified_value={"value": note} if body.verdict == "modify" else None), background, db, user)
    if kind == "cp":
        pid, _, cp_id = rest.partition(":")
        if body.verdict == "accept":
            return await pc.accept_counter_proposal(change_id, pid, cp_id, db, user)
        if body.verdict == "reject":
            return await pc.reject_counter_proposal(change_id, pid, cp_id, pc.CounterRejectRequest(
                rationale=note or "Not accepted for this change."), db, user)
        return await pc.counter_back_proposal(change_id, pid, cp_id, pc.CounterBackRequest(justification=note), db, user)
    if kind == "question":
        pid, channel, corr = (rest.split(":", 2) + ["", ""])[:3]
        if not note:
            raise HTTPException(422, "A reply needs text")
        await pc.approve_and_respond(change_id, pid, pc.NegotiationRespondRequest(
            response_text=note, query_correlation_id=corr or None), db, user, kind=channel or "general")
        return {"sent": True}
    if kind == "blocker":
        if not note:
            raise HTTPException(422, "Give the partner a reason for marking the blocker resolved")
        pid, _, bid = rest.partition(":")
        return await pc.resolve_blocker(change_id, pid, bid, pc.BlockerResolveRequest(
            action_taken="resolved", resolution_text=note), db, user)
    raise HTTPException(422, f"Unknown item {body.key!r}")


@router.post("/rollouts/{change_id}/close")
def rollout_close(change_id: str, background: BackgroundTasks, db: DbDep, user: CurrentUser):
    """Close the feedback window for every partner with an open round on this change."""
    from app.api import negotiation_mgmt as nm
    _workflow_role(user)
    n = _negotiation(db, change_id)
    pids = {r.partner_id for r in n.rounds if r.status == "open"}
    for pid in pids:
        nm.close_round(change_id, pid, background, db, user)
    return {"closed": len(pids)}


@router.post("/rollouts/{change_id}/partners/{partner_id}/remove")
def rollout_remove_partner(change_id: str, partner_id: str, db: DbDep, user: CurrentUser):
    """Remove a partner that has not received the kit; every other assignment keeps its history."""
    from app.api import phase_c as pc
    a = db.scalar(select(ChangePartnerAssignment).where(
        ChangePartnerAssignment.change_request_id == change_id, ChangePartnerAssignment.partner_id == partner_id))
    if not a:
        raise HTTPException(404, "Partner is not on this change")
    if ro._sval(a.status) != "assigned":
        raise HTTPException(409, "Only partners that have not received the kit can be removed.")
    pc.remove_partner_assignment(change_id, partner_id, db, user)
    return {"ok": True}


# ── Conversations: /conversations/{change_id}:{partner_id} ─────────────────
# The router's change-access dependency only sees a `{change_id}` path
# parameter, and a conversation id embeds the change, so each route applies the
# same creator-or-admin rule itself.

class MessageBody(BaseModel):
    text: str
    channel: str = "negotiation"          # negotiation | blocker | certification
    replyTo: str | None = None
    decision: str | None = None           # accept | counter | reject — decides the partner's ask replied to


def _pair(db, user, conv_id: str):
    from app.core.change_access import is_creator_or_admin
    from app.services import cert_console_conv as cv
    cr_id, pid = cv.split_id(conv_id)
    cr = db.get(ChangeRequest, cr_id)
    if cr is None:
        raise HTTPException(404, "Conversation not found")
    if not is_creator_or_admin(user, cr):
        raise HTTPException(403, "Not authorised for this change request")
    p = cv.pair(db, cr_id, pid)
    if p is None:
        raise HTTPException(404, "Conversation not found")
    return p


@router.get("/conversations")
def conversations(db: DbDep, user: CurrentUser, q: str = "", waiting: bool = False, kind: str = "", cr: str = "",
                  ptype: str = "", sort: str = "waiting", page: int = 1, pageSize: int = Query(25, le=1000),
                  awaitingPartner: bool = False):
    from app.models.user import UserRole
    from app.services import cert_console_conv as cv
    visible = select(ChangeRequest.id)
    if user.role != UserRole.ADMIN:
        visible = visible.where(ChangeRequest.created_by == user.id)
    return cv.list_conversations(db, list(db.scalars(visible)), dict(
        q=q, waiting=waiting, kind=kind, cr=cr, ptype=ptype, sort=sort, page=page, pageSize=pageSize,
        awaitingPartner=awaitingPartner))


@router.get("/conversations/{conv_id}")
def conversation(conv_id: str, db: DbDep, user: CurrentUser):
    return _pair(db, user, conv_id).conversation()


@router.post("/conversations/{conv_id}/messages")
async def conversation_send(conv_id: str, body: MessageBody, db: DbDep, user: CurrentUser):
    """The single write path for chat the authority types to a partner.

    A reply to a partner question answers exactly that message; a message with no target is a note
    that settles nothing (`cert_console_conv.send_to_bank`). With a decision it decides the partner's
    ask instead (`cert_console_decide`). Blocker messages are interim status notes through the
    negotiation respond endpoint."""
    from app.api import phase_c as pc
    from app.services import cert_console_conv as cv
    from app.services import cert_console_decide as cd
    text = (body.text or "").strip()
    if not text:
        raise HTTPException(422, "Message is empty")
    p = _pair(db, user, conv_id)
    if body.decision:
        _workflow_role(user)
        try:
            return {**await cd.decide(db, p, body.replyTo, body.decision, text, user), "kind": "general"}
        except cv.Refused as e:
            raise HTTPException(409, str(e)) from None
    try:
        plan = cv.reply_plan(p, body.channel, body.replyTo)
    except cv.Refused as e:
        raise HTTPException(409, str(e)) from None
    if plan["kind"] != "blocker":
        await cv.send_to_bank(db, p.h.cr_id, p.h.partner_id, plan["kind"], text, user,
                              correlation_id=plan.get("correlation_id"))
        return {"ok": True, "kind": plan["kind"], "note": not plan.get("correlation_id")}
    await pc.approve_and_respond(p.h.cr_id, p.h.partner_id, pc.NegotiationRespondRequest(
        response_text=text, blocker_id=plan.get("blocker_id")), db, user, kind="blocker")
    return {"ok": True, "kind": "blocker"}


@router.post("/conversations/{conv_id}/handled")
def conversation_handled(conv_id: str, db: DbDep, user: CurrentUser):
    """"Mark as handled": the partner's last message needs no answer. Nothing is sent to the partner."""
    from app.services import cert_console_conv as cv
    p = _pair(db, user, conv_id)
    msgs = p.messages()
    if cv.has_open(msgs):
        raise HTTPException(409, "Open questions, requests and blockers are settled by a reply or a decision")
    if not cv.waiting(msgs) or not cv.mark_handled(db, p.h.cr_id, p.h.partner_id, user):
        raise HTTPException(409, "Nothing in this conversation is waiting on you")
    return {"ok": True}


@router.get("/conversations/{conv_id}/suggestions")
async def conversation_suggestions(conv_id: str, db: DbDep, user: CurrentUser, msgId: str = "", n: int = 0):
    """Up to three cited reply drafts for one partner message (app/agents/reply_suggester.py)."""
    from app.agents import reply_suggester
    from app.services import cert_console_conv as cv
    p = _pair(db, user, conv_id)
    msgs = p.messages()
    target = next((m for m in msgs if m["id"] == msgId), None)
    if target is None or target["from"] != "bank" or target.get("agent"):
        raise HTTPException(404, "No partner message with that id in this conversation")
    before = cv.said(msgs[:msgs.index(target)])
    try:
        return await reply_suggester.suggest(
            db, cr_id=p.h.cr_id, partner_id=p.h.partner_id, partner_name=p.h.partner_name, message=target["text"],
            message_log_id=p.log_of.get(msgId), context=before, variant=max(0, n))
    except reply_suggester.SuggestionsUnavailable as e:
        raise HTTPException(503, str(e)) from None
