# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT
"""Certification console API (``/api/cert-console``): the negotiation part of a change's
partner rollout. Reads come from ``app.services.cert_console_rollout``; every write is routed
to the existing endpoint for its kind, so there is one write path per action.
"""
from __future__ import annotations

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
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


@router.get("/rollouts/{change_id}/requests")
def rollout_requests(change_id: str, db: DbDep, _: CurrentUser):
    return ro.requests_view(_negotiation(db, change_id))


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
