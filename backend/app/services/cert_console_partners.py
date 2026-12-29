# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT
"""Partner rollout index, header, Partners tab, Dashboard needs and the Communicate partner
directory (``/api/cert-console/rollouts*``).

Shapes follow ``frontend/src/pages/Certification/Console/common/mock/rolloutApi.js``. The
negotiation itself (stage, ships, open items, decisions) is ``cert_console_rollout.Negotiation``;
this adds what only the partner assignments and the partner master can answer:

* on version  — the highest ``kit_version`` that reached each partner (outbound
                ``change_communication`` A2A messages); ``behind`` = below the change's version.
* responded   — the partner sent anything after the latest kit reached it, or has accepted.
* org id/type — ``partner_agents.cert_agent_partner_id`` / ``partner_type``.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.change_request import ChangeRequest, ChangeStatus
from app.models.phase_c import (
    ORIGINATOR_AUTHORITY, A2AMessage, ChangePartnerAssignment, CounterProposalStatus, PartnerAgent,
)
from app.services.cert_console_rollout import Negotiation, _iso, _kit_version, _sval

PRE_CERT = ["assigned", "received", "accepted", "applied", "tested"]
STAGE_LABEL = {
    "not_shipped": "Not shipped", "round_open": "Feedback window open",
    "round_closed": "Feedback window closed", "frozen": "Negotiation closed",
}
NEED_RANK = {"blocked": 0, "ship": 1, "decide": 2, "questions": 3, "send": 4}
_REACHED = ("delivered", "completed")


def page_of(rows: list, page=1, page_size=20) -> dict:
    p = max(1, int(page or 1))
    size = min(100, int(page_size or 20))
    return {"items": rows[(p - 1) * size: p * size], "total": len(rows), "page": p, "pageSize": size}


def _norm(s) -> str:
    return str(s or "").lower()


def partner_type_of(types) -> str:
    """bank | psp | tpap, the three groups the console filters on. Participant keys come from the
    domain pack, so anything not recognisably a provider or an app provider is shown as a bank."""
    t = " ".join(str(x).lower() for x in (types if isinstance(types, list) else [types] if types else []))
    if "tpap" in t:
        return "tpap"
    return "psp" if "psp" in t or "provider" in t else "bank"


class Partners:
    """name / org id / type / status for every partner, loaded once per request."""

    def __init__(self, db: Session):
        # A partner with no precert org id is keyed by its id, as in the certification views.
        self.by_id = {p.id: {"id": p.id, "name": p.name, "orgId": p.cert_agent_partner_id or p.id,
                             "type": partner_type_of(p.partner_type), "status": _sval(p.status),
                             "endpoint": bool(p.endpoint_url)}
                      for p in db.scalars(select(PartnerAgent))}

    def brief(self, pid: str) -> dict:
        p = self.by_id.get(pid) or {"name": "Unknown partner", "orgId": ""}
        return {"id": pid, "name": p["name"], "orgId": p["orgId"]}


def kit_eval_passed(db: Session, change_id: str) -> bool | None:
    """The kit's latest quality check (the advisory Product Kit → partners eval), or None if it never ran."""
    from app.models.eval_verdict import EvalVerdict
    from app.services.evaluation.checkpoints import CheckpointId
    v = db.scalars(select(EvalVerdict).where(
        EvalVerdict.change_request_id == change_id,
        EvalVerdict.checkpoint_id == CheckpointId.PRODUCT_KIT_TO_PHASE_C.value,
    ).order_by(EvalVerdict.created_at.desc())).first()
    return None if v is None else bool(v.passed)


def _on_version(msgs) -> dict[str, int]:
    out: dict[str, int] = {}
    for m in msgs:
        out[m.partner_id] = max(out.get(m.partner_id, 0), _kit_version(m.payload))
    return out


class Rollout(Negotiation):
    """One change's rollout: the negotiation plus its partner assignments."""

    def __init__(self, db: Session, cr: ChangeRequest, partners: Partners, now: datetime | None = None):
        super().__init__(db, cr)
        self.partners = partners
        self.now = now or datetime.now(timezone.utc)
        self.assignments = db.scalars(select(ChangePartnerAssignment).where(
            ChangePartnerAssignment.change_request_id == cr.id)).all()
        self.last_in: dict[str, datetime] = {}
        for pid, at in db.execute(select(A2AMessage.partner_id, A2AMessage.created_at).where(
                A2AMessage.change_request_id == cr.id, A2AMessage.direction == "inbound",
                A2AMessage.task_type != "echo")):
            if pid not in self.last_in or at > self.last_in[pid]:
                self.last_in[pid] = at

    def partner(self, pid: str) -> dict:
        return self.partners.brief(pid)

    def round_ends_at(self) -> datetime | None:
        ends = [r.deadline_at for r in self.rounds if r.status == "open" and r.deadline_at]
        if not ends:
            return None
        end = max(ends)
        return end if end.tzinfo else end.replace(tzinfo=timezone.utc)

    def rows(self) -> list[dict]:
        onv = _on_version(self.ships_msgs)
        received, last_ship = {}, {}
        for m in self.ships_msgs:
            received.setdefault(m.partner_id, m.created_at)
            last_ship[m.partner_id] = m.created_at
        asks = defaultdict(list)
        if self.stage() != "frozen":
            for cp in self.cps:
                if cp.status == CounterProposalStatus.OPEN and cp.originator != ORIGINATOR_AUTHORITY:
                    asks[cp.partner_id].append(cp.id)
        questions = defaultdict(list)
        for q in self.queries:
            questions[q.partner_id].append(q.id)
        blockers = defaultdict(int)
        for b in self.blockers:
            blockers[b.partner_id] += 1

        def after(a, b):
            if a is None or b is None:
                return False
            return (a if a.tzinfo else a.replace(tzinfo=timezone.utc)) > (b if b.tzinfo else b.replace(tzinfo=timezone.utc))

        out = []
        for a in self.assignments:
            pid, st = a.partner_id, _sval(a.status)
            p = self.partners.by_id.get(pid) or {"name": "Unknown partner", "orgId": "", "type": "bank"}
            ov = onv.get(pid)
            meta = a.acceptance_meta if isinstance(a.acceptance_meta, dict) else {}
            accepted = meta.get("accepted") if isinstance(meta.get("accepted"), dict) else {}
            out.append({
                "bankId": pid, "name": p["name"], "orgId": p["orgId"], "type": p["type"], "status": st,
                "onVersion": ov, "behind": ov is not None and ov < self.version,
                "responded": after(self.last_in.get(pid), last_ship.get(pid)) or st in ("accepted", "applied", "tested"),
                "requests": asks[pid], "questions": questions[pid],
                "openRequests": len(asks[pid]) + len(questions[pid]) + blockers[pid],
                "blocked": (a.blocked_reason or "Blocked") if a.blocked_at else None,
                "receivedAt": _iso(received.get(pid)), "kickoffAt": accepted.get("implementation_kickoff_date"),
                "updatedAt": _iso(self.last_in.get(pid) or a.assigned_at), "hasCert": True,
            })
        return out

    def summary(self) -> dict:
        from app.services.negotiation_extended import MAX_ROUNDS
        rows = self.rows()
        live = [r for r in rows if r["status"] != "withdrawn"]
        pre = [r for r in live if r["status"] in PRE_CERT]
        blocked = sum(bool(r["blocked"]) for r in pre)
        items = self.open_items()
        requests = sum(x["kind"] in ("shared", "single") for x in items)
        questions = sum(x["kind"] == "question" for x in items)
        stage = self.stage()
        pending = len(self.kit_changes()) if stage in ("round_open", "round_closed") else 0
        need = ({"kind": "blocked", "text": f"{blocked} blocked"} if blocked
                else {"kind": "ship", "text": f"Send v{self.version + 1}" if pending else "Send next version or continue"}
                if stage == "round_closed"
                else {"kind": "decide", "text": f"Decide {requests} request{'' if requests == 1 else 's'}"}
                if requests and stage != "frozen"
                else {"kind": "questions", "text": f"Answer {questions} partner message{'' if questions == 1 else 's'}"}
                if questions and stage != "frozen"
                else {"kind": "send", "text": "Send the kit"} if stage == "not_shipped" else None)
        ends = self.round_ends_at()
        ships = self.ships()
        return {
            "crId": self.cr.id, "title": self.cr.title or "Untitled change", "releasedAt": _iso(self.cr.created_at),
            "version": self.version, "stage": stage, "stageLabel": STAGE_LABEL[stage],
            "hoursLeft": max(0, round((ends - self.now).total_seconds() / 3600)) if ends else None,
            "evalPassed": kit_eval_passed(self.db, self.cr.id),
            "partners": len(live), "inRollout": len(pre), "inCertification": len(live) - len(pre),
            "blocked": blocked, "requests": requests, "questions": questions,
            "round": max((r.round_number for r in self.rounds), default=None), "maxRounds": MAX_ROUNDS,
            "behind": sum(bool(r["behind"]) for r in pre), "pending": pending,
            "need": need, "needsYou": bool(need), "lastShipAt": max((x["at"] for v in ships for x in v["sends"]), default=None),
        }

    def needs(self, s: dict | None = None) -> dict | None:
        s = s or self.summary()
        live = s["stage"] != "frozen"
        out = []
        if s["blocked"]:
            out.append({"kind": "blocked", "n": s["blocked"],
                        "text": f"{s['blocked']} partner{'' if s['blocked'] == 1 else 's'} blocked", "tab": "negotiation"})
        if live and s["requests"]:
            out.append({"kind": "decide", "n": s["requests"],
                        "text": f"{s['requests']} negotiation request{'' if s['requests'] == 1 else 's'} to decide",
                        "tab": "negotiation"})
        if live and s["questions"]:
            out.append({"kind": "questions", "n": s["questions"],
                        "text": f"{s['questions']} partner message{'' if s['questions'] == 1 else 's'} waiting for a reply",
                        "tab": "negotiation"})
        if s["stage"] == "round_closed":
            out.append({"kind": "ship", "n": 1, "text": "Feedback window closed — send the next version or continue", "tab": "kit"})
        if s["stage"] == "not_shipped" and s["partners"]:
            out.append({"kind": "send", "n": 1, "text": "Not sent to any partner yet", "tab": None})
        return {"crId": self.cr.id, "title": s["title"], "items": out} if out else None


# ── Entry points ────────────────────────────────────────────────────────────

def rollout_changes(db: Session, visible: list[str] | None) -> list[ChangeRequest]:
    """Changes Partner rollout lists: Phase A complete, or already assigned to a partner.
    ``visible`` limits them to the caller's own changes (None = every change, for an admin)."""
    assigned = select(ChangePartnerAssignment.change_request_id)
    q = select(ChangeRequest).where((ChangeRequest.status == ChangeStatus.COMPLETED) | ChangeRequest.id.in_(assigned))
    if visible is not None:
        q = q.where(ChangeRequest.id.in_(visible or [""]))
    return list(db.scalars(q))


def list_rollouts(db: Session, visible: list[str] | None, f: dict) -> dict:
    partners = Partners(db)
    rows = [Rollout(db, cr, partners).summary() for cr in rollout_changes(db, visible)]
    q = _norm(f.get("q")).strip()
    if q:
        rows = [s for s in rows if q in _norm(s["title"])]
    if f.get("stage"):
        rows = [s for s in rows if s["stage"] == f["stage"]]
    needs = {
        "blocked": lambda s: s["blocked"] > 0,
        "requests": lambda s: s["requests"] > 0 and s["stage"] != "frozen",
        "questions": lambda s: s["questions"] > 0 and s["stage"] != "frozen",
        "ship": lambda s: s["stage"] == "round_closed",
        "send": lambda s: s["stage"] == "not_shipped",
    }.get(f.get("needs") or "")
    if needs:
        rows = [s for s in rows if needs(s)]
    rank = {"not_shipped": 0, "round_closed": 1, "round_open": 2, "frozen": 3}
    rows.sort(key=lambda s: (NEED_RANK[s["need"]["kind"]] if s["need"] else 9, rank[s["stage"]],
                             -(s["blocked"] + s["requests"]), s["title"]))
    return page_of(rows, f.get("page"), f.get("pageSize") or 20)


def rollout_needs(db: Session, visible: list[str] | None, cr: str = "") -> dict:
    partners = Partners(db)
    rows = [n for c in rollout_changes(db, visible) if not cr or c.id == cr
            for n in [Rollout(db, c, partners).needs()] if n]
    rows.sort(key=lambda r: (NEED_RANK[r["items"][0]["kind"]], r["title"]))
    return {"rows": rows, "total": len(rows)}


def partners_page(r: Rollout, f: dict) -> dict:
    rows = [x for x in r.rows() if x["status"] in PRE_CERT]
    q = _norm(f.get("q")).strip()
    if q:
        rows = [x for x in rows if q in _norm(x["name"]) or q in _norm(x["orgId"])]
    st = f.get("status")
    if st == "behind":
        rows = [x for x in rows if x["behind"]]
    elif st == "blocked":
        rows = [x for x in rows if x["blocked"]]
    elif st == "requests":
        rows = [x for x in rows if x["openRequests"]]
    elif st:
        rows = [x for x in rows if x["status"] == st]
    rows.sort(key=lambda x: (-((4 if x["blocked"] else 0) + (2 if x["openRequests"] else 0) + (1 if x["behind"] else 0)),
                             PRE_CERT.index(x["status"]), x["name"]))
    return page_of(rows, f.get("page"), f.get("pageSize") or 20)


def what_changed(r: Rollout, version: int) -> str | None:
    """The send wizard's "what changed" line: the decisions a new version carries, or the summary
    an earlier version went out with."""
    if version > r.version:
        acc = r.kit_changes()
        return "; ".join(x["change"] for x in acc) + "." if acc else "No accepted changes — same content, new version."
    ship = next((s for s in r.ships() if s["version"] == version), None)
    return "; ".join(ship["changes"]) if ship and ship["changes"] else None


# ── Communicate › partner directory ─────────────────────────────────────────

def directory(db: Session, cr: ChangeRequest, partners: Partners, f: dict) -> list[dict]:
    rows = {a.partner_id: a for a in db.scalars(select(ChangePartnerAssignment).where(
        ChangePartnerAssignment.change_request_id == cr.id))}
    onv = _on_version(db.scalars(select(A2AMessage).where(
        A2AMessage.change_request_id == cr.id, A2AMessage.task_type == "change_communication",
        A2AMessage.direction == "outbound", A2AMessage.status.in_(_REACHED))))
    v = int(f.get("version") or cr.negotiation_version or 1)
    q = _norm(f.get("q")).strip()
    show = f.get("show") or "new"
    want = set(f.get("ids") or []) if show == "selected" else None
    from app.services.change_dispatch import kit_locked_partners
    locked = kit_locked_partners(db, cr.id)
    out = []
    for p in partners.by_id.values():
        if p["status"] != "active" or (f.get("type") and p["type"] != f["type"]):
            continue
        if q and q not in _norm(p["name"]) and q not in _norm(p["orgId"]):
            continue
        a = rows.get(p["id"])
        st = _sval(a.status) if a else None
        row = {**p, "assigned": bool(a) and st != "withdrawn", "withdrawn": st == "withdrawn",
               "onVersion": onv.get(p["id"]), "inCertification": p["id"] in locked}
        if want is not None:
            keep = p["id"] in want
        elif show == "new":
            keep = not row["assigned"] and not row["withdrawn"]
        elif show == "assigned":
            keep = row["assigned"]
        elif show == "behind":
            keep = row["assigned"] and row["onVersion"] != v
        else:
            keep = True
        if keep:
            out.append(row)
    out.sort(key=lambda x: x["name"])
    return out


def resolve_list(db: Session, cr: ChangeRequest, partners: Partners, tokens: list[str]) -> dict:
    """Communicate › "Paste a list": each token is an org id or an exact partner name, matched over
    the whole partner master, not a page of the directory."""
    assigned = {a.partner_id: _sval(a.status) for a in db.scalars(select(ChangePartnerAssignment).where(
        ChangePartnerAssignment.change_request_id == cr.id))}
    by_key: dict[str, dict] = {}
    for p in sorted(partners.by_id.values(), key=lambda p: p["status"] != "active"):  # an active match wins
        for k in (_norm(p["orgId"]).strip(), _norm(p["name"]).strip()):
            if k:
                by_key.setdefault(k, p)
    ids, excluded = [], []
    for t in tokens:
        t = str(t or "").strip()
        if not t:
            continue
        p = by_key.get(_norm(t))
        if not p:
            excluded.append({"id": f"nf:{t}", "name": t, "orgId": "", "reason": "Not found"})
        elif p["status"] != "active":
            excluded.append({"id": p["id"], "name": p["name"], "orgId": p["orgId"], "reason": "Inactive partner"})
        elif assigned.get(p["id"]) == "withdrawn":
            excluded.append({"id": p["id"], "name": p["name"], "orgId": p["orgId"], "reason": "Withdrew from this change"})
        elif p["id"] not in ids:
            ids.append(p["id"])
    return {"ids": ids, "excluded": excluded}


def selection_summary(db: Session, cr: ChangeRequest, partners: Partners, ids: list[str], version: int | None) -> dict:
    """Communicate › Send: fresh = not on this change yet; resend = already on it; already = already
    has exactly this version. Counted over every id, not one page."""
    rows = directory(db, cr, partners, {"show": "selected", "ids": ids, "version": version})
    v = int(version or cr.negotiation_version or 1)
    by_type = {"bank": 0, "psp": 0, "tpap": 0}
    fresh = already = 0
    for p in rows:
        by_type[p["type"]] = by_type.get(p["type"], 0) + 1
        if not p["assigned"] and not p["withdrawn"]:
            fresh += 1
        elif p["onVersion"] == v:
            already += 1
    return {"total": len(ids), "fresh": fresh, "resend": len(rows) - fresh, "already": already, "byType": by_type}

