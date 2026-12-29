# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""A2A traffic, activity and the sign-off document of console certifications.

- A2A traffic: the change and partner's ``a2a_messages`` rows, in the admin log's row shape, without
  the admin requirement (the caller already passed the change's access rule). Resending stays admin-only.
- Activity: the certification timeline (app/api/cert_timeline.py) mapped onto the console's kinds.
- Sign-off: the certificate ``cert_signoff_doc`` renders, from the attempt that certified.
"""
from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.phase_c import A2AMessage
from app.services.cert_console_certs import Facts, Refused, _iso, _sval, cert_id

TXN_TASKS = ("txn_request", "txn_ack")


def _row(m: A2AMessage, partner_name: str) -> dict:
    return {
        "id": m.id, "created_at": _iso(m.created_at), "direction": _sval(m.direction), "task_type": _sval(m.task_type),
        "status": m.status, "task_state": m.task_state, "protocol_ver": m.protocol_ver,
        "change_request_id": m.change_request_id, "partner_id": m.partner_id, "partner_name": partner_name,
        "caller_ip": str(m.caller_ip) if m.caller_ip else None, "jwt_sub": m.jwt_sub, "latency_ms": m.latency_ms,
        "error_code": m.error_code, "client_cert_fingerprint": m.client_cert_fingerprint, "attempts": m.attempts,
        "task_id_a2a": m.task_id_a2a, "payload": m.payload, "response_body": m.response_body, "summary": None,
    }


def a2a_logs(db: Session, f: Facts, flt: dict) -> dict:
    """@param flt kind ('txn'|'control'), direction, taskType, failedOnly, page, pageSize"""
    mine = (A2AMessage.change_request_id == f.cr_id, A2AMessage.partner_id == f.partner_id)
    is_txn = A2AMessage.task_type.in_(TXN_TASKS)
    every = db.scalar(select(func.count()).where(*mine)) or 0
    txn = db.scalar(select(func.count()).where(*mine, is_txn)) or 0
    scope = list(mine) + ([is_txn] if flt.get("kind") == "txn" else [~is_txn] if flt.get("kind") == "control" else [])

    def count(*extra) -> int:
        return db.scalar(select(func.count()).where(*scope, *extra)) or 0

    stats = {"total": count(), "inbound": count(A2AMessage.direction == "inbound"),
             "outbound": count(A2AMessage.direction == "outbound"), "failed": count(A2AMessage.error_code.is_not(None))}
    task_types = sorted({_sval(t) for t in db.scalars(select(A2AMessage.task_type).where(*scope).distinct())})
    where = list(scope)
    if flt.get("direction"):
        where.append(A2AMessage.direction == flt["direction"])
    if flt.get("taskType"):
        where.append(A2AMessage.task_type == flt["taskType"])
    if flt.get("failedOnly"):
        where.append(A2AMessage.error_code.is_not(None))
    page, size = flt.get("page") or 1, flt.get("pageSize") or 25
    total = db.scalar(select(func.count()).where(*where)) or 0
    rows = db.scalars(select(A2AMessage).where(*where).order_by(A2AMessage.created_at.desc())
                      .offset((page - 1) * size).limit(size)).all()
    return {"items": [_row(m, f.partner_name) for m in rows], "total": total, "page": page, "pageSize": size,
            "stats": stats, "counts": {"all": every, "txn": txn, "control": every - txn}, "taskTypes": task_types}


# The timeline's kinds → the console's (a2a | status | approval | triage | engine).
KIND = {
    "kit_communicated": "a2a", "partner_acknowledged": "a2a", "partner_progress": "a2a", "partner_ready": "a2a",
    "query": "a2a", "clarification": "a2a", "defect_notice": "a2a", "defect_resolution": "a2a",
    "cert_started": "status", "cert_completed_pass": "status", "cert_completed_fail": "status",
    "blocked": "status", "unblocked": "status", "withdrawn": "status",
    "approved_for_prod": "approval", "marked_live": "approval",
    "triage_generated": "triage", "test_cases_generated": "engine", "test_suite_registered": "engine",
}


def activity(db: Session, user, visible: list[str] | None, flt: dict) -> dict:
    """@param flt cr, bank, cflowId, kind, includeEngine, cursor, limit (≤ 50)"""
    from app.api.cert_timeline import cert_timeline
    from app.services.cert_console_certs import split_cert_id
    cr, bank = flt.get("cr") or None, flt.get("bank") or None
    if flt.get("cflowId"):
        cr, bank = split_cert_id(flt["cflowId"])
    events = cert_timeline(db=db, _=user, change_id=cr, partner_id=bank, limit=1000, kinds=None)["events"]
    allowed = None if visible is None else set(visible)
    kind, engine = flt.get("kind") or "", bool(flt.get("includeEngine"))
    rows = []
    for i, e in enumerate(events):
        k = KIND.get(e["kind"], "status")
        if (allowed is not None and e["change_id"] not in allowed) or (kind and k != kind) or (not kind and k == "engine" and not engine):
            continue
        text = e["title"] + (f" — {e['description']}" if e.get("description") else "")
        rows.append({"id": f"{e['kind']}:{e['timestamp']}:{i}", "at": e["timestamp"], "kind": k, "text": text,
                     "actor": (e.get("actor") or {}).get("name") or "Atom", "crId": e["change_id"], "crTitle": e.get("change_title"),
                     "bankId": e.get("partner_id"), "bank": e.get("partner_name"),
                     "cflowId": cert_id(e["change_id"], e["partner_id"]) if e.get("change_id") and e.get("partner_id") else None})
    start, limit = int(flt.get("cursor") or 0), min(50, int(flt.get("limit") or 30))
    return {"items": rows[start:start + limit], "nextCursor": str(start + limit) if start + limit < len(rows) else None}


def signoff_docx(db: Session, f: Facts) -> tuple[str, bytes]:
    """The certificate of the attempt that certified the partner (the latest one with nothing failed)."""
    from app.models.change_request import ChangeRequest
    from app.models.phase_c import CertTestResult, PartnerAgent
    from app.services.cert_console_certs import readiness_payload
    from app.services.cert_modes import RunModes
    from app.services.cert_orchestrator import _build_signoff_meta
    from app.services.cert_signoff_doc import build_signoff_docx
    if f.status not in ("certified", "ready_for_production", "in_production"):
        raise Refused("The sign-off certificate exists once the partner is certified")
    run = next((r for r in f.runs if _sval(r.status) == "completed" and not r.failed), None)
    if run is None:
        raise Refused("No attempt passed every case")
    at = run.completed_at or run.started_at
    meta = _build_signoff_meta(
        db.get(PartnerAgent, f.partner_id), db.get(ChangeRequest, f.cr_id), flow=run.cflow_id or "",
        role=str(readiness_payload(db, f.cr_id, f.partner_id).get("role") or ""), run_id=run.id,
        passed=run.passed or 0, total=run.total or 0, signoff_at=_iso(at) or "",
        modes=RunModes(run.authority_mode or "simulator", run.partner_mode or "simulator"))
    results = [{"test_id": r.test_case_id, "txn_id": (r.actual_response or {}).get("txn_id"),
                "date": (_iso(r.created_at) or "").split("T")[0], "status": _sval(r.status).upper()}
               for r in db.scalars(select(CertTestResult).where(CertTestResult.cert_run_id == run.id))]
    return f"Certification_Result_{f.org_id or f.partner_id}_{run.run_number}.docx", build_signoff_docx(meta, results)


# ── Test-case library: every case in the published cert workbooks of the caller's changes ──

def library(db: Session, visible: list[str] | None) -> dict[str, dict]:
    """name → case, merged across changes (a case in two workbooks lists both changes)."""
    from app.models.change_request import ChangeRequest
    from app.models.product_kit import ProductKitDocType, ProductKitDocument
    from app.services.cert_agent.execution import internal_initiator
    from app.services.cert_catalogue import case_catalogue_for_change
    from app.services.cert_console_cases import _group
    q = select(ProductKitDocument.change_request_id).where(
        ProductKitDocument.doc_type == ProductKitDocType.CERT_TEST_CASES).distinct()
    if visible is not None:
        q = q.where(ProductKitDocument.change_request_id.in_(visible or [""]))
    out: dict[str, dict] = {}
    for cr_id in db.scalars(q):
        cr = db.get(ChangeRequest, cr_id)
        for e in case_catalogue_for_change(db, cr_id):
            rc = (e.get("authority_batch") or {}).get("expected_rc")
            c = out.setdefault(e["case_id"], {
                "name": e["case_id"], "group": _group(e["case_id"]), "apiName": e.get("api") or "—",
                "type": "POSITIVE" if rc == "SUCCESS" else "NEGATIVE",
                "initiatedBy": "BANK" if internal_initiator(e.get("initiator")) == "partner" else "AUTHORITY",
                "rc": rc, "upirc": None, "version": None, "status": "active", "description": None, "steps": None,
                "notes": None, "dependency": None, "usedInPacks": [], "usedInCrs": []})
            if cr_id not in c["usedInPacks"]:
                c["usedInPacks"].append(cr_id)
                c["usedInCrs"].append({"id": cr_id, "title": (cr.title if cr else None) or cr_id})
    return out


def library_page(lib: dict[str, dict], f: dict) -> list[dict]:
    q = str(f.get("q") or "").strip().lower()
    rows = [c for c in lib.values() if (not f.get("group") or c["group"] == f["group"])
            and (not f.get("api") or c["apiName"] == f["api"]) and (not f.get("initiatedBy") or c["initiatedBy"] == f["initiatedBy"])
            and (not f.get("type") or c["type"] == f["type"]) and (not q or q in c["name"].lower())]
    rows.sort(key=lambda c: c["name"])
    return [{**c, "usedInPacks": len(c["usedInPacks"])} for c in rows]
