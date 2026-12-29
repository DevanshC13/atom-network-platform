# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Cases, AI checks (triage) and accepted exceptions (waivers) of one certification, for the console.

A console certification is a (change, partner) pair; a round is the latest attempt run in that mode
(Round 1 simulator, Round 2 the partner's application — ``cert_console_certs.round_of``). Case rows
come from that attempt's ``cert_test_results``, with the result's AI check and the pair's waivers.

Waivers have one gate here (requested → granted | rejected, ``CertWaiver``); the console's two
steps (Product Owner, then Risk) collapse onto it, so one approval grants the exception.
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.phase_c import CertRun, CertTestResult, CertTriage, CertWaiver, TriageVerdict
from app.services.cert_console_certs import Facts, Refused, _iso, _sval, round_of

VERDICTS = {v.value for v in TriageVerdict}
ORDER = {"failed": 0, "running": 1, "unreported": 2, "pending": 3, "waived": 4, "passed": 5}


def run_for(f: Facts, round_n: int | str | None) -> CertRun | None:
    """The latest attempt run in this round's mode (``f.runs`` is newest first)."""
    want = int(round_n or f.round)
    return next((r for r in f.runs if round_of(r) == want), None)


def _code(d: dict | None, *keys: str) -> str | None:
    for k in keys:
        if isinstance(d, dict) and d.get(k) not in (None, ""):
            return str(d[k])
    return None


def _group(case_id: str) -> str:
    """Cases are grouped by their id without the trailing number (TC_DISPUTE_01 → TC_DISPUTE)."""
    return re.sub(r"[_-]?\d+$", "", case_id or "") or "Cases"


def _triage(t: CertTriage | None) -> dict | None:
    if t is None:
        return None
    final = t.final_verdict if t.final_verdict in VERDICTS else None
    state = "pending" if not t.final_verdict else "overridden" if t.user_override else "accepted"
    return {"id": t.id, "verdict": final or _sval(t.ai_verdict), "aiVerdict": _sval(t.ai_verdict),
            "confidence": None, "reasoning": t.ai_reasoning, "state": state, "decidedBy": None}


def _waiver(w: CertWaiver | None) -> dict | None:
    if w is None:
        return None
    status = {"requested": "pending_po", "granted": "approved"}.get(w.status, w.status)
    decided = {"by": w.decided_by, "at": _iso(w.decided_at)} if w.decided_at else None
    return {"id": w.id, "status": status, "reason": w.reason, "requestedAt": _iso(w.requested_at),
            "requestedBy": "Partner" if w.category != "authority" else "Authority",
            "po": decided if w.status == "granted" else None,
            "risk": {**decided, "reason": w.conditions} if decided and w.status == "rejected" else None}


def waivers_of(db: Session, f: Facts) -> dict[str, CertWaiver]:
    """The pair's latest waiver per case."""
    out: dict[str, CertWaiver] = {}
    for w in db.scalars(select(CertWaiver).where(
            CertWaiver.change_request_id == f.cr_id, CertWaiver.partner_id == f.partner_id)
            .order_by(CertWaiver.requested_at)):
        out[w.case_id] = w
    return out


def case_rows(db: Session, f: Facts, round_n=None) -> list[dict]:
    run = run_for(f, round_n)
    if run is None:
        return []
    running = _sval(run.status) == "running"
    waivers = waivers_of(db, f)
    results = db.scalars(select(CertTestResult).where(CertTestResult.cert_run_id == run.id)
                         .order_by(CertTestResult.created_at)).all()
    triage = {t.cert_test_result_id: t for t in db.scalars(select(CertTriage).where(
        CertTriage.cert_test_result_id.in_([r.id for r in results] or [""])))}
    pack = (run.pack_ref or "").split("@")[0] or "Test pack"
    rows = []
    for i, r in enumerate(results):
        st, exp, act = _sval(r.status), r.expected_response or {}, r.actual_response or {}
        w = waivers.get(r.test_case_id)
        status = {"pass": "passed", "fail": "failed"}.get(st) or ("running" if running else "unreported")
        if status == "failed" and w is not None and w.status == "granted":
            status = "waived"
        ran = status in ("passed", "failed", "waived")
        group = _group(r.test_case_id)
        rows.append({
            "id": r.id, "name": r.test_case_id, "pack": pack, "group": group, "i": i, "apiName": group,
            "initiatedBy": "BANK" if _sval(r.direction) == "partner_to_authority" else "AUTHORITY",
            "dependency": None, "expectedRc": _code(exp, "code", "expected_rc", "rc"),
            "expectedUpiRc": _code(exp, "upi_rc", "switch_rc"), "actualRc": _code(act, "rc", "code") if ran else None,
            "review": {"passed": "Success", "failed": "Failed", "waived": "Failed"}.get(status, "Pending"),
            "status": status, "reporter": "bank" if _sval(r.direction) == "partner_to_authority" else "authority",
            "txnId": _code(act, "txn_id", "txnId"), "rrn": _code(act, "rrn"),
            "ranAt": _iso(r.created_at) if ran else None, "latencyMs": r.latency_ms,
            "triage": _triage(triage.get(r.id)), "waiver": _waiver(w),
        })
    return rows


def needs_decision(row: dict) -> bool:
    return row["status"] == "failed" and (
        (row["triage"] or {}).get("state") == "pending" or (row["waiver"] or {}).get("status") == "pending_po")


def filter_cases(rows: list[dict], f: dict) -> list[dict]:
    q = str(f.get("q") or "").strip().lower()
    out = [r for r in rows if (not f.get("pack") or r["pack"] == f["pack"]) and (not f.get("group") or r["group"] == f["group"])]
    st = f.get("status") or ""
    if st == "attention":
        out = [r for r in out if needs_decision(r)]
    elif st == "pending":
        out = [r for r in out if r["status"] in ("pending", "running", "unreported")]
    elif st:
        out = [r for r in out if r["status"] == st]
    if q:
        out = [r for r in out if q in r["name"].lower() or q == (r["txnId"] or "").lower() or q == (r["rrn"] or "").lower()]
    return sorted(out, key=lambda r: (ORDER.get(r["status"], 9), r["i"]))


def groups_of(rows: list[dict], pack: str | None = None) -> list[dict]:
    by: dict[str, dict] = {}
    for r in rows:
        if pack and r["pack"] != pack:
            continue
        g = by.setdefault(r["group"], {"group": r["group"], "pack": r["pack"], "total": 0, "passed": 0, "failed": 0,
                                       "waived": 0, "pending": 0, "running": 0, "unreported": 0, "aiOpen": 0,
                                       "lastRunAt": None})
        g["total"] += 1
        g[r["status"]] += 1
        if r["status"] == "failed" and (r["triage"] or {}).get("state") == "pending":
            g["aiOpen"] += 1
        if r["ranAt"] and (not g["lastRunAt"] or r["ranAt"] > g["lastRunAt"]):
            g["lastRunAt"] = r["ranAt"]
    return list(by.values())


def packs_of(rows: list[dict]) -> list[dict]:
    by: dict[str, dict] = {}
    for r in rows:
        pk = by.setdefault(r["pack"], {"name": r["pack"], "total": 0, "passed": 0, "failed": 0, "waived": 0, "groups": []})
        pk["total"] += 1
        if r["status"] in ("passed", "failed", "waived"):
            pk[r["status"]] += 1
        if r["group"] not in pk["groups"]:
            pk["groups"].append(r["group"])
    return list(by.values())


def _dump(d: dict | None) -> str:
    return json.dumps(d or {}, indent=2, sort_keys=True)


def evidence(db: Session, f: Facts, case: str, round_n=None) -> dict:
    row = next((r for r in case_rows(db, f, round_n) if r["name"] == case), None)
    if row is None:
        raise LookupError("Case not in this certification")
    res = db.get(CertTestResult, row["id"])
    ran = row["status"] in ("passed", "failed", "waived")
    txn = {"txnId": row["txnId"] or "—", "rrn": row["rrn"] or "—", "reqTime": row["ranAt"], "resTime": row["ranAt"],
           "legs": [{"name": "Recorded outcome", "request": _dump(res.expected_response),
                     "requestAck": "", "response": _dump(res.actual_response), "responseAck": ""}]} if ran else None
    return {"cflowId": f.id, "round": int(round_n or f.round), "bank": f.partner_name, "orgId": f.org_id,
            "crTitle": f.cr_title, "row": row, "about": None, "txn": txn, "hops": []}


# ── Decisions ───────────────────────────────────────────────────────────────

def set_triage(t: CertTriage, verdict: str) -> None:
    """Confirm (same verdict) or override (another) the AI's cause for a failed case."""
    if verdict not in VERDICTS:
        raise Refused(f"Unknown cause: {verdict}")
    if verdict != _sval(t.ai_verdict):
        t.user_override = verdict
    t.final_verdict = verdict


def decide_triage(db: Session, f: Facts, case: str, round_n, decision: str, verdict: str | None, reason: str | None) -> None:
    row = next((r for r in case_rows(db, f, round_n) if r["name"] == case), None)
    if row is None or not row["triage"]:
        raise Refused("No AI check on this case")
    t = db.get(CertTriage, row["triage"]["id"])
    if decision == "override":
        if not (reason or "").strip():
            raise Refused("Give a reason for overriding the AI")
        if verdict == _sval(t.ai_verdict):
            raise Refused("Pick a cause different from the AI’s")
        set_triage(t, verdict or "")
    else:
        set_triage(t, _sval(t.ai_verdict))
    db.commit()


def triage_bulk(db: Session, f: Facts, round_n, preview: bool) -> dict:
    """Confirm every pending AI check. Live checks carry no confidence, so there is no threshold."""
    rows = [r for r in case_rows(db, f, round_n) if r["status"] == "failed" and (r["triage"] or {}).get("state") == "pending"]
    if not preview:
        for r in rows:
            t = db.get(CertTriage, r["triage"]["id"])
            set_triage(t, _sval(t.ai_verdict))
        db.commit()
    return {"ok": True, "n": len(rows), "cases": [r["name"] for r in rows]}


def request_waiver(db: Session, f: Facts, case: str, round_n, reason: str) -> None:
    """The authority proposes an accepted exception itself; it waits for an approval like a partner's."""
    if not (reason or "").strip():
        raise Refused("A reason is required")
    row = next((r for r in case_rows(db, f, round_n) if r["name"] == case), None)
    if row is None or row["status"] != "failed":
        raise Refused("Only failed cases can become accepted exceptions")
    if row["waiver"] and row["waiver"]["status"] in ("pending_po", "approved"):
        raise Refused("This case already has an exception")
    db.add(CertWaiver(change_request_id=f.cr_id, partner_id=f.partner_id, cflow_id=f.cflow_ref, case_id=case,
                      category="authority", reason=reason.strip(), status="requested"))
    db.commit()


def pending_waiver(db: Session, f: Facts, case: str) -> CertWaiver:
    w = waivers_of(db, f).get(case)
    if w is None or w.status != "requested":
        raise Refused("Nothing to decide on this case")
    return w


async def decide_waiver(db: Session, w: CertWaiver, decision: str, username: str, *,
                        conditions: str | None = None, valid_until: str | None = None) -> None:
    """Grant or reject a requested waiver and tell the partner (cert_waiver_decision). The partner is
    told on the certification transport, not the change channel: it is a certification-protocol message."""
    from app.a2a_common import protocol as _proto
    from app.models.phase_c import PartnerAgent
    from app.services.a2a_client import send_task_to_partner
    if w.status != "requested":
        raise Refused(f"Waiver already {w.status}")
    if decision not in ("granted", "rejected"):
        raise Refused("decision must be granted|rejected")
    w.status, w.conditions, w.valid_until = decision, conditions, valid_until
    w.decided_by, w.decided_at = username, datetime.now(timezone.utc)
    db.commit()
    partner = db.get(PartnerAgent, w.partner_id)
    if partner:
        await send_task_to_partner(
            partner=partner, task_type=_proto.A2ATaskType.CERT_WAIVER_DECISION,
            payload={"case_id": w.case_id, "decision": decision, "conditions": conditions, "valid_until": valid_until},
            db=db, change_request_id=w.change_request_id, cflow_id=w.cflow_id)


# ── Transactions and reports (read from the same case rows) ────────────────

RAN = ("passed", "failed", "waived")


def txns(rows: list[dict], f: dict) -> list[dict]:
    """The round's cases that ran, newest first, in the transactions table's shape."""
    q = str(f.get("q") or "").strip().lower()
    out = [r for r in rows if r["status"] in RAN and (not f.get("status") or r["status"] == f["status"])
           and (not q or q in r["name"].lower() or q == (r["txnId"] or "").lower() or q == (r["rrn"] or "").lower())]
    out.sort(key=lambda r: r["ranAt"] or "", reverse=True)
    keys = ("name", "pack", "group", "apiName", "txnId", "rrn", "ranAt", "status", "expectedRc", "actualRc")
    return [{k: r[k] for k in keys} for r in out]


def reports(db: Session, f: Facts) -> dict:
    """One report per pack and round that has an attempt; final once every case passed or is an exception."""
    by_round = {n: case_rows(db, f, n) for n in (1, 2)}
    sizes: dict[str, int] = {}
    for rows in by_round.values():
        for pk in packs_of(rows):
            sizes[pk["name"]] = max(sizes.get(pk["name"], 0), pk["total"])
    out = []
    for name, size in sizes.items():   # every pack in both rounds: the table has a cell for each
        for n, rows in by_round.items():
            pk = next((x for x in packs_of(rows) if x["name"] == name), None)
            if pk is None:
                out.append({"pack": name, "round": n, "total": size, "done": 0, "failed": 0, "state": "not_run"})
                continue
            done = pk["passed"] + pk["waived"]
            ran = sum(1 for r in rows if r["pack"] == name and r["status"] in RAN)
            out.append({"pack": name, "round": n, "total": pk["total"], "done": done, "failed": pk["failed"],
                        "state": "final" if done == pk["total"] else "interim" if ran else "not_run"})
    signed = f.status in ("ready_for_production", "in_production")
    return {"reports": out, "signoff": {"ready": f.status == "certified" and not f.blocked_reason,
                                        "blocked": f.status == "certified" and bool(f.blocked_reason),
                                        "sentAt": _iso(f.signed_off_at) if signed else None}}


def report(db: Session, f: Facts, kind: str, pack: str, round_n: int) -> dict:
    rows = [r for r in case_rows(db, f, round_n) if r["pack"] == pack]
    if not rows:
        raise LookupError("No report for that pack and round")
    summary = {"total": len(rows), "passed": 0, "failed": 0, "waived": 0, "pending": 0, "running": 0, "unreported": 0}
    for r in rows:
        summary[r["status"]] += 1
    results = {x.id: x for x in db.scalars(select(CertTestResult).where(CertTestResult.id.in_([r["id"] for r in rows])))}
    logged = 0
    cases = []
    for k, r in enumerate(rows):
        log = None
        if kind == "review" and r["status"] in RAN and logged < 25:
            logged += 1
            res = results[r["id"]]
            log = {"legs": [{"name": "Recorded outcome", "request": _dump(res.expected_response), "requestAck": "",
                             "response": _dump(res.actual_response), "responseAck": ""}]}
        w = r["waiver"] or {}
        cases.append({"sl": k + 1, "tc": r["name"], "group": r["group"], "apiName": r["apiName"], "apiType": None,
                      "description": None, "txnId": r["txnId"], "rrn": r["rrn"], "status": r["status"],
                      "ranAt": r["ranAt"], "remark": f"Accepted exception: {w.get('reason')}" if w.get("status") == "approved" else "",
                      "log": log})
    from app.services.cert_console_partners import partner_type_of
    return {
        "kind": kind, "pack": pack, "round": {"n": round_n, "label": "Round 1 · Offline" if round_n == 1 else "Round 2 · Online"},
        "bank": {"name": f.partner_name, "orgId": f.org_id, "handle": f.org_id,
                 "type": {"psp": "Provider", "tpap": "App provider"}.get(partner_type_of(f.partner_types), "Direct Member")},
        "cert": {"cflowId": f.id, "crTitle": f.cr_title}, "generatedAt": datetime.now(timezone.utc).isoformat(),
        "final": summary["passed"] + summary["waived"] == summary["total"], "summary": summary, "cases": cases,
        "logsTruncated": kind == "review" and sum(1 for r in rows if r["status"] in RAN) > 25,
    }
