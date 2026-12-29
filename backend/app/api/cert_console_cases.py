# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Cases, AI checks, accepted exceptions, transactions, A2A traffic, reports, sign-off and activity of
console certifications (/api/cert-console/certs/{cid}/…, /api/cert-console/activity).

Same prefix, access rule and id checks as app/api/cert_console.py; the logic is in
app/services/cert_console_cases.py."""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.api.cert_console import TEXT_MAX, Id, Page, _cert, _page, _size, _workflow_role
from app.core.change_access import require_change_access
from app.core.deps import CurrentUser, DbDep
from app.services import cert_console_cases as cases

router = APIRouter(prefix="/cert-console", tags=["cert-console"], dependencies=[Depends(require_change_access)])

Round = Query(None, ge=1, le=2)


@router.get("/certs/{cid}/cases")
def list_cases(cid: Id, db: DbDep, user: CurrentUser, round: int | None = Round, pack: str = "", group: str = "",
               status: str = "", q: str = "", page: Page = 1, pageSize: int = _size(100)):
    rows = cases.case_rows(db, _cert(db, user, cid), round)
    return _page(cases.filter_cases(rows, dict(pack=pack, group=group, status=status, q=q)), page, pageSize)


@router.get("/certs/{cid}/groups")
def list_groups(cid: Id, db: DbDep, user: CurrentUser, round: int | None = Round, pack: str = ""):
    return cases.groups_of(cases.case_rows(db, _cert(db, user, cid), round), pack or None)


@router.get("/certs/{cid}/cases/{case}/evidence")
def case_evidence(cid: Id, case: Id, db: DbDep, user: CurrentUser, round: int | None = Round):
    try:
        return cases.evidence(db, _cert(db, user, cid), case, round)
    except LookupError as e:
        raise HTTPException(404, str(e)) from None


class TriageBody(BaseModel):
    round: int | None = Field(None, ge=1, le=2)
    decision: Literal["accept", "override"]
    verdict: str | None = None
    reason: str | None = Field(None, max_length=TEXT_MAX)


@router.post("/certs/{cid}/cases/{case}/triage")
def decide_triage(cid: Id, case: Id, body: TriageBody, db: DbDep, user: CurrentUser):
    _workflow_role(user)
    try:
        cases.decide_triage(db, _cert(db, user, cid), case, body.round, body.decision, body.verdict, body.reason)
    except cases.Refused as e:
        raise HTTPException(409, str(e)) from None
    return {"ok": True}


class BulkBody(BaseModel):
    round: int | None = Field(None, ge=1, le=2)


@router.get("/certs/{cid}/triage/confirm-all")
def confirm_all_preview(cid: Id, db: DbDep, user: CurrentUser, round: int | None = Round):
    """The pending AI checks "Confirm all" would confirm."""
    return cases.triage_bulk(db, _cert(db, user, cid), round, preview=True)


@router.post("/certs/{cid}/triage/confirm-all")
def confirm_all(cid: Id, body: BulkBody, db: DbDep, user: CurrentUser):
    _workflow_role(user)
    return cases.triage_bulk(db, _cert(db, user, cid), body.round, preview=False)


class WaiverBody(BaseModel):
    round: int | None = Field(None, ge=1, le=2)
    reason: str = Field(..., max_length=TEXT_MAX)


@router.post("/certs/{cid}/cases/{case}/waiver")
def request_waiver(cid: Id, case: Id, body: WaiverBody, db: DbDep, user: CurrentUser):
    _workflow_role(user)
    try:
        cases.request_waiver(db, _cert(db, user, cid), case, body.round, body.reason)
    except cases.Refused as e:
        raise HTTPException(409, str(e)) from None
    return {"ok": True}


class WaiverDecision(BaseModel):
    decision: Literal["approve", "reject"]
    reason: str | None = Field(None, max_length=TEXT_MAX)


@router.post("/certs/{cid}/cases/{case}/waiver/decide")
async def decide_waiver(cid: Id, case: Id, body: WaiverDecision, db: DbDep, user: CurrentUser):
    _workflow_role(user)
    if body.decision == "reject" and not (body.reason or "").strip():
        raise HTTPException(422, "Give a reason for rejecting")
    f = _cert(db, user, cid)
    try:
        w = cases.pending_waiver(db, f, case)
        await cases.decide_waiver(db, w, "granted" if body.decision == "approve" else "rejected", user.username,
                                  conditions=(body.reason or "").strip() or None)
    except cases.Refused as e:
        raise HTTPException(409, str(e)) from None
    return {"ok": True}


# ── Transactions, A2A traffic, activity, reports, sign-off ─────────────────

@router.get("/certs/{cid}/txns")
def list_txns(cid: Id, db: DbDep, user: CurrentUser, round: int | None = Round, q: str = "", status: str = "",
              page: Page = 1, pageSize: int = _size(25)):
    rows = cases.case_rows(db, _cert(db, user, cid), round)
    return _page(cases.txns(rows, dict(q=q, status=status)), page, pageSize)


@router.get("/certs/{cid}/a2a")
def list_a2a(cid: Id, db: DbDep, user: CurrentUser, kind: Literal["", "txn", "control"] = "", direction: str = "",
             taskType: str = "", failedOnly: bool = False, page: Page = 1, pageSize: int = _size(25)):
    from app.services import cert_console_records as rec
    return rec.a2a_logs(db, _cert(db, user, cid), dict(kind=kind, direction=direction, taskType=taskType,
                                                        failedOnly=failedOnly, page=page, pageSize=pageSize))


@router.get("/activity")
def list_activity(db: DbDep, user: CurrentUser, cr: str = "", bank: str = "", cflowId: str = "", kind: str = "",
                  includeEngine: bool = False, cursor: int = Query(0, ge=0), limit: int = Query(30, ge=1, le=50)):
    from app.api.cert_console import _visible
    from app.services import cert_console_records as rec
    if cflowId:
        _cert(db, user, cflowId)
    return rec.activity(db, user, _visible(db, user), dict(cr=cr, bank=bank, cflowId=cflowId, kind=kind,
                                                            includeEngine=includeEngine, cursor=cursor, limit=limit))


@router.get("/certs/{cid}/reports")
def list_reports(cid: Id, db: DbDep, user: CurrentUser):
    return cases.reports(db, _cert(db, user, cid))


@router.get("/certs/{cid}/reports/{kind}")
def get_report(cid: Id, kind: Literal["final", "review"], db: DbDep, user: CurrentUser,
               pack: str = Query(..., max_length=200), round: int = Query(..., ge=1, le=2)):
    try:
        return cases.report(db, _cert(db, user, cid), kind, pack, round)
    except LookupError as e:
        raise HTTPException(404, str(e)) from None


@router.get("/certs/{cid}/signoff.docx")
def signoff_docx(cid: Id, db: DbDep, user: CurrentUser):
    from fastapi.responses import Response

    from app.services import cert_console_records as rec
    try:
        name, data = rec.signoff_docx(db, _cert(db, user, cid))
    except cases.Refused as e:
        raise HTTPException(409, str(e)) from None
    return Response(data, media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


class ReasonBody(BaseModel):
    reason: str = Field(..., min_length=1, max_length=TEXT_MAX)


@router.post("/certs/{cid}/unblock")
def unblock(cid: Id, body: ReasonBody, db: DbDep, user: CurrentUser):
    """Someone confirms the block is gone; the reason goes on the status history."""
    from sqlalchemy import select

    from app.models.phase_c import ChangePartnerAssignment
    from app.services.assignment_status import clear_block
    _workflow_role(user)
    f = _cert(db, user, cid)
    a = db.scalar(select(ChangePartnerAssignment).where(ChangePartnerAssignment.change_request_id == f.cr_id,
                                                        ChangePartnerAssignment.partner_id == f.partner_id))
    if a is None or not clear_block(a, db, actor_user_id=user.id, reason=f"Unblocked: {body.reason.strip()}"):
        raise HTTPException(409, "This certification is not blocked")
    db.commit()
    return {"ok": True}


@router.get("/testcases")
def list_testcases(db: DbDep, user: CurrentUser, q: str = "", group: str = "", api: str = "", initiatedBy: str = "",
                   type: str = "", page: Page = 1, pageSize: int = _size(50)):
    from app.api.cert_console import _visible
    from app.services import cert_console_records as rec
    lib = rec.library(db, _visible(db, user))
    rows = rec.library_page(lib, dict(q=q, group=group, api=api, initiatedBy=initiatedBy, type=type))
    return {**_page(rows, page, pageSize), "apis": sorted({c["apiName"] for c in lib.values()})}


@router.get("/testcases/groups")
def testcase_groups(db: DbDep, user: CurrentUser):
    from collections import Counter

    from app.api.cert_console import _visible
    from app.services import cert_console_records as rec
    n = Counter(c["group"] for c in rec.library(db, _visible(db, user)).values())
    return [{"group": g, "count": k} for g, k in sorted(n.items())]


@router.get("/testcases/{name}")
def get_testcase(name: Id, db: DbDep, user: CurrentUser):
    from app.api.cert_console import _visible
    from app.services import cert_console_records as rec
    c = rec.library(db, _visible(db, user)).get(name)
    if c is None:
        raise HTTPException(404, "Test case not found")
    return c
