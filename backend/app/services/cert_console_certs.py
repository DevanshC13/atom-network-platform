# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT
"""Certification read model for the console (``/api/cert-console/certs*``, ``/banks*``, ``/crs/*``).

Shapes follow ``frontend/src/pages/Certification/Console/common/mock/previewApi.js``. Two layers:

* ``load_facts`` — bulk queries → one ``Facts`` per (change, partner) assignment.
* pure mappers (``step_of``, ``attention_kinds``, ``cert_summary`` …) — Facts → the mock's shape.

Attempts are ``cert_runs`` rows: attempt N is ``run_number`` N. A run against the partner's real
application (either side's mode = ``application``) is Round 2; a simulator run is Round 1.

A certification's id is ``{change_id}:{partner_id}`` — the conversation id. It exists before the
first run, unlike ``cert_runs.cflow_id``, which is shown as a reference only.

Not covered yet: test cases, triage decisions, waiver decisions, reports and activity. Where the backend has no value a field gets a neutral one
(0 / null / empty), never a made-up one.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.change_request import ChangeRequest
from app.models.phase_c import (
    A2AMessage, AssignmentStatusHistory, CertFlowState, CertRun, CertTestResult, CertTriage, CertWaiver,
    ChangePartnerAssignment, NegotiationMessage, NegotiationRole, NegotiationThread, PartnerAgent, ThreadStatus,
)
from app.models.user import User
from app.services.cert_console_partners import page_of, partner_type_of

STATUSES = [
    "assigned", "received", "accepted", "applied", "tested",
    "ready_for_certification", "certifying", "certified",
    "ready_for_production", "in_production", "withdrawn",
]
STAGE = {
    "assigned": "prep", "received": "prep", "accepted": "prep", "applied": "prep", "tested": "prep",
    "ready_for_certification": "ready", "certifying": "testing", "certified": "certified",
    "ready_for_production": "signed", "in_production": "live", "withdrawn": "withdrawn",
}
TERMINAL = {"in_production", "withdrawn"}
SIGNED = {"ready_for_production", "in_production"}
CERT_STARTED = {"ready_for_certification", "certifying", "certified", "ready_for_production", "in_production"}
STALLED_AFTER = timedelta(days=7)
_FAILED = ("fail", "error")

# The automated chain of this platform's certification: (key, label, what proves it).
FLOW_STEPS = [
    ("ready", "Partner declared ready", "cert_readiness_declaration"),
    ("started", "Attempt started", "cert_runs"),
    ("running", "Cases running", "run"),
    ("results", "Results recorded", "cert_test_results"),
    ("signed_off", "Signed off", "cert_completion_signoff"),
]
LANES = {-1: "preparing", 0: "ready", 1: "ready", 2: "running", 3: "review", 4: "signoff"}


def cert_id(change_id: str, partner_id: str) -> str:
    return f"{change_id}:{partner_id}"


def split_cert_id(cid: str) -> tuple[str, str]:
    change_id, _, partner_id = (cid or "").partition(":")
    return change_id, partner_id


def _iso(d: datetime | None) -> str | None:
    if d is None:
        return None
    return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).isoformat()


def _aware(d: datetime) -> datetime:
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _sval(v) -> str:
    return v.value if hasattr(v, "value") else str(v)


def _norm(s) -> str:
    return str(s or "").lower()


def round_of(run: CertRun) -> int:
    return 2 if "application" in (run.authority_mode, run.partner_mode) else 1


def empty_counts(total: int = 0) -> dict:
    return {"total": total, "passed": 0, "failed": 0, "waived": 0, "pending": total, "running": 0, "unreported": 0}


@dataclass
class Facts:
    """Everything the mappers need about one (change, partner) assignment."""
    cr_id: str
    cr_title: str
    cr_released_at: datetime | None
    partner_id: str
    partner_name: str
    org_id: str
    partner_types: list[str]
    status: str
    assigned_at: datetime | None
    state_since: datetime | None
    last_activity_at: datetime | None
    blocked_reason: str | None = None
    tasks: dict = field(default_factory=dict)       # (direction, task_type) -> last seen at
    runs: list = field(default_factory=list)        # CertRun, newest first
    waived_cases: set = field(default_factory=set)  # granted waivers (case ids)
    failed_cases: dict = field(default_factory=dict)  # run id -> failed case ids
    triage_open: int = 0
    pending_po: int = 0
    negotiating: bool = False
    unread: bool = False
    open_questions: int = 0
    signed_off_at: datetime | None = None
    halted_reason: str | None = None
    cflow_ref: str | None = None

    @property
    def id(self) -> str:
        return cert_id(self.cr_id, self.partner_id)

    @property
    def latest(self) -> CertRun | None:
        return self.runs[0] if self.runs else None

    @property
    def attempt(self) -> int:
        return self.latest.run_number if self.latest else 0

    @property
    def round(self) -> int:
        return round_of(self.latest) if self.latest else 1

    def counts_of(self, run: CertRun | None) -> dict:
        if run is None:
            return empty_counts()
        total, passed, failed = run.total or 0, run.passed or 0, run.failed or 0
        waived = len(set(self.failed_cases.get(run.id, ())) & self.waived_cases)
        rest = max(0, total - passed - failed)
        running = _sval(run.status) == "running"
        # On a finished run the rest were never reported (skip / error), not still to come.
        return {"total": total, "passed": passed, "failed": failed - waived, "waived": waived,
                "pending": 0, "running": rest if running else 0, "unreported": 0 if running else rest}

    @property
    def counts(self) -> dict:
        return self.counts_of(self.latest)

    def rounds(self) -> dict:
        out = {"1": empty_counts(), "2": empty_counts()}
        for n in ("2", "1"):
            run = next((r for r in self.runs if str(round_of(r)) == n), None)
            if run is not None:
                out[n] = self.counts_of(run)
        return out


# ── Pure mappers ────────────────────────────────────────────────────────────

def step_of(f: Facts) -> int:
    """Index of the current step in FLOW_STEPS (UI ``c.step``): -1 = the partner is still
    preparing; len(FLOW_STEPS) = every step done."""
    if f.status in SIGNED or f.signed_off_at:
        return len(FLOW_STEPS)
    run = f.latest
    if run is None:
        return 1 if f.status in CERT_STARTED else -1
    if _sval(run.status) == "running":
        return 2
    return 4 if f.status == "certified" else 3


def lane_of(step: int, status: str) -> str:
    if status == "withdrawn":
        return "withdrawn"
    return LANES.get(step, "live")


def is_stalled(f: Facts, now: datetime) -> bool:
    if f.status in TERMINAL or f.status in SIGNED or f.status == "certified" or f.blocked_reason:
        return False
    last = max((_aware(d) for d in (f.state_since, f.last_activity_at) if d), default=None)
    return last is not None and now - last > STALLED_AFTER


def attention_kinds(f: Facts, now: datetime) -> list[tuple[str, int]]:
    k: list[tuple[str, int]] = []
    if f.triage_open:
        k.append(("failure_check", f.triage_open))
    if f.pending_po:
        k.append(("waiver_po", f.pending_po))
    if f.unread or f.open_questions:
        k.append(("bank_reply", max(1, f.open_questions)))
    if f.blocked_reason:
        k.append(("blocked", 1))
    if is_stalled(f, now) or f.halted_reason:
        k.append(("stalled", 1))
    if f.status == "certified" and not f.blocked_reason:
        k.append(("signoff_ready", 1))
    return k


def severity(f: Facts, now: datetime) -> int:
    failed = f.counts["failed"]
    return ((1000 if f.blocked_reason else 0) + (500 + min(failed, 99) if failed else 0)
            + (200 if is_stalled(f, now) or f.halted_reason else 0) + (100 if f.triage_open else 0)
            + f.pending_po * 10)


def flags_of(f: Facts, now: datetime) -> list[str]:
    out = []
    if f.blocked_reason:
        out.append("blocked")
    if f.negotiating:
        out.append("negotiating")
    if f.triage_open:
        out.append("triage_pending")
    if is_stalled(f, now) or f.halted_reason:
        out.append("stalled")
    return out


def bank_fields(f: Facts) -> dict:
    t = partner_type_of(f.partner_types)
    return {"bankId": f.partner_id, "bank": f.partner_name, "orgId": f.org_id, "handle": None,
            "kind": "bank" if t == "bank" else "psp", "roles": list(f.partner_types)}


def cert_summary(f: Facts, now: datetime) -> dict:
    step = step_of(f)
    return {
        "cflowId": f.id, "cflowRef": f.cflow_ref,
        "crId": f.cr_id, "crTitle": f.cr_title,
        **bank_fields(f),
        "status": f.status, "flags": flags_of(f, now), "blockedReason": f.blocked_reason,
        "step": step, "lane": lane_of(step, f.status),
        "attempt": f.attempt, "round": f.round, "counts": f.counts, "rounds": f.rounds(),
        "triageOpen": f.triage_open, "pendingPo": f.pending_po, "pendingRisk": 0,
        "configPending": False, "unread": f.unread,
        "attention": [{"kind": k, "n": n} for k, n in attention_kinds(f, now)],
        "assignedAt": _iso(f.assigned_at), "stateSince": _iso(f.state_since),
        "lastActivityAt": _iso(f.last_activity_at), "signedOffAt": _iso(f.signed_off_at),
        "severity": severity(f, now),
    }


ATTN_TEXT = {
    "failure_check": lambda f: f"{f.triage_open} failed case{'s' if f.triage_open != 1 else ''} — confirm the AI check",
    "waiver_po": lambda f: f"{f.pending_po} exception request{'s' if f.pending_po != 1 else ''} waiting for a decision",
    "bank_reply": lambda f: (f"{f.open_questions} partner message{'s' if f.open_questions != 1 else ''} waiting for a reply"
                            if f.open_questions else "The partner wrote and is waiting for a reply"),
    "blocked": lambda f: f.blocked_reason or "Blocked",
    "stalled": lambda f: (f"The automatic re-run loop stopped: {f.halted_reason}" if f.halted_reason
                          else f"No progress since {max(d for d in (f.state_since, f.last_activity_at) if d):%d/%m/%Y}"
                          if f.state_since else "No progress"),
    "signoff_ready": lambda f: "Every case passed or is an accepted exception — send sign-off",
}


# ── Loading ─────────────────────────────────────────────────────────────────

def load_facts(db: Session, visible: list[str] | None, *, change_id: str | None = None,
               partner_id: str | None = None) -> list[Facts]:
    """``visible`` limits the changes (None = every change, for an admin)."""
    q = select(ChangePartnerAssignment)
    if visible is not None:
        q = q.where(ChangePartnerAssignment.change_request_id.in_(visible or [""]))
    if change_id:
        q = q.where(ChangePartnerAssignment.change_request_id == change_id)
    if partner_id:
        q = q.where(ChangePartnerAssignment.partner_id == partner_id)
    assignments = db.scalars(q).all()
    if not assignments:
        return []
    cr_ids = {a.change_request_id for a in assignments}
    p_ids = {a.partner_id for a in assignments}
    crs = {c.id: c for c in db.scalars(select(ChangeRequest).where(ChangeRequest.id.in_(cr_ids)))}
    partners = {p.id: p for p in db.scalars(select(PartnerAgent).where(PartnerAgent.id.in_(p_ids)))}

    since: dict[str, datetime] = {}
    signed: dict[str, datetime] = {}
    for h in db.scalars(select(AssignmentStatusHistory).where(
            AssignmentStatusHistory.assignment_id.in_([a.id for a in assignments]))):
        if h.assignment_id not in since or h.created_at > since[h.assignment_id]:
            since[h.assignment_id] = h.created_at
        if h.to_status == "ready_for_production":
            signed[h.assignment_id] = h.created_at

    tasks: dict[tuple, dict] = defaultdict(dict)
    last_msg: dict[tuple, datetime] = {}
    for cid, pid, direction, task_type, at in db.execute(
        select(A2AMessage.change_request_id, A2AMessage.partner_id, A2AMessage.direction,
               A2AMessage.task_type, func.max(A2AMessage.created_at))
        .where(A2AMessage.change_request_id.in_(cr_ids), A2AMessage.partner_id.in_(p_ids))
        .group_by(A2AMessage.change_request_id, A2AMessage.partner_id, A2AMessage.direction, A2AMessage.task_type)
    ):
        key = (cid, pid)
        tasks[key][(_sval(direction), task_type)] = at
        if task_type != "echo" and (key not in last_msg or at > last_msg[key]):
            last_msg[key] = at

    runs: dict[tuple, list] = defaultdict(list)
    for r in db.scalars(select(CertRun).where(CertRun.change_request_id.in_(cr_ids), CertRun.partner_id.in_(p_ids))
                        .order_by(CertRun.run_number.desc(), CertRun.started_at.desc())):
        runs[(r.change_request_id, r.partner_id)].append(r)
    run_key = {r.id: k for k, rs in runs.items() for r in rs}
    latest_ids = {rs[0].id for rs in runs.values()}

    failed_cases: dict[str, list] = defaultdict(list)
    triage_open: dict[tuple, int] = defaultdict(int)
    if run_key:
        for run_id, case_id, triage_id, final in db.execute(
            select(CertTestResult.cert_run_id, CertTestResult.test_case_id, CertTriage.id, CertTriage.final_verdict)
            .outerjoin(CertTriage, CertTriage.cert_test_result_id == CertTestResult.id)
            .where(CertTestResult.cert_run_id.in_(list(run_key)), CertTestResult.status.in_(_FAILED))
        ):
            failed_cases[run_id].append(case_id)
            if run_id in latest_ids and triage_id and not final:
                triage_open[run_key[run_id]] += 1

    waived: dict[tuple, set] = defaultdict(set)
    requested: dict[tuple, int] = defaultdict(int)
    for w in db.scalars(select(CertWaiver).where(CertWaiver.change_request_id.in_(cr_ids),
                                                 CertWaiver.partner_id.in_(p_ids))):
        if w.status == "granted":
            waived[(w.change_request_id, w.partner_id)].add(w.case_id)
        elif w.status == "requested":
            requested[(w.change_request_id, w.partner_id)] += 1

    halted = {(s.change_request_id, s.partner_id): s.halted_reason for s in db.scalars(select(CertFlowState).where(
        CertFlowState.change_request_id.in_(cr_ids), CertFlowState.partner_id.in_(p_ids)))}

    negotiating: set[tuple] = set()
    unread: set[tuple] = set()
    threads = db.scalars(select(NegotiationThread).where(
        NegotiationThread.change_request_id.in_(cr_ids), NegotiationThread.partner_id.in_(p_ids),
        NegotiationThread.status == ThreadStatus.OPEN)).all()
    if threads:
        last_role: dict[str, tuple] = {}
        for m in db.scalars(select(NegotiationMessage).where(
                NegotiationMessage.thread_id.in_([t.id for t in threads]),
                NegotiationMessage.role != NegotiationRole.AI_DRAFT)):
            if m.thread_id not in last_role or m.created_at > last_role[m.thread_id][0]:
                last_role[m.thread_id] = (m.created_at, _sval(m.role))
        for t in threads:
            key = (t.change_request_id, t.partner_id)
            negotiating.add(key)
            if last_role.get(t.id, (None, None))[1] == NegotiationRole.PARTNER.value:
                unread.add(key)

    from app.services.cert_console_rollout import _UNANSWERED
    questions: dict[tuple, int] = {(cid, pid): n for cid, pid, n in db.execute(
        select(A2AMessage.change_request_id, A2AMessage.partner_id, func.count())
        .where(A2AMessage.change_request_id.in_(cr_ids), A2AMessage.partner_id.in_(p_ids),
               A2AMessage.direction == "inbound", A2AMessage.task_type.in_(["query", "cert_query"]),
               A2AMessage.status.in_(_UNANSWERED))
        .group_by(A2AMessage.change_request_id, A2AMessage.partner_id))}

    out: list[Facts] = []
    for a in assignments:
        cr, p = crs.get(a.change_request_id), partners.get(a.partner_id)
        if not cr or not p:
            continue
        key = (a.change_request_id, a.partner_id)
        mine = runs.get(key, [])
        st_since = since.get(a.id) or a.assigned_at
        types = p.partner_type if isinstance(p.partner_type, list) else [p.partner_type] if p.partner_type else []
        out.append(Facts(
            cr_id=cr.id, cr_title=cr.title or "Untitled change", cr_released_at=cr.created_at,
            partner_id=p.id, partner_name=p.name,
            # Explorer links key a partner by org id; one with none registered is keyed by its id.
            org_id=p.cert_agent_partner_id or p.id, partner_types=list(types),
            status=_sval(a.status), assigned_at=a.assigned_at, state_since=st_since,
            last_activity_at=max([_aware(d) for d in (last_msg.get(key), st_since,
                                  mine[0].completed_at if mine else None, mine[0].started_at if mine else None)
                                  if d is not None], default=None),
            blocked_reason=(a.blocked_reason or "Blocked") if a.blocked_at else None,
            tasks=tasks.get(key, {}), runs=mine, waived_cases=waived.get(key, set()),
            failed_cases={r.id: failed_cases.get(r.id, []) for r in mine},
            triage_open=triage_open.get(key, 0), pending_po=requested.get(key, 0),
            negotiating=key in negotiating, unread=key in unread, open_questions=questions.get(key, 0),
            signed_off_at=next((r.completion_signed_off_at for r in mine if r.completion_signed_off_at), None)
            or signed.get(a.id),
            halted_reason=halted.get(key), cflow_ref=next((r.cflow_id for r in mine if r.cflow_id), None),
        ))
    return out


# ── Cert detail ─────────────────────────────────────────────────────────────

def flow_of(f: Facts) -> list[dict]:
    step = step_of(f)
    run = f.latest
    when = {0: f.tasks.get(("inbound", "cert_readiness_declaration")),
            1: run.started_at if run else None, 2: run.completed_at if run else None,
            3: run.completed_at if run else None, 4: f.signed_off_at}
    out = []
    for i, (key, label, tech) in enumerate(FLOW_STEPS):
        state = ("todo" if step < 0 or i > step else "done" if i < step
                 else "stopped" if f.status == "withdrawn" else "current")
        out.append({"key": key, "label": label, "tech": tech, "state": state,
                    "at": _iso(when.get(i)) if state == "done" else None,
                    "actor": ("Partner" if i == 0 else "Atom") if state == "done" else None})
    return out


def next_step_text(f: Facts) -> str:
    if f.blocked_reason:
        return "Nothing runs while it is blocked. Resolve the blocker in the conversation with the partner."
    if f.halted_reason:
        return f"The automatic re-run loop stopped: {f.halted_reason}. Start another attempt when it is fixed."
    lane = lane_of(step_of(f), f.status)
    c = f.counts
    return {
        "preparing": "The partner is still building the change. Certification starts once they declare ready.",
        "ready": ("The partner is ready. Start the certification to run the first attempt." if not f.attempt
                  else f"Ready for attempt {f.attempt + 1}."),
        "running": f"Attempt {f.attempt} is running. Results come in as the cases complete.",
        "review": (f"Attempt {f.attempt} finished with {c['failed']} failed case{'s' if c['failed'] != 1 else ''}. "
                   "Start another attempt once the partner has fixed them." if c["failed"]
                   else f"Attempt {f.attempt} finished with {c['unreported']} case{'s' if c['unreported'] != 1 else ''} "
                   "the partner never reported. Start another attempt to run them again." if c["unreported"]
                   else f"Attempt {f.attempt} finished with every case passed or excepted."),
        "signoff": "Every case passed or is an accepted exception. Ready to send sign-off.",
        "live": "Live in production." if f.status == "in_production" else "Signed off. Waiting to go live.",
    }.get(lane, "Withdrawn from this change.")


def history(db: Session, f: Facts) -> list[dict]:
    a = db.scalar(select(ChangePartnerAssignment).where(
        ChangePartnerAssignment.change_request_id == f.cr_id, ChangePartnerAssignment.partner_id == f.partner_id))
    if not a:
        return []
    out = [{"status": "assigned", "at": _iso(a.assigned_at), "actor": "Authority"}]
    for h in db.scalars(select(AssignmentStatusHistory).where(AssignmentStatusHistory.assignment_id == a.id)
                        .order_by(AssignmentStatusHistory.created_at.asc())):
        if h.to_status == "assigned":
            continue
        out.append({"status": h.to_status, "at": _iso(h.created_at),
                    "actor": "Partner" if h.actor_partner_id else "Authority" if h.actor_user_id else "Atom"})
    return out


def runs_of(db: Session, f: Facts) -> list[dict]:
    """Every attempt, newest first, with who started it and why."""
    ids = {r.started_by_user_id for r in f.runs if r.started_by_user_id}
    names = {u.id: (u.full_name or u.username) for u in db.scalars(select(User).where(User.id.in_(ids)))} if ids else {}
    out = []
    for r in f.runs:
        c = f.counts_of(r)
        by = (names.get(r.started_by_user_id, "Authority") if r.started_by_user_id
              else "Automatic re-run" if r.dispatched_by == "auto"
              else "Authority" if r.dispatched_by == "operator" else "Partner ready")
        out.append({"runNumber": r.run_number, "round": round_of(r), "startedAt": _iso(r.started_at),
                    "completedAt": _iso(r.completed_at), "status": "running" if _sval(r.status) == "running" else
                    "aborted" if _sval(r.status) == "aborted" else "completed",
                    "total": c["total"], "passed": c["passed"], "failed": c["failed"], "waived": c["waived"],
                    "unreported": c["unreported"], "startedBy": by, "reason": r.reason, "auto": r.dispatched_by == "auto"})
    return out


def get_cert(db: Session, f: Facts, now: datetime) -> dict:
    return {
        **cert_summary(f, now), "bankName": f.partner_name,
        "cr": {"id": f.cr_id, "title": f.cr_title, "releasedAt": _iso(f.cr_released_at)},
        "packs": [], "flow": flow_of(f), "history": history(db, f), "runs": runs_of(db, f),
        "config": None, "testDbRef": None, "nextStep": next_step_text(f),
    }


# ── Lists ───────────────────────────────────────────────────────────────────

def _matches(f: Facts, q: str) -> bool:
    return (not q or q in _norm(f.partner_name) or q in _norm(f.org_id) or q in _norm(f.cr_title)
            or _norm(f.id) == q or _norm(f.cflow_ref) == q)


def _exception(f: Facts, now: datetime) -> bool:
    return bool(f.blocked_reason or is_stalled(f, now) or f.halted_reason or f.counts["failed"] or f.triage_open)


def _neg_iso(s: str | None):
    """Sort key for 'newest first' on ISO strings."""
    return (0 if s else 1, tuple(-ord(c) for c in (s or "")))


CERT_SORTS = {
    "worst": lambda r: (-r["severity"], r["bank"]),
    "recent": lambda r: _neg_iso(r["lastActivityAt"]),
    "bank": lambda r: (r["bank"], r["crTitle"]),
    "progress": lambda r: (r["counts"]["passed"] + r["counts"]["waived"]) / max(1, r["counts"]["total"]),
    "oldest": lambda r: r["stateSince"] or "",
    "cr": lambda r: (r["crTitle"], r["bank"]),
    "status": lambda r: (STATUSES.index(r["status"]) if r["status"] in STATUSES else 99, r["bank"]),
    "actionable": lambda r: ("blocked" in r["flags"], -r["severity"], r["bank"]),
}


def _scoped(facts: list[Facts], f: dict) -> list[Facts]:
    return [x for x in facts if (not f.get("cr") or x.cr_id == f["cr"]) and (not f.get("bank") or x.partner_id == f["bank"])
            and (not f.get("round") or int(f["round"]) == x.round)]


def filter_certs(facts: list[Facts], f: dict, now: datetime) -> list[dict]:
    q = _norm(f.get("q")).strip()
    statuses = f["status"].split(",") if f.get("status") else None
    stages = f["stage"].split(",") if f.get("stage") else None
    rows = [x for x in _scoped(facts, f)
            if _matches(x, q) and (not statuses or x.status in statuses) and (not stages or STAGE.get(x.status) in stages)
            and (not f.get("lane") or lane_of(step_of(x), x.status) == f["lane"])]
    if f.get("exceptionsOnly"):
        rows = [x for x in rows if _exception(x, now)]
    flag = f.get("flag")
    if flag:
        rows = [x for x in rows if (flag == "blocked" and x.blocked_reason)
                or (flag == "stalled" and (is_stalled(x, now) or x.halted_reason))
                or (flag == "triage_pending" and x.triage_open) or (flag == "negotiating" and x.negotiating)
                or (flag == "failing" and x.counts["failed"])]
    attn = f.get("attention")
    if attn:
        kinds = None if attn == "any" or attn.startswith("role:") else [attn]
        rows = [x for x in rows if any(not kinds or k in kinds for k, _ in attention_kinds(x, now))]
    items = sorted((cert_summary(x, now) for x in rows), key=CERT_SORTS.get(f.get("sort") or "recent", CERT_SORTS["recent"]))
    return list(reversed(items)) if f.get("desc") else items


def list_attention(facts: list[Facts], f: dict, now: datetime) -> dict:
    statuses = f["status"].split(",") if f.get("status") else None
    rows = []
    for x in _scoped(facts, f):
        if (statuses and x.status not in statuses) or (f.get("exceptionsOnly") and not _exception(x, now)):
            continue
        for kind, n in attention_kinds(x, now):
            rows.append({
                "id": f"{x.id}:{kind}", "kind": kind, "n": n, "cflowId": x.id,
                "bankId": x.partner_id, "bank": x.partner_name, "orgId": x.org_id,
                "crId": x.cr_id, "crTitle": x.cr_title, "text": ATTN_TEXT[kind](x),
                "since": _iso(x.last_activity_at if kind == "bank_reply" else x.state_since) or "", "status": x.status,
            })
    counts: dict[str, int] = defaultdict(int)
    for r in rows:
        counts[r["kind"]] += 1
    if f.get("kind"):
        rows = [r for r in rows if r["kind"] == f["kind"]]
    rows.sort(key=lambda r: r["since"])
    return {**page_of(rows, f.get("page"), f.get("pageSize") or 50), "counts": dict(counts)}


def status_board(facts: list[Facts], f: dict, now: datetime) -> dict:
    rows = _scoped(facts, f)
    if f.get("exceptionsOnly"):
        rows = [x for x in rows if _exception(x, now)]
    tiles = {s: {"status": s, "count": 0, "aging": [0, 0, 0, 0], "blocked": 0, "failing": 0, "stalled": 0, "aiCheck": 0}
             for s in STATUSES}
    for x in rows:
        t = tiles.get(x.status)
        if not t:
            continue
        t["count"] += 1
        days = (now - _aware(x.state_since or now)).total_seconds() / 86400
        t["aging"][0 if days < 1 else 1 if days < 3 else 2 if days < 7 else 3] += 1
        t["blocked"] += bool(x.blocked_reason)
        t["failing"] += bool(x.counts["failed"])
        t["stalled"] += bool(is_stalled(x, now) or x.halted_reason)
        t["aiCheck"] += bool(x.triage_open)
    return {"total": len(rows), "tiles": list(tiles.values())}


# ── Banks and changes ───────────────────────────────────────────────────────

def bank_rows(db: Session, facts: list[Facts], now: datetime, *, master: bool = True) -> list[dict]:
    """Every partner in the master, or (``master=False``) only those on the caller's changes."""
    by: dict[str, list[Facts]] = defaultdict(list)
    for x in facts:
        by[x.partner_id].append(x)
    out = []
    q = select(PartnerAgent) if master else select(PartnerAgent).where(PartnerAgent.id.in_(list(by) or [""]))
    for p in db.scalars(q):
        types = p.partner_type if isinstance(p.partner_type, list) else [p.partner_type] if p.partner_type else []
        if "cert_engine" in types:
            continue
        mine = by.get(p.id, [])
        t = partner_type_of(types)
        last = max((x.last_activity_at for x in mine if x.last_activity_at), default=None)
        out.append({
            "id": p.id, "name": p.name, "orgId": p.cert_agent_partner_id or p.id, "handle": None,
            "kind": "bank" if t == "bank" else "psp", "type": t, "roles": list(types),
            "certs": len(mine), "activeCerts": sum(x.status not in TERMINAL for x in mine),
            "attention": sum(len(attention_kinds(x, now)) for x in mine),
            "blocked": sum(bool(x.blocked_reason) for x in mine),
            "lastActivityAt": _iso(last), "crIds": [x.cr_id for x in mine],
        })
    return out


BANK_SORTS = {
    "name": lambda r: r["name"],
    "changes": lambda r: (-r["certs"], r["name"]),
    "attention": lambda r: (-(r["attention"] + r["blocked"]), _neg_iso(r["lastActivityAt"]), r["name"]),
    "recent": lambda r: (_neg_iso(r["lastActivityAt"]), r["name"]),
}


def filter_banks(rows: list[dict], f: dict) -> list[dict]:
    q = _norm(f.get("q")).strip()
    rows = [b for b in rows if not q or q in _norm(b["name"]) or q in _norm(b["orgId"])]
    if f.get("type"):
        rows = [b for b in rows if b["type"] == f["type"]]
    if f.get("on") == "yes":
        rows = [b for b in rows if b["certs"] > 0]
    if f.get("on") == "no":
        rows = [b for b in rows if b["certs"] == 0]
    if f.get("cr"):
        rows = [b for b in rows if f["cr"] in b["crIds"]]
    if f.get("notCr"):
        rows = [b for b in rows if f["notCr"] not in b["crIds"]]
    if f.get("needs"):
        rows = [b for b in rows if b["attention"] > 0]
    if f.get("blocked"):
        rows = [b for b in rows if b["blocked"] > 0]
    rows = sorted(rows, key=BANK_SORTS.get(f.get("sort") or "name", BANK_SORTS["name"]))
    if f.get("desc"):
        rows.reverse()
    return [{k: v for k, v in b.items() if k != "crIds"} for b in rows]


def cr_rollup(cr: ChangeRequest, facts: list[Facts], now: datetime) -> dict:
    rows = [x for x in facts if x.cr_id == cr.id]
    def stage(s: str) -> int:
        return sum(STAGE.get(x.status) == s for x in rows)

    last = max((x.last_activity_at for x in rows if x.last_activity_at), default=None)
    return {
        "id": cr.id, "title": cr.title or "Untitled change", "releasedAt": _iso(cr.created_at),
        "packs": [], "totalCases": 0, "banks": len(rows),
        "preparing": stage("prep"), "ready": stage("ready"), "testing": stage("testing"),
        "certified": stage("certified"), "signedOff": stage("signed"), "live": stage("live"),
        "withdrawn": stage("withdrawn"),
        "blocked": sum(bool(x.blocked_reason) for x in rows),
        "failing": sum(bool(x.counts["failed"]) for x in rows),
        "needsAttention": sum(bool(attention_kinds(x, now)) for x in rows),
        "lastActivityAt": _iso(last),
    }


# ── Starting an attempt ─────────────────────────────────────────────────────

class Refused(Exception):
    """The action is not allowed in the certification's current state (409)."""


def can_start(f: Facts) -> None:
    if f.status != "ready_for_certification":
        raise Refused("Certification starts once the partner has declared ready")
    if f.blocked_reason:
        raise Refused(f"Partner is blocked: {f.blocked_reason}")
    if f.latest is not None:
        raise Refused(f"Attempt {f.attempt} has already run — use Start attempt {f.attempt + 1}")


def can_rerun(f: Facts) -> None:
    if f.status == "withdrawn":
        raise Refused("The partner withdrew from this change")
    if not f.attempt:
        raise Refused("Nothing has run yet — start the certification instead")
    if _sval(f.latest.status) == "running":
        raise Refused(f"Attempt {f.attempt} is still running")
    c = f.counts
    if not (f.blocked_reason or c["failed"] > 0 or c["unreported"] > 0):
        raise Refused("A new attempt is only available when cases failed or went unreported, or it is blocked")


def readiness_payload(db: Session, change_id: str, partner_id: str) -> dict:
    """The partner's latest readiness declaration (role, test_data, test_data_per_case), so an attempt
    the console starts runs what the partner declared, as the automatic first attempt does."""
    msg = db.scalars(select(A2AMessage).where(
        A2AMessage.change_request_id == change_id, A2AMessage.partner_id == partner_id,
        A2AMessage.direction == "inbound", A2AMessage.task_type == "cert_readiness_declaration",
        A2AMessage.status == "completed").order_by(A2AMessage.created_at.desc())).first()
    if msg is None:
        return {}
    data = msg.payload if isinstance(msg.payload, dict) else {}  # an ORM load rehydrates a cold payload
    inner = data.get("payload") if isinstance(data.get("payload"), dict) else data
    return inner if isinstance(inner, dict) else {}
