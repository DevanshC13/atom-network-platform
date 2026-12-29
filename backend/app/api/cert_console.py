# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT
"""Certification console API (``/api/cert-console``): the negotiation part of a change's
partner rollout. Reads come from ``app.services.cert_console_rollout``; every write is routed
to the existing endpoint for its kind, so there is one write path per action.
"""
from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Path, Query
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.core.change_access import WORKFLOW_ROLES, require_change_access
from app.core.deps import CurrentUser, DbDep
from app.models.change_request import ChangeRequest
from app.models.phase_c import ChangePartnerAssignment
from app.services import cert_console_rollout as ro

router = APIRouter(prefix="/cert-console", tags=["cert-console"],
                   dependencies=[Depends(require_change_access)])

# Path ids: no control characters (a NUL byte reached Postgres as a 500).
Id = Annotated[str, Path(pattern=r"^[^\x00-\x1f]{1,200}$")]
Page = Annotated[int, Query(ge=1)]
TEXT_MAX = 4000


def _size(default: int):
    return Query(default, ge=1, le=100)


def _negotiation(db, change_id: Id) -> ro.Negotiation:
    cr = db.get(ChangeRequest, change_id)
    if not cr:
        raise HTTPException(404, "Change request not found")
    return ro.Negotiation(db, cr)


def _workflow_role(user) -> None:
    # The wrapped handlers carry this as a route dependency, which a direct call skips.
    if user.role not in WORKFLOW_ROLES:
        raise HTTPException(403, "Only a product manager, product owner or admin can decide requests")


def _active_partner(db, change_id: str, partner_id: str) -> None:
    """A message or decision goes only to a partner on this change that has not withdrawn."""
    a = db.scalar(select(ChangePartnerAssignment).where(
        ChangePartnerAssignment.change_request_id == change_id, ChangePartnerAssignment.partner_id == partner_id))
    if a is None or ro._sval(a.status) == "withdrawn":
        raise HTTPException(404, "Partner is not on this change")


def _visible(db, user) -> list[str] | None:
    """The changes a caller's rollout overview covers: every change for an admin, else their own."""
    from app.models.user import UserRole
    if user.role == UserRole.ADMIN:
        return None
    return list(db.scalars(select(ChangeRequest.id).where(ChangeRequest.created_by == user.id)))


def _rollout(db, change_id: Id):
    from app.services import cert_console_partners as rp
    cr = db.get(ChangeRequest, change_id)
    if not cr:
        raise HTTPException(404, "Change request not found")
    return rp.Rollout(db, cr, rp.Partners(db))


# Declared before /rollouts/{change_id} so "needs" is not read as a change id.
@router.get("/rollouts")
def list_rollouts(db: DbDep, user: CurrentUser, q: str = "", stage: str = "", needs: str = "",
                  page: Page = 1, pageSize: int = _size(20)):
    from app.services import cert_console_partners as rp
    return rp.list_rollouts(db, _visible(db, user), dict(q=q, stage=stage, needs=needs, page=page, pageSize=pageSize))


@router.get("/rollouts/needs")
def rollout_needs(db: DbDep, user: CurrentUser, cr: str = ""):
    from app.services import cert_console_partners as rp
    return rp.rollout_needs(db, _visible(db, user), cr)


@router.get("/rollouts/{change_id}")
def get_rollout(change_id: Id, db: DbDep, _: CurrentUser):
    return _rollout(db, change_id).summary()


@router.get("/rollouts/{change_id}/partners")
def rollout_partners(change_id: Id, db: DbDep, _: CurrentUser, q: str = "", status: str = "",
                     page: Page = 1, pageSize: int = _size(20)):
    from app.services import cert_console_partners as rp
    return rp.partners_page(_rollout(db, change_id), dict(q=q, status=status, page=page, pageSize=pageSize))


@router.get("/rollouts/{change_id}/manifest")
def rollout_manifest(change_id: Id, db: DbDep, user: CurrentUser, version: int | None = None):
    """The ship manifest (existing endpoint, same checks) plus the version context the send wizard shows."""
    from app.api.change_requests import get_ship_manifest
    from app.services import cert_console_partners as rp
    from app.services.change_dispatch import published_envelope
    r = _rollout(db, change_id)
    v = version or r.version
    out = {"version": v, "latest": r.version, "whatChanged": rp.what_changed(r, v),
           "evalPassed": rp.kit_eval_passed(db, change_id),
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
    page: int = Field(1, ge=1)
    pageSize: int = Field(20, ge=1, le=100)
    group: str = ""


@router.post("/rollouts/{change_id}/directory")
def rollout_directory(change_id: Id, body: DirectoryQuery, db: DbDep, user: CurrentUser,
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
def rollout_requests(change_id: Id, db: DbDep, _: CurrentUser):
    return ro.requests_view(_negotiation(db, change_id))


@router.get("/rollouts/{change_id}/decisions")
def rollout_decisions(change_id: Id, db: DbDep, _: CurrentUser):
    return ro.tally(_negotiation(db, change_id))


@router.get("/rollouts/{change_id}/kit")
def rollout_kit(change_id: Id, db: DbDep, _: CurrentUser):
    return ro.kit_overview(_negotiation(db, change_id))


class DecideBody(BaseModel):
    key: str
    verdict: str          # accept | modify | reject | answer | resolve
    note: str | None = Field(None, max_length=TEXT_MAX)


@router.post("/rollouts/{change_id}/decide")
async def rollout_decide(change_id: Id, body: DecideBody, background: BackgroundTasks, db: DbDep, user: CurrentUser):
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
    if kind in ("question", "blocker"):
        _workflow_role(user)
        _active_partner(db, change_id, rest.split(":", 1)[0])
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
def rollout_close(change_id: Id, background: BackgroundTasks, db: DbDep, user: CurrentUser):
    """Close the feedback window for every partner with an open round on this change."""
    from app.api import negotiation_mgmt as nm
    _workflow_role(user)
    n = _negotiation(db, change_id)
    pids = {r.partner_id for r in n.rounds if r.status == "open"}
    for pid in pids:
        nm.close_round(change_id, pid, background, db, user)
    return {"closed": len(pids)}


@router.post("/rollouts/{change_id}/partners/{partner_id}/remove")
def rollout_remove_partner(change_id: Id, partner_id: Id, db: DbDep, user: CurrentUser):
    """Remove a partner that has not received the kit; every other assignment keeps its history."""
    from app.api import phase_c as pc
    _workflow_role(user)
    a = db.scalar(select(ChangePartnerAssignment).where(
        ChangePartnerAssignment.change_request_id == change_id, ChangePartnerAssignment.partner_id == partner_id))
    if not a:
        raise HTTPException(404, "Partner is not on this change")
    if ro._sval(a.status) != "assigned":
        raise HTTPException(409, "Only partners that have not received the kit can be removed.")
    pc.remove_partner_assignment(change_id, partner_id, db, user)
    return {"ok": True}


# ── Certifications: /certs/{change_id}:{partner_id} ────────────────────────
# Same id as a conversation, so each route applies the creator-or-admin rule itself.

def _now():
    from datetime import datetime, timezone
    return datetime.now(timezone.utc)


def _flt(**kw) -> dict:
    return {k: v for k, v in kw.items() if v not in (None, "", False)}


def _cert(db, user, cid: Id):
    from app.core.change_access import is_creator_or_admin
    from app.services import cert_console_certs as cc
    change_id, partner_id = cc.split_cert_id(cid)
    cr = db.get(ChangeRequest, change_id)
    if cr is None or not partner_id:
        raise HTTPException(404, "Certification not found")
    if not is_creator_or_admin(user, cr):
        raise HTTPException(403, "Not authorised for this change request")
    facts = cc.load_facts(db, None, change_id=change_id, partner_id=partner_id)
    if not facts:
        raise HTTPException(404, "Certification not found")
    return facts[0]


@router.get("/certs")
def list_certs(db: DbDep, user: CurrentUser, q: str = "", cr: str = "", bank: str = "", status: str = "",
               stage: str = "", lane: str = "", flag: str = "", attention: str = "", round: int | None = None,
               sort: str = "recent", desc: bool = False, exceptionsOnly: bool = False,
               page: Page = 1, pageSize: int = _size(50), idsOnly: bool = False):
    from app.services import cert_console_certs as cc
    rows = cc.filter_certs(cc.load_facts(db, _visible(db, user)), _flt(
        q=q, cr=cr, bank=bank, status=status, stage=stage, lane=lane, flag=flag, attention=attention, round=round,
        sort=sort, desc=desc, exceptionsOnly=exceptionsOnly), _now())
    if idsOnly:
        return sorted({r["orgId"] for r in rows})
    return _page(rows, page, pageSize)


@router.get("/board")
def status_board(db: DbDep, user: CurrentUser, cr: str = "", bank: str = "", round: int | None = None,
                 exceptionsOnly: bool = False):
    from app.services import cert_console_certs as cc
    return cc.status_board(cc.load_facts(db, _visible(db, user)),
                           _flt(cr=cr, bank=bank, round=round, exceptionsOnly=exceptionsOnly), _now())


@router.get("/attention")
def list_attention(db: DbDep, user: CurrentUser, kind: str = "", cr: str = "", bank: str = "", status: str = "",
                   round: int | None = None, exceptionsOnly: bool = False, page: Page = 1,
                   pageSize: int = _size(50)):
    from app.services import cert_console_certs as cc
    return cc.list_attention(cc.load_facts(db, _visible(db, user)), _flt(
        kind=kind, cr=cr, bank=bank, status=status, round=round, exceptionsOnly=exceptionsOnly,
        page=page, pageSize=pageSize), _now())


@router.get("/certs/{cid}")
def get_cert(cid: Id, db: DbDep, user: CurrentUser):
    from app.services import cert_console_cases as cases
    from app.services import cert_console_certs as cc
    f = _cert(db, user, cid)
    return {**cc.get_cert(db, f, _now()), "packs": cases.packs_of(cases.case_rows(db, f))}


@router.get("/certs/{cid}/runs")
def cert_runs(cid: Id, db: DbDep, user: CurrentUser):
    from app.services import cert_console_certs as cc
    return cc.runs_of(db, _cert(db, user, cid))


class AttemptBody(BaseModel):
    reason: str = Field("", max_length=TEXT_MAX)
    mode: Literal["simulator", "application"] | None = None  # "application" = Round 2


def _start_attempt(db, user, f, bg: BackgroundTasks, reason: str, previous_run_id: str | None,
                   mode: str | None = None) -> int:
    """Check what can be checked now, then run the attempt in the background (a round can take
    minutes). It runs what the partner declared when ready, as the automatic first attempt does."""
    from app.core.config import settings
    from app.services import cert_console_certs as cc
    from app.services.assignment_status import clear_block
    from app.services.certification_dispatch import _resolve_harness, run_certification
    try:
        harness = _resolve_harness(None)
    except ValueError:
        harness = None
    if harness is None:
        raise HTTPException(409, "The active domain pack declares no certification harness — nothing to run")
    declared = cc.readiness_payload(db, f.cr_id, f.partner_id)
    test_data = dict(declared.get("test_data") or {})
    if mode:
        test_data["modes"] = {"authority_mode": mode, "partner_mode": mode}
    if (test_data.get("modes") or {}).get("authority_mode") == "application" and not settings.cert_trigger_url:
        raise HTTPException(409, "Round 2 needs the authority's application trigger (CERT_TRIGGER_URL), which is not set")
    a = db.scalars(select(ChangePartnerAssignment).where(
        ChangePartnerAssignment.change_request_id == f.cr_id,
        ChangePartnerAssignment.partner_id == f.partner_id)).first()
    if a is not None and clear_block(a, db, actor_user_id=user.id, reason=f"Cleared to start attempt {f.attempt + 1}"):
        db.commit()
    bg.add_task(run_certification, f.cr_id, f.partner_id, declared.get("role") or "", test_data,
                declared.get("test_data_per_case") or {}, {
                    "dispatched_by": "operator", "started_by_user_id": user.id, "reason": reason,
                    "previous_run_id": previous_run_id})
    return f.attempt + 1


@router.post("/certs/{cid}/start", status_code=202)
def start_cert(cid: Id, bg: BackgroundTasks, db: DbDep, user: CurrentUser):
    """Run the first attempt of a certification the partner has declared ready for."""
    from app.services import cert_console_certs as cc
    _workflow_role(user)
    f = _cert(db, user, cid)
    try:
        cc.can_start(f)
    except cc.Refused as e:
        raise HTTPException(409, str(e)) from None
    return {"ok": True, "attempt": _start_attempt(db, user, f, bg, "First attempt", None)}


@router.post("/certs/{cid}/rerun", status_code=202)
def rerun_cert(cid: Id, body: AttemptBody, bg: BackgroundTasks, db: DbDep, user: CurrentUser):
    """Start the next attempt after a failed, unreported or blocked one. The reason and the user are
    stored on the run; a block is cleared first."""
    from app.services import cert_console_certs as cc
    _workflow_role(user)
    reason = (body.reason or "").strip()
    if not reason:
        raise HTTPException(422, "A reason is required")
    f = _cert(db, user, cid)
    try:
        cc.can_rerun(f)
    except cc.Refused as e:
        raise HTTPException(409, str(e)) from None
    return {"ok": True, "attempt": _start_attempt(db, user, f, bg, reason, f.latest.id, body.mode)}


@router.get("/banks")
def list_banks(db: DbDep, user: CurrentUser, q: str = "", type: str = "", on: str = "", cr: str = "",
               notCr: str = "", needs: bool = False, blocked: bool = False, sort: str = "name", desc: bool = False,
               page: Page = 1, pageSize: int = _size(50), idsOnly: bool = False):
    from app.services import cert_console_certs as cc
    rows = cc.filter_banks(cc.bank_rows(db, cc.load_facts(db, _visible(db, user)), _now(), master=user.role in WORKFLOW_ROLES), _flt(
        q=q, type=type, on=on, cr=cr, notCr=notCr, needs=needs, blocked=blocked, sort=sort, desc=desc))
    if idsOnly:
        return sorted({r["orgId"] for r in rows})
    return _page(rows, page, pageSize)


@router.get("/banks/{org_id}")
def get_bank(org_id: Id, db: DbDep, user: CurrentUser):
    from app.services import cert_console_certs as cc
    key = org_id.strip().lower()
    row = next((b for b in cc.bank_rows(db, cc.load_facts(db, _visible(db, user)), _now(), master=user.role in WORKFLOW_ROLES)
                if key in (b["orgId"].lower(), b["id"].lower())), None)
    if row is None:
        raise HTTPException(404, f"No partner with org id {org_id}")
    return {k: v for k, v in row.items() if k != "crIds"}


@router.get("/crs")
def list_crs(db: DbDep, user: CurrentUser, q: str = ""):
    from app.services import cert_console_certs as cc
    visible = _visible(db, user)
    facts = cc.load_facts(db, visible)
    query = select(ChangeRequest).where(ChangeRequest.id.in_({x.cr_id for x in facts} or {""}))
    rows = [cc.cr_rollup(cr, facts, _now()) for cr in db.scalars(query)]
    n = q.strip().lower()
    return sorted([r for r in rows if not n or n in r["title"].lower()], key=lambda r: r["title"])


@router.get("/crs/{cr_id}")
def get_cr(cr_id: Id, db: DbDep, user: CurrentUser):
    from app.core.change_access import is_creator_or_admin
    from app.services import cert_console_certs as cc
    cr = db.get(ChangeRequest, cr_id)
    if cr is None:
        raise HTTPException(404, "Change request not found")
    if not is_creator_or_admin(user, cr):
        raise HTTPException(403, "Not authorised for this change request")
    return cc.cr_rollup(cr, cc.load_facts(db, None, change_id=cr_id), _now())


def _page(rows, page, size):
    from app.services.cert_console_partners import page_of
    return page_of(rows, page, size)


# ── Conversations: /conversations/{change_id}:{partner_id} ─────────────────
# The router's change-access dependency only sees a `{change_id}` path
# parameter, and a conversation id embeds the change, so each route applies the
# same creator-or-admin rule itself.

class MessageBody(BaseModel):
    text: str = Field(..., max_length=TEXT_MAX)
    channel: str = "negotiation"          # negotiation | blocker | certification
    replyTo: str | None = None
    decision: str | None = None           # accept | counter | reject — decides the partner's ask replied to


def _pair(db, user, conv_id: Id):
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
                  ptype: str = "", sort: str = "waiting", page: Page = 1, pageSize: int = _size(25),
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
def conversation(conv_id: Id, db: DbDep, user: CurrentUser):
    return _pair(db, user, conv_id).conversation()


@router.post("/conversations/{conv_id}/messages")
async def conversation_send(conv_id: Id, body: MessageBody, db: DbDep, user: CurrentUser):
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
    _workflow_role(user)
    p = _pair(db, user, conv_id)
    _active_partner(db, p.h.cr_id, p.h.partner_id)
    if body.decision:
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
def conversation_handled(conv_id: Id, db: DbDep, user: CurrentUser):
    """"Mark as handled": the partner's last message needs no answer. Nothing is sent to the partner."""
    from app.services import cert_console_conv as cv
    _workflow_role(user)
    p = _pair(db, user, conv_id)
    msgs = p.messages()
    if cv.has_open(msgs):
        raise HTTPException(409, "Open questions, requests and blockers are settled by a reply or a decision")
    if not cv.waiting(msgs) or not cv.mark_handled(db, p.h.cr_id, p.h.partner_id, user):
        raise HTTPException(409, "Nothing in this conversation is waiting on you")
    return {"ok": True}


@router.get("/conversations/{conv_id}/suggestions")
async def conversation_suggestions(conv_id: Id, db: DbDep, user: CurrentUser, msgId: str = "",
                                   n: int = Query(0, ge=0, le=20)):
    """Up to three cited reply drafts for one partner message (app/agents/reply_suggester.py)."""
    from app.agents import reply_suggester
    from app.services import cert_console_conv as cv
    p = _pair(db, user, conv_id)
    msgs = p.messages()
    target = next((m for m in msgs if m["id"] == msgId), None)
    if target is None or target["from"] != "bank" or target.get("agent"):
        raise HTTPException(404, "No partner message with that id in this conversation")
    before = cv.said(msgs[:msgs.index(target)])
    # Each request is a paid LLM call that can take minutes: one at a time per user.
    if user.id in _SUGGESTING:
        raise HTTPException(429, "Suggestions are already being prepared — wait for them to finish")
    _SUGGESTING.add(user.id)
    try:
        return await reply_suggester.suggest(
            db, cr_id=p.h.cr_id, partner_id=p.h.partner_id, partner_name=p.h.partner_name, message=target["text"],
            message_log_id=p.log_of.get(msgId), context=before, variant=n)
    except reply_suggester.SuggestionsUnavailable as e:
        raise HTTPException(503, str(e)) from None
    finally:
        _SUGGESTING.discard(user.id)


_SUGGESTING: set[str] = set()
