# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Access and input checks on ``/api/cert-console``.

A change's creator may only message partners on that change; sending, deciding and removing
partners need a workflow role (PM / PO / admin); ids, page sizes and text are bounded.
"""
from __future__ import annotations

from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

CID, P1, P2 = "chg-1", "p-1", "p-2"


@pytest.fixture
def db():
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool

    import app.models  # noqa: F401 — register models
    from app.core.database import Base
    from app.models.change_request import ChangeRequest
    from app.models.phase_c import (
        A2AMessage, AssignmentStatusHistory, CertFlowState, CertRun, CertTestResult, CertTriage, CertWaiver,
        ChangePartnerAssignment, NegotiationMessage, NegotiationThread, PartnerAgent,
    )
    from app.models.user import User

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=[t.__table__ for t in (
        ChangeRequest, User, PartnerAgent, ChangePartnerAssignment, AssignmentStatusHistory, A2AMessage, CertRun,
        CertTestResult, CertTriage, CertWaiver, CertFlowState, NegotiationThread, NegotiationMessage)])
    s = sessionmaker(bind=engine)()
    s.add(ChangeRequest(id=CID, initial_prompt="x", title="Escalation API", created_by="u1"))
    s.add(PartnerAgent(id=P1, name="Olive Bank", endpoint_url="https://p.invalid", partner_type=["participant"]))
    s.add(PartnerAgent(id=P2, name="Birch Bank", endpoint_url="https://p.invalid", partner_type=["participant"]))
    s.add(ChangePartnerAssignment(id="a-1", change_request_id=CID, partner_id=P1, status="received",
                                  assigned_at=datetime(2026, 12, 1, tzinfo=timezone.utc)))
    s.commit()
    yield s
    s.close()


def _client(db, role):
    from app.api import cert_console
    from app.core.change_access import require_change_access
    from app.core.deps import get_current_user, get_db
    app = FastAPI()
    app.include_router(cert_console.router, prefix="/api")
    app.dependency_overrides[get_db] = lambda: db
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id="u1", role=role)
    app.dependency_overrides[require_change_access] = lambda: None
    return TestClient(app)


@pytest.fixture
def pm(db):
    from app.models.user import UserRole
    return _client(db, UserRole.PRODUCT_MANAGER)


@pytest.fixture
def tech_lead(db):
    from app.models.user import UserRole
    return _client(db, UserRole.TECH_LEAD)


def test_a_decision_cannot_reach_a_partner_not_on_the_change(pm):
    r = pm.post(f"/api/cert-console/rollouts/{CID}/decide",
                json={"key": f"question:{P2}:general:corr-1", "verdict": "answer", "note": "Hello"})
    assert r.status_code == 404


def test_writes_need_a_workflow_role(tech_lead):
    assert tech_lead.post(f"/api/cert-console/rollouts/{CID}/partners/{P1}/remove").status_code == 403
    assert tech_lead.post(f"/api/cert-console/conversations/{CID}:{P1}/messages",
                          json={"text": "Hi"}).status_code == 403
    assert tech_lead.post(f"/api/cert-console/conversations/{CID}:{P1}/handled").status_code == 403
    assert tech_lead.post(f"/api/cert-console/rollouts/{CID}/decide",
                          json={"key": f"blocker:{P1}:b-1", "verdict": "resolve", "note": "Fixed"}).status_code == 403


def test_ids_pages_and_text_are_bounded(pm):
    assert pm.get("/api/cert-console/certs/%00:x").status_code == 422
    assert pm.get("/api/cert-console/certs", params={"pageSize": 0}).status_code == 422
    assert pm.get("/api/cert-console/certs", params={"page": 0}).status_code == 422
    assert pm.get("/api/cert-console/conversations", params={"pageSize": 1000}).status_code == 422
    r = pm.post(f"/api/cert-console/conversations/{CID}:{P1}/messages", json={"text": "x" * 4001})
    assert r.status_code == 422


def test_reviewers_see_only_partners_on_their_changes(db):
    from app.models.user import UserRole
    rows = _client(db, UserRole.INFOSEC_REVIEWER).get("/api/cert-console/banks", params={"idsOnly": True}).json()
    assert rows == [P1]
    assert sorted(_client(db, UserRole.PRODUCT_MANAGER).get(
        "/api/cert-console/banks", params={"idsOnly": True}).json()) == [P1, P2]


def test_a_nul_byte_in_a_change_id_is_a_404_not_a_500():
    from fastapi import HTTPException

    from app.core import change_access
    conn = SimpleNamespace(path_params={"change_id": "a\x00b"}, scope={"type": "http"})
    db = SimpleNamespace(get=lambda *a: pytest.fail("must not reach the database"))
    orig = change_access._resolve_user
    change_access._resolve_user = lambda c, d: SimpleNamespace(id="u1")
    try:
        with pytest.raises(HTTPException) as e:
            change_access._check(conn, db, kit_read_ok=False)
    finally:
        change_access._resolve_user = orig
    assert e.value.status_code == 404


def _cases_client(db, role):
    from app.api import cert_console_cases
    c = _client(db, role)
    c.app.include_router(cert_console_cases.router, prefix="/api")
    return c


def test_case_decisions_need_a_workflow_role_and_cases_are_bounded(db):
    from app.models.phase_c import CertRun, CertTestResult
    db.add(CertRun(id="r1", change_request_id=CID, partner_id=P1, run_number=1, total=1, passed=0, failed=1,
                   status="completed", authority_mode="simulator", partner_mode="simulator"))
    db.add(CertTestResult(id="t1", cert_run_id="r1", test_case_id="TC_A_01", direction="authority_to_partner",
                          status="fail"))
    db.commit()
    base = f"/api/cert-console/certs/{CID}:{P1}"
    viewer = _cases_client(db, "tech_lead")
    assert viewer.get(f"{base}/cases").json()["items"][0]["status"] == "failed"
    assert viewer.get(f"{base}/cases?pageSize=500").status_code == 422
    assert viewer.get(f"{base}/cases?round=3").status_code == 422
    assert viewer.get(f"{base}/cases/NOPE/evidence").status_code == 404
    assert viewer.post(f"{base}/cases/TC_A_01/waiver", json={"reason": "x"}).status_code == 403
    assert viewer.get(f"{base}/triage/confirm-all").json()["n"] == 0
    assert viewer.post(f"{base}/triage/confirm-all", json={}).status_code == 403
    admin = _cases_client(db, "admin")
    assert admin.post(f"{base}/cases/TC_A_01/waiver", json={"reason": "x" * 5000}).status_code == 422
    assert admin.post(f"{base}/cases/TC_A_01/waiver", json={"reason": "Not offered"}).status_code == 200
    assert admin.post(f"{base}/cases/TC_A_01/waiver/decide", json={"decision": "reject"}).status_code == 422
    assert admin.post(f"{base}/cases/TC_A_01/triage", json={"decision": "accept"}).status_code == 409


def test_unblock_needs_a_reason_and_a_workflow_role_and_reports_are_bounded(db):
    from app.models.phase_c import ChangePartnerAssignment
    a = db.get(ChangePartnerAssignment, "a-1")
    a.blocked_at, a.blocked_reason = datetime(2026, 12, 2, tzinfo=timezone.utc), "Expired certificate"
    db.commit()
    base = f"/api/cert-console/certs/{CID}:{P1}"
    viewer, admin = _cases_client(db, "tech_lead"), _cases_client(db, "admin")
    assert viewer.post(f"{base}/unblock", json={"reason": "Renewed"}).status_code == 403
    assert admin.post(f"{base}/unblock", json={"reason": ""}).status_code == 422
    assert admin.post(f"{base}/unblock", json={"reason": "Renewed"}).status_code == 200
    assert admin.post(f"{base}/unblock", json={"reason": "Renewed"}).status_code == 409
    assert viewer.get(f"{base}/reports").json()["reports"] == []
    assert viewer.get(f"{base}/reports/summary?pack=x&round=1").status_code == 422
    assert viewer.get(f"{base}/reports/final?pack=x&round=1").status_code == 404
    assert viewer.get(f"{base}/signoff.docx").status_code == 409
    assert viewer.get(f"{base}/a2a?kind=bogus").status_code == 422
