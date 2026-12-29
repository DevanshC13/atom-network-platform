# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT
"""Negotiation read model for the certification console (``/api/cert-console/rollouts/{id}/…``).

Shapes follow ``frontend/src/pages/Certification/Console/common/mock/rolloutApi.js``
(``listRequests`` and ``getKitOverview``).

Sources, all existing tables:

* kit ships  — outbound ``change_communication`` A2A messages that reached the partner
               (``payload.payload.kit_version`` is the version).
* stage      — ``change_requests.negotiation_frozen_at`` / ``negotiation_round_states``.
* requests   — open partner ``counter_proposals`` (grouped by ``negotiation_clusters`` once
               the clusterer has run), unanswered partner queries, open ``blockers``.

Request keys carry what the decide call needs, so the frontend never looks anything up:
``cluster:<id>`` · ``cp:<partner>:<cp id>`` · ``question:<partner>:<channel>:<correlation>`` ·
``blocker:<partner>:<blocker id>``.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.change_request import ChangeRequest
from app.models.user import User
from app.models.phase_c import (
    ORIGINATOR_AUTHORITY, A2AMessage, Blocker, BlockerStatus, CounterProposal,
    CounterProposalStatus, NegotiationCluster, NegotiationClusterMember,
    NegotiationMessage, NegotiationRoundState, PartnerAgent,
)

_UNANSWERED = ("submitted", "working")
_REACHED = ("delivered", "completed")
# Dispositions the classifier settled on its own. ``escalated_to_pm`` is the opposite: a person decides.
_AUTO = ("auto_accepted", "auto_rejected")
_DECIDED = {"accepted": "accept", "rejected": "reject", "countered_back": "modify"}
_PARTNER_ANSWER = {"open": "waiting", "accepted": "agreed", "rejected": "declined"}


def _iso(d: datetime | None) -> str | None:
    if d is None:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.isoformat()


def _sval(v) -> str:
    return v.value if hasattr(v, "value") else str(v)


def _inner(payload) -> dict:
    p = payload or {}
    return p["payload"] if isinstance(p.get("payload"), dict) else p


def _kit_version(payload) -> int:
    try:
        return int(_inner(payload).get("kit_version") or 1)
    except (TypeError, ValueError):
        return 1


def _kit_items(inner: dict) -> int:
    kit = inner.get("product_kit")
    if isinstance(kit, dict):
        kit = kit.get("documents")
    return len(kit) if isinstance(kit, list) else 0


def is_chat_shadow(cp: CounterProposal) -> bool:
    """The counter-proposal the authority mints for a partner's chat question: a copy of the
    query payload (it carries the query's ``query_id``). A real request from the partner's
    counter-proposal form carries ``counter_proposal_id`` instead. It is the same message as
    the question, so it is not listed as a request of its own."""
    p = cp.payload if isinstance(cp.payload, dict) else {}
    return cp.originator == "partner" and bool(p.get("query_id")) and not p.get("counter_proposal_id")


def query_channel(row: A2AMessage) -> str:
    """``cert`` or ``general`` — the ``kind`` the reply endpoint takes."""
    if row.task_type == "cert_query":
        return "cert"
    return "cert" if str(_inner(row.payload).get("phase") or "").strip().lower() == "cert" else "general"


def query_correlation(row: A2AMessage) -> str:
    raw = row.payload or {}
    return _inner(raw).get("correlation_id") or raw.get("correlation_id") or row.id


class Negotiation:
    """One change's negotiation state, loaded with a handful of queries."""

    def __init__(self, db: Session, cr: ChangeRequest):
        self.db, self.cr = db, cr
        cid = cr.id
        partners = db.scalars(select(PartnerAgent)).all()
        self.names = {p.id: p.name for p in partners}
        self.org_ids = {p.id: p.cert_agent_partner_id for p in partners}
        self.ships_msgs = db.scalars(select(A2AMessage).where(
            A2AMessage.change_request_id == cid, A2AMessage.task_type == "change_communication",
            A2AMessage.direction == "outbound", A2AMessage.status.in_(_REACHED),
        ).order_by(A2AMessage.created_at.asc())).all()
        self.rounds = db.scalars(select(NegotiationRoundState).where(
            NegotiationRoundState.change_request_id == cid)).all()
        self.all_cps = db.scalars(select(CounterProposal).where(
            CounterProposal.change_request_id == cid).order_by(CounterProposal.created_at.asc())).all()
        self.cps = [cp for cp in self.all_cps if not is_chat_shadow(cp)]
        self.clusters = {c.id: c for c in db.scalars(select(NegotiationCluster).where(
            NegotiationCluster.change_request_id == cid))}
        self.cluster_of: dict[str, str] = {}
        if self.clusters:
            for m in db.scalars(select(NegotiationClusterMember).where(
                    NegotiationClusterMember.cluster_id.in_(list(self.clusters)))):
                self.cluster_of[m.counter_proposal_id] = m.cluster_id
        self.blockers = db.scalars(select(Blocker).where(
            Blocker.change_request_id == cid, Blocker.status == BlockerStatus.OPEN,
        ).order_by(Blocker.created_at.asc())).all()
        self.queries = db.scalars(select(A2AMessage).where(
            A2AMessage.change_request_id == cid, A2AMessage.direction == "inbound",
            A2AMessage.task_type.in_(["query", "cert_query"]), A2AMessage.status.in_(_UNANSWERED),
        ).order_by(A2AMessage.created_at.asc())).all()

    def partner(self, pid: str) -> dict:
        return {"id": pid, "name": self.names.get(pid, "Unknown partner"), "orgId": self.org_ids.get(pid) or pid}

    @property
    def version(self) -> int:
        return self.cr.negotiation_version or 1

    def stage(self) -> str:
        if self.cr.negotiation_frozen_at:
            return "frozen"
        if any(r.status == "open" for r in self.rounds):
            return "round_open"
        if self.ships_msgs or self.rounds:
            return "round_closed"
        return "not_shipped"

    def ships(self) -> list[dict]:
        """One row per version (first send), each listing every send of it: when, who, how many partners.
        Sends by one user within a minute are one send."""
        from app.models.user import User
        ids = {m.sent_by_user_id for m in self.ships_msgs if m.sent_by_user_id}
        names = {u.id: (u.full_name or u.username) for u in self.db.scalars(select(User).where(User.id.in_(ids)))} if ids else {}
        by_v: dict[int, dict] = {}
        for m in self.ships_msgs:
            v = _kit_version(m.payload)
            inner = _inner(m.payload)
            who = names.get(m.sent_by_user_id, "Authority")
            s = by_v.setdefault(v, {
                "version": v, "at": m.created_at, "by": who, "partners": set(), "sends": [],
                "items": _kit_items(inner),
                "changes": [inner["revision_summary"]] if v > 1 and inner.get("revision_summary") else [],
            })
            s["partners"].add(m.partner_id)
            last = s["sends"][-1] if s["sends"] else None
            if last and last["by"] == who and (m.created_at - last["_at"]).total_seconds() < 60:
                last["partners"].add(m.partner_id)
            else:
                s["sends"].append({"_at": m.created_at, "by": who, "partners": {m.partner_id}})
        return [{**s, "at": _iso(s["at"]), "partners": len(s["partners"]),
                 "sends": [{"at": _iso(x["_at"]), "by": x["by"], "partners": len(x["partners"])} for x in s["sends"]]}
                for s in sorted(by_v.values(), key=lambda s: s["version"])]

    # ── requests ───────────────────────────────────────────────────────────
    def _rec(self, cl: NegotiationCluster | None) -> dict | None:
        if not cl or not cl.ai_recommendation:
            return None
        v = str(cl.ai_recommendation).lower()
        verdict = next((x for x in ("accept", "modify", "reject") if x in v), None)
        return {"verdict": verdict, "why": cl.ai_summary or "", "modifyTo": None} if verdict else None

    def _open_cp(self, cp: CounterProposal) -> bool:
        return cp.status == CounterProposalStatus.OPEN and cp.originator != ORIGINATOR_AUTHORITY

    def open_items(self) -> list[dict]:
        stage = self.stage()
        if stage == "not_shipped":
            return []
        groups: dict[str, list[CounterProposal]] = defaultdict(list)
        # After the freeze nothing changes the kit: requests are no longer decided, questions are still answered.
        for cp in ([] if stage == "frozen" else self.cps):
            if not self._open_cp(cp):
                continue
            cl = self.cluster_of.get(cp.id)
            groups[f"cluster:{cl}" if cl else f"cp:{cp.partner_id}:{cp.id}"].append(cp)
        items = []
        for key, cps in groups.items():
            cl = self.clusters.get(key[8:]) if key.startswith("cluster:") else None
            first = cps[0]
            pids = list(dict.fromkeys(cp.partner_id for cp in cps))
            payload = first.payload if isinstance(first.payload, dict) else {}
            items.append({
                "key": key, "kind": "shared" if len(pids) > 1 else "single",
                "topic": (cl.topic_summary if cl and cl.topic_summary else None) or (first.justification or "Request")[:160],
                "ask": payload.get("proposed_value") or payload.get("ask") or first.justification or "",
                "rec": self._rec(cl), "declined": None, "pair": None,
                "conflictsWith": self.clusters[cl.conflict_with_cluster_id].topic_summary
                if cl and cl.conflict_with_cluster_id in self.clusters else None,
                "banks": [self.partner(p) for p in pids], "count": len(pids),
            })
        items.sort(key=lambda x: (-x["count"], x["topic"]))
        questions = [{
            "key": f"question:{q.partner_id}:{query_channel(q)}:{query_correlation(q)}", "kind": "question",
            "topic": (_inner(q.payload).get("message") or _inner(q.payload).get("question") or "").strip()[:400]
            or "(empty question)",
            "draft": "", "unknown": False, "banks": [self.partner(q.partner_id)], "count": 1, "rec": None,
        } for q in self.queries]
        blockers = [{
            "key": f"blocker:{b.partner_id}:{b.id}", "kind": "blocker", "topic": b.description,
            "banks": [self.partner(b.partner_id)], "count": 1, "rec": None,
        } for b in self.blockers]
        return items + questions + blockers

    def decided(self) -> list[dict]:
        """One row per partner ask a person decided — from its conversation or its card — newest first.

        Chat asks count once decided; a chat line that was only answered (``answered``) is not a decision."""
        names = {u.id: (u.full_name or u.username) for u in self.db.scalars(select(User))}
        resolved = self.decided_chat_copies()
        # The partner's answer to each counter-offer, by the ask it answered.
        answer = {(cp.payload or {}).get("in_response_to"): _PARTNER_ANSWER.get(_sval(cp.status))
                  for cp in self.all_cps if cp.originator == ORIGINATOR_AUTHORITY and isinstance(cp.payload, dict)}
        out = []
        for cp in self.all_cps:
            if cp.originator == ORIGINATOR_AUTHORITY or _sval(cp.status) not in _DECIDED or not cp.resolved_at:
                continue
            if is_chat_shadow(cp) and cp.id not in resolved:
                continue
            if (cp.auto_disposition or "") in _AUTO and not is_chat_shadow(cp):
                continue
            cl = self.cluster_of.get(cp.id)
            c = self.clusters.get(cl) if cl else None
            verdict = _DECIDED[_sval(cp.status)]
            partner_answer = answer.get(cp.counter_proposal_id) if verdict == "modify" else None
            out.append({
                "key": f"cp:{cp.partner_id}:{cp.id}", "group": f"cluster:{cl}" if cl else None,
                "groupTopic": c.topic_summary if c else None,
                "bank": self.partner(cp.partner_id), "convId": f"{self.cr.id}:{cp.partner_id}",
                "topic": (cp.justification or "Request")[:160], "verdict": verdict, "note": cp.resolution_text,
                "by": names.get(cp.resolved_by or "", "Authority"), "at": _iso(cp.resolved_at),
                "fromChat": is_chat_shadow(cp), "partnerAnswer": partner_answer,
                "msgId": (f"q:general:{(cp.payload or {}).get('query_id')}"
                          if is_chat_shadow(cp) and isinstance(cp.payload, dict) and cp.payload.get("query_id") else None),
                # Counter-offered terms count once the partner has not declined them.
                "intoKit": verdict == "accept" or (verdict == "modify" and partner_answer != "declined"),
            })
        out.sort(key=lambda d: d["at"] or "", reverse=True)
        return out

    def decided_chat_copies(self) -> set[str]:
        """Chat copies a decision was recorded on. Before answering had its own status, a plain
        reply marked the copy accepted; those rows have no resolution entry and are not decisions."""
        if not hasattr(self, "_decided_chat"):
            shadows = [cp.id for cp in self.all_cps if is_chat_shadow(cp)]
            self._decided_chat = set(self.db.scalars(select(NegotiationMessage.counter_proposal_id).where(
                NegotiationMessage.event_kind == "resolution", NegotiationMessage.counter_proposal_id.in_(shadows))))                 if shadows else set()
        return self._decided_chat

    def declined_offers(self) -> int:
        """Counter-offers the partner declined whose ask has not been settled again."""
        asks = {cp.counter_proposal_id: cp for cp in self.all_cps if cp.originator != ORIGINATOR_AUTHORITY}
        latest: dict[str, CounterProposal] = {}  # ask → the latest offer made on it
        for cp in sorted(self.all_cps, key=lambda c: c.created_at):
            if cp.originator == ORIGINATOR_AUTHORITY and isinstance(cp.payload, dict) and cp.payload.get("in_response_to"):
                latest[cp.payload["in_response_to"]] = cp
        return sum(1 for ask, cp in latest.items() if _sval(cp.status) == "rejected"
                   and _sval(getattr(asks.get(ask), "status", None)) == "countered_back")

    def waiting_on_partners(self) -> list[dict]:
        """The authority's counter-offers a partner has not answered yet, soonest deadline first."""
        out = []
        for cp in self.all_cps:
            if cp.originator != ORIGINATOR_AUTHORITY or cp.status != CounterProposalStatus.OPEN:
                continue
            rounds = [r.deadline_at for r in self.rounds if r.partner_id == cp.partner_id and r.status == "open"]
            out.append({"key": f"offer:{cp.id}", "bank": self.partner(cp.partner_id),
                        "convId": f"{self.cr.id}:{cp.partner_id}", "terms": cp.justification or "",
                        "at": _iso(cp.created_at), "deadline": _iso(min(rounds)) if rounds else _iso(cp.valid_until)})
        out.sort(key=lambda w: w["deadline"] or "~")
        return out

    def auto(self) -> list[dict]:
        return [{
            "key": f"auto:{cp.id}", "topic": (cp.justification or "")[:160],
            "how": f"{cp.auto_disposition.split('_')[1].capitalize()} automatically"
                   + (f" · {cp.brd_classification}" if cp.brd_classification else ""),
            "count": 1,
        } for cp in self.cps if (cp.auto_disposition or "") in _AUTO]

    def kit_changes(self) -> list[dict]:
        """Accepted or counter-offered asks decided since the current version went out, one line per group."""
        # Since the current version FIRST went out: re-sending it to another partner must not
        # drop asks accepted earlier in this version from the next one.
        first = min((m.created_at for m in self.ships_msgs if _kit_version(m.payload) == self.version), default=None)
        since = _iso(first)
        lines: dict[str, dict] = {}
        for d in self.decided():
            if not d["intoKit"] or (since is not None and not (d["at"] and d["at"] > since)):
                continue
            line = lines.setdefault(d["group"] or d["key"], {
                "key": d["group"] or d["key"], "banks": 0,
                "change": (d["groupTopic"] or d["topic"]) + (f" ({d['note']})" if d["verdict"] == "modify" and d["note"] else "")})
            line["banks"] += 1
        return list(lines.values())


def tally(n: Negotiation) -> dict:
    """The Decisions tab: a read-only account of the negotiation. Nothing here is actionable —
    every answer and decision is made in the partner's conversation."""
    stage = n.stage()
    decided = n.decided()
    groups: dict[str, dict] = {}
    for d in decided:
        if d["group"]:
            g = groups.setdefault(d["group"], {"key": d["group"], "topic": d["groupTopic"] or d["topic"],
                                               "verdicts": defaultdict(set), "rows": []})
            g["verdicts"][d["verdict"]].add(d["bank"]["id"])  # banks, not rows: one bank can ask twice
            g["rows"].append(d)
    open_items = n.open_items()
    waiting = n.waiting_on_partners()
    return {
        "version": n.version, "stage": stage,
        "counts": {"waitingOnYou": sum(x["count"] for x in open_items) + (0 if stage == "frozen" else n.declined_offers()),
                   "waitingOnPartners": len(waiting),
                   "decided": len(decided)},
        "decided": decided, "waitingOnPartners": waiting,
        "groups": [{**g, "verdicts": {k: len(v) for k, v in g["verdicts"].items()}}
                   for g in groups.values() if len(g["rows"]) > 1],
        "auto": [] if stage == "not_shipped" else n.auto(),
        "next": [] if stage in ("not_shipped", "frozen") else n.kit_changes(),
    }


def requests_view(n: Negotiation) -> dict:
    stage = n.stage()
    return {
        "version": n.version, "stage": stage, "canDecide": stage in ("round_open", "round_closed"),
        "open": n.open_items(), "decided": n.decided(), "auto": [] if stage == "not_shipped" else n.auto(),
    }


def kit_overview(n: Negotiation) -> dict:
    stage = n.stage()
    return {"version": n.version, "stage": stage, "ships": list(reversed(n.ships())),
            "next": [] if stage in ("not_shipped", "frozen") else n.kit_changes()}
