# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Certification read model and attempts (``app.services.cert_console_certs``, ``/cert-console/certs*``).

Attempts were already stored (one ``cert_runs`` row each) but the console never read them. Attempt N
is ``run_number`` N; a run against the partner's real application is Round 2. Starting an attempt now
stores who started it and why.
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

CID, P1, P2 = "chg-1", "p-1", "p-2"
T0 = datetime(2026, 12, 1, tzinfo=timezone.utc)
NOW = T0 + timedelta(days=1)


@pytest.fixture
def db():
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    import app.models  # noqa: F401 — register models
    from app.core.database import Base
    from app.models.change_request import ChangeRequest
    from app.models.user import User
    from app.models.phase_c import (
        A2AMessage, AssignmentStatusHistory, CertFlowState, CertRun, CertTestResult, CertTriage, CertWaiver,
        ChangePartnerAssignment, NegotiationMessage, NegotiationThread, PartnerAgent,
    )

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine, tables=[t.__table__ for t in (
        ChangeRequest, User, PartnerAgent, ChangePartnerAssignment, AssignmentStatusHistory, A2AMessage, CertRun,
        CertTestResult, CertTriage, CertWaiver, CertFlowState, NegotiationThread, NegotiationMessage,
    )])
    s = sessionmaker(bind=engine)()
    s.add(User(id="u1", username="pm", email="pm@x.invalid", password_hash="x", full_name="Priya PM", role="admin"))
    s.add(ChangeRequest(id=CID, initial_prompt="x", title="Escalation API", created_by="u1"))
    s.add(ChangeRequest(id="chg-2", initial_prompt="x", title="Other", created_by="u2"))
    s.add(PartnerAgent(id=P1, name="Olive Bank", endpoint_url="https://p.invalid", partner_type=["participant"],
                       cert_agent_partner_id="OLI"))
    s.add(PartnerAgent(id=P2, name="Birch Pay", endpoint_url="https://p.invalid", partner_type=["payer_psp"]))
    s.add(ChangePartnerAssignment(id="a-1", change_request_id=CID, partner_id=P1, status="ready_for_certification",
                                  assigned_at=T0))
    s.add(ChangePartnerAssignment(id="a-2", change_request_id="chg-2", partner_id=P2, status="received", assigned_at=T0))
    s.commit()
    yield s
    s.close()


def _run(db, n, *, failed=0, total=3, status="completed", mode="simulator", fails=(), **kw):
    from app.models.phase_c import CertRun, CertTestResult
    r = CertRun(id=f"r{n}", change_request_id=CID, partner_id=P1, cflow_id="CF-abc", run_number=n, total=total,
                passed=total - failed, failed=failed, status=status, started_at=T0 + timedelta(hours=n),
                completed_at=None if status == "running" else T0 + timedelta(hours=n, minutes=5),
                authority_mode=mode, partner_mode=mode, **kw)
    db.add(r)
    for case in fails:
        db.add(CertTestResult(id=f"{r.id}-{case}", cert_run_id=r.id, test_case_id=case,
                              direction="authority_to_partner", status="fail"))
    db.commit()
    return r


def _facts(db, visible=None):
    from app.services import cert_console_certs as cc
    return {f.id: f for f in cc.load_facts(db, visible)}


def test_never_run_is_attempt_zero_and_startable(db):
    from app.services import cert_console_certs as cc
    f = _facts(db)[f"{CID}:{P1}"]
    s = cc.cert_summary(f, NOW)
    assert (s["attempt"], s["round"], s["orgId"], s["kind"]) == (0, 1, "OLI", "bank")
    assert s["step"] >= 0 and cc.flow_of(f)[1]["state"] == "current"
    cc.can_start(f)
    with pytest.raises(cc.Refused):
        cc.can_rerun(f)


def test_attempts_are_runs_newest_first_with_who_and_why(db):
    from app.services import cert_console_certs as cc
    _run(db, 1, failed=1, fails=["C2"], dispatched_by="operator")
    _run(db, 2, failed=1, fails=["C2"], dispatched_by="auto")
    _run(db, 3, failed=0, dispatched_by="operator", started_by_user_id="u1", reason="Bank fixed C2")
    f = _facts(db)[f"{CID}:{P1}"]
    runs = cc.runs_of(db, f)
    assert [r["runNumber"] for r in runs] == [3, 2, 1]
    assert (runs[0]["startedBy"], runs[0]["reason"]) == ("Priya PM", "Bank fixed C2")
    assert (runs[1]["startedBy"], runs[1]["auto"]) == ("Automatic re-run", True)
    assert cc.cert_summary(f, NOW)["attempt"] == 3 and f.cflow_ref == "CF-abc"


def test_application_run_is_round_two_and_keeps_round_one_counts(db):
    from app.services import cert_console_certs as cc
    _run(db, 1, failed=1, fails=["C1"])
    _run(db, 2, failed=0, mode="application")
    s = cc.cert_summary(_facts(db)[f"{CID}:{P1}"], NOW)
    assert s["round"] == 2 and s["rounds"]["1"]["failed"] == 1 and s["rounds"]["2"]["passed"] == 3


def test_granted_waiver_counts_as_waived_and_open_triage_counts(db):
    from app.models.phase_c import CertTriage, CertWaiver
    from app.services import cert_console_certs as cc
    _run(db, 1, failed=2, fails=["C1", "C2"])
    db.add(CertWaiver(change_request_id=CID, partner_id=P1, case_id="C1", status="granted"))
    db.add(CertTriage(cert_test_result_id="r1-C2", ai_verdict="partner_code_bug"))
    db.commit()
    s = cc.cert_summary(_facts(db)[f"{CID}:{P1}"], NOW)
    assert (s["counts"]["failed"], s["counts"]["waived"], s["triageOpen"]) == (1, 1, 1)


def test_running_attempt_blocks_start_and_rerun(db):
    from app.services import cert_console_certs as cc
    _run(db, 1, failed=1, status="running")
    f = _facts(db)[f"{CID}:{P1}"]
    for check, msg in ((cc.can_start, "already run"), (cc.can_rerun, "still running")):
        with pytest.raises(cc.Refused, match=msg):
            check(f)


def test_start_is_for_the_first_attempt_only(db):
    from app.services import cert_console_certs as cc
    _run(db, 1, failed=1, fails=["C1"])
    with pytest.raises(cc.Refused, match="use Start attempt 2"):
        cc.can_start(_facts(db)[f"{CID}:{P1}"])


def test_rerun_needs_failures_unreported_or_a_block(db):
    from app.services import cert_console_certs as cc
    _run(db, 1, failed=0)
    with pytest.raises(cc.Refused, match="failed or went unreported"):
        cc.can_rerun(_facts(db)[f"{CID}:{P1}"])


def test_unreported_cases_count_and_allow_a_rerun(db):
    from app.services import cert_console_certs as cc
    r = _run(db, 1, failed=0, total=3)
    r.passed = 1
    db.commit()
    f = _facts(db)[f"{CID}:{P1}"]
    assert (f.counts["unreported"], f.counts["pending"]) == (2, 0)
    assert "never reported" in cc.next_step_text(f)
    cc.can_rerun(f)


def test_stalled_uses_recent_activity(db):
    from app.models.phase_c import A2AMessage
    from app.services import cert_console_certs as cc
    later = NOW + timedelta(days=10)
    assert cc.is_stalled(_facts(db)[f"{CID}:{P1}"], later)
    db.add(A2AMessage(change_request_id=CID, partner_id=P1, direction="inbound", task_type="query",
                      status="submitted", payload={}, created_at=NOW + timedelta(days=9)))
    db.commit()
    f = _facts(db)[f"{CID}:{P1}"]
    assert not cc.is_stalled(f, later)
    assert ("bank_reply", 1) in cc.attention_kinds(f, later)


def test_a_caller_sees_only_their_changes(db):
    assert set(_facts(db, [CID])) == {f"{CID}:{P1}"}
    assert _facts(db, []) == {}


def _admin():
    from app.models.user import UserRole
    return SimpleNamespace(id="u1", role=UserRole.ADMIN)


def _harness(monkeypatch):
    from app.services import certification_dispatch
    monkeypatch.setattr(certification_dispatch, "_resolve_harness", lambda key: object())


def test_rerun_route_carries_reason_user_and_the_declared_role(db, monkeypatch):
    from fastapi import BackgroundTasks

    from app.api import cert_console as api
    from app.models.phase_c import A2AMessage
    _harness(monkeypatch)
    _run(db, 1, failed=1, fails=["C1"])
    db.add(A2AMessage(change_request_id=CID, partner_id=P1, direction="inbound",
                      task_type="cert_readiness_declaration", status="completed",
                      payload={"payload": {"role": "issuer", "test_data": {"x": 1}}}))
    db.commit()
    with pytest.raises(HTTPException) as e:
        api.rerun_cert(f"{CID}:{P1}", api.AttemptBody(reason="  "), BackgroundTasks(), db, _admin())
    assert e.value.status_code == 422
    bg = BackgroundTasks()
    out = api.rerun_cert(f"{CID}:{P1}", api.AttemptBody(reason="Bank fixed C1"), bg, db, _admin())
    assert out == {"ok": True, "attempt": 2}
    args = bg.tasks[0].args
    assert args[2:5] == ("issuer", {"x": 1}, {})
    assert args[5] == {"dispatched_by": "operator", "started_by_user_id": "u1", "reason": "Bank fixed C1",
                       "previous_run_id": "r1"}


def test_round_two_needs_the_trigger_and_sets_both_modes(db, monkeypatch):
    from fastapi import BackgroundTasks

    from app.api import cert_console as api
    from app.core.config import settings
    _harness(monkeypatch)
    _run(db, 1, failed=1, fails=["C1"])
    body = api.AttemptBody(reason="Try the real app", mode="application")
    monkeypatch.setattr(settings, "cert_trigger_url", "")
    with pytest.raises(HTTPException) as e:
        api.rerun_cert(f"{CID}:{P1}", body, BackgroundTasks(), db, _admin())
    assert e.value.status_code == 409
    monkeypatch.setattr(settings, "cert_trigger_url", "https://trigger.invalid")
    bg = BackgroundTasks()
    api.rerun_cert(f"{CID}:{P1}", body, bg, db, _admin())
    assert bg.tasks[0].args[3]["modes"] == {"authority_mode": "application", "partner_mode": "application"}


def test_rerun_clears_the_block(db, monkeypatch):
    from fastapi import BackgroundTasks

    from app.api import cert_console as api
    from app.models.phase_c import AssignmentStatusHistory, ChangePartnerAssignment
    _harness(monkeypatch)
    _run(db, 1, failed=0)
    a = db.get(ChangePartnerAssignment, "a-1")
    a.blocked_at, a.blocked_reason = T0, "Bank outage"
    db.commit()
    api.rerun_cert(f"{CID}:{P1}", api.AttemptBody(reason="Outage over"), BackgroundTasks(), db, _admin())
    db.refresh(a)
    assert a.blocked_at is None
    assert db.query(AssignmentStatusHistory).filter_by(assignment_id="a-1").one().reason == "Cleared to start attempt 2"


def test_no_harness_refuses_before_anything_runs(db, monkeypatch):
    from fastapi import BackgroundTasks

    from app.api import cert_console as api
    from app.services import certification_dispatch
    monkeypatch.setattr(certification_dispatch, "_resolve_harness", lambda key: None)
    bg = BackgroundTasks()
    with pytest.raises(HTTPException) as e:
        api.start_cert(f"{CID}:{P1}", bg, db, _admin())
    assert e.value.status_code == 409 and not bg.tasks


def test_an_attempt_moves_to_certifying_and_an_all_pass_to_certified(db, monkeypatch):
    from app.models.phase_c import ChangePartnerAssignment
    from app.services import a2a_client, cert_join, cert_pack_run

    async def no_send(**kw):
        return None

    monkeypatch.setattr(a2a_client, "send_task_to_partner", no_send)
    cert_pack_run._mark_certifying(db, CID, P1, 1)
    db.commit()
    a = db.get(ChangePartnerAssignment, "a-1")
    assert a.status.value == "certifying"
    run = _run(db, 1, failed=0)
    asyncio.run(cert_join.certify(db, run, reason="attempt 1"))
    db.refresh(a)
    assert a.status.value == "certified"


def test_routes_refuse_other_peoples_changes(db):
    from app.api import cert_console as api
    from app.models.user import UserRole
    pm = SimpleNamespace(id="u1", role=UserRole.PRODUCT_MANAGER)
    with pytest.raises(HTTPException) as e:
        api.get_cert(f"chg-2:{P2}", db, pm)
    assert e.value.status_code == 403
    with pytest.raises(HTTPException) as e:
        api.get_cert("nonsense", db, pm)
    assert e.value.status_code == 404
