# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Cases, AI checks and accepted exceptions of a console certification (``app.services.cert_console_cases``).

A round's cases are the latest attempt run in that mode; each row carries its AI check (``cert_triage``)
and the pair's waiver. Waivers keep their single gate: one approval grants the exception.
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import pytest

CID, P1 = "chg-1", "p-1"
T0 = datetime(2026, 12, 1, tzinfo=timezone.utc)


@pytest.fixture
def db():
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    import app.models  # noqa: F401 — register models
    from app.core.database import Base
    from app.models.change_request import ChangeRequest
    from app.models.phase_c import (
        A2AMessage, AssignmentStatusHistory, CertFlowState, CertRun, CertTestResult, CertTriage, CertWaiver,
        ChangePartnerAssignment, NegotiationMessage, NegotiationThread, PartnerAgent,
    )
    from app.models.user import User

    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine, tables=[t.__table__ for t in (
        ChangeRequest, User, PartnerAgent, ChangePartnerAssignment, AssignmentStatusHistory, A2AMessage, CertRun,
        CertTestResult, CertTriage, CertWaiver, CertFlowState, NegotiationThread, NegotiationMessage,
    )])
    s = sessionmaker(bind=engine)()
    s.add(ChangeRequest(id=CID, initial_prompt="x", title="Escalation API", created_by="u1"))
    s.add(PartnerAgent(id=P1, name="Olive Bank", endpoint_url="https://p.invalid", cert_agent_partner_id="OLI"))
    s.add(ChangePartnerAssignment(id="a-1", change_request_id=CID, partner_id=P1, status="certifying", assigned_at=T0))
    s.commit()
    yield s
    s.close()


def _run(db, n, results, *, mode="simulator", status="completed"):
    """results: [(case, status, actual_rc)]"""
    from app.models.phase_c import CertRun, CertTestResult
    passed = sum(1 for _, st, _ in results if st == "pass")
    db.add(CertRun(id=f"r{n}", change_request_id=CID, partner_id=P1, cflow_id="CF-1", run_number=n, total=len(results),
                   passed=passed, failed=sum(1 for _, st, _ in results if st == "fail"), status=status,
                   started_at=T0 + timedelta(hours=n), authority_mode=mode, partner_mode=mode, pack_ref=f"{CID}@r{n}"))
    for i, (case, st, rc) in enumerate(results):
        db.add(CertTestResult(id=f"r{n}-{case}", cert_run_id=f"r{n}", test_case_id=case, direction="authority_to_partner",
                              status=st, expected_response={"code": "00"}, actual_response={"rc": rc, "txn_id": f"T{n}{i}"},
                              created_at=T0 + timedelta(hours=n, minutes=i)))
    db.commit()


def _triage(db, result_id, verdict="partner_code_bug"):
    from app.models.phase_c import CertTriage
    db.add(CertTriage(id=f"t-{result_id}", cert_test_result_id=result_id, ai_verdict=verdict, ai_reasoning="Wrong code"))
    db.commit()


def _f(db):
    from app.services import cert_console_certs as cc
    [f] = cc.load_facts(db, None)
    return f


def _rows(db, round_n=None):
    from app.services import cert_console_cases as cases
    return {r["name"]: r for r in cases.case_rows(db, _f(db), round_n)}


def test_a_round_is_the_latest_attempt_in_its_mode(db):
    _run(db, 1, [("TC_A_01", "fail", "U30"), ("TC_A_02", "pass", "00")])
    _run(db, 2, [("TC_A_01", "pass", "00"), ("TC_A_02", "pass", "00")])
    _run(db, 3, [("TC_B_01", "error", None)], mode="application")
    r1 = _rows(db, 1)
    assert {k: v["status"] for k, v in r1.items()} == {"TC_A_01": "passed", "TC_A_02": "passed"}
    assert r1["TC_A_01"]["expectedRc"] == "00" and r1["TC_A_01"]["txnId"] == "T20"
    assert r1["TC_A_01"]["pack"] == CID and r1["TC_A_01"]["group"] == "TC_A"
    # Round 2 is the current round; a finished case that never reported says so.
    assert {k: v["status"] for k, v in _rows(db).items()} == {"TC_B_01": "unreported"}


def test_groups_and_packs_count_the_round(db):
    from app.services import cert_console_cases as cases
    _run(db, 1, [("TC_A_01", "fail", "U30"), ("TC_A_02", "pass", "00"), ("TC_B_01", "pass", "00")])
    _triage(db, "r1-TC_A_01")
    rows = cases.case_rows(db, _f(db))
    g = {x["group"]: x for x in cases.groups_of(rows)}
    assert (g["TC_A"]["total"], g["TC_A"]["failed"], g["TC_A"]["aiOpen"]) == (2, 1, 1)
    [pk] = cases.packs_of(rows)
    assert (pk["total"], pk["passed"], pk["failed"], pk["groups"]) == (3, 2, 1, ["TC_A", "TC_B"])
    assert [r["name"] for r in cases.filter_cases(rows, {"status": "attention"})] == ["TC_A_01"]
    assert [r["name"] for r in cases.filter_cases(rows, {"q": "t11"})] == ["TC_A_02"]


def test_an_ai_check_is_confirmed_or_overridden_with_a_reason(db):
    from app.services import cert_console_cases as cases
    _run(db, 1, [("TC_A_01", "fail", "U30"), ("TC_A_02", "fail", "U31")])
    _triage(db, "r1-TC_A_01")
    _triage(db, "r1-TC_A_02")
    assert _rows(db)["TC_A_01"]["triage"]["state"] == "pending"
    cases.decide_triage(db, _f(db), "TC_A_01", None, "accept", None, None)
    with pytest.raises(cases.Refused, match="reason"):
        cases.decide_triage(db, _f(db), "TC_A_02", None, "override", "env_issue", "")
    with pytest.raises(cases.Refused, match="different"):
        cases.decide_triage(db, _f(db), "TC_A_02", None, "override", "partner_code_bug", "because")
    cases.decide_triage(db, _f(db), "TC_A_02", None, "override", "env_issue", "Sandbox was down")
    rows = _rows(db)
    assert (rows["TC_A_01"]["triage"]["state"], rows["TC_A_01"]["triage"]["verdict"]) == ("accepted", "partner_code_bug")
    assert (rows["TC_A_02"]["triage"]["state"], rows["TC_A_02"]["triage"]["verdict"]) == ("overridden", "env_issue")
    assert _f(db).triage_open == 0


def test_confirm_all_previews_then_confirms_every_pending_check(db):
    from app.services import cert_console_cases as cases
    _run(db, 1, [("TC_A_01", "fail", "U30"), ("TC_A_02", "fail", "U31")])
    _triage(db, "r1-TC_A_01")
    _triage(db, "r1-TC_A_02", "env_issue")
    assert cases.triage_bulk(db, _f(db), None, preview=True)["n"] == 2
    assert _f(db).triage_open == 2
    assert cases.triage_bulk(db, _f(db), None, preview=False)["n"] == 2
    assert _f(db).triage_open == 0


def test_an_exception_waits_for_one_approval_then_the_case_is_waived(db, monkeypatch):
    from app.services import a2a_client
    from app.services import cert_console_cases as cases
    sent = []

    async def fake_send(**kw):
        sent.append(kw["payload"])
    monkeypatch.setattr(a2a_client, "send_task_to_partner", fake_send)
    _run(db, 1, [("TC_A_01", "fail", "U30"), ("TC_A_02", "pass", "00")])
    with pytest.raises(cases.Refused, match="Only failed"):
        cases.request_waiver(db, _f(db), "TC_A_02", None, "n/a")
    cases.request_waiver(db, _f(db), "TC_A_01", None, "Variant not offered to retail customers")
    row = _rows(db)["TC_A_01"]
    assert row["waiver"]["status"] == "pending_po" and row["waiver"]["requestedBy"] == "Authority"
    assert [r["name"] for r in cases.filter_cases(list(_rows(db).values()), {"status": "attention"})] == ["TC_A_01"]
    with pytest.raises(cases.Refused, match="already"):
        cases.request_waiver(db, _f(db), "TC_A_01", None, "again")
    w = cases.pending_waiver(db, _f(db), "TC_A_01")
    asyncio.run(cases.decide_waiver(db, w, "granted", "pm"))
    row = _rows(db)["TC_A_01"]
    assert row["status"] == "waived" and row["waiver"]["status"] == "approved"
    assert sent == [{"case_id": "TC_A_01", "decision": "granted", "conditions": None, "valid_until": None}]
    with pytest.raises(cases.Refused, match="Nothing to decide"):
        cases.pending_waiver(db, _f(db), "TC_A_01")


def test_a_rejected_exception_keeps_the_case_failed_with_the_reason(db, monkeypatch):
    from app.services import a2a_client
    from app.services import cert_console_cases as cases

    async def fake_send(**kw):
        return None
    monkeypatch.setattr(a2a_client, "send_task_to_partner", fake_send)
    _run(db, 1, [("TC_A_01", "fail", "U30")])
    cases.request_waiver(db, _f(db), "TC_A_01", None, "Please")
    asyncio.run(cases.decide_waiver(db, cases.pending_waiver(db, _f(db), "TC_A_01"), "rejected", "pm",
                                    conditions="It must pass"))
    row = _rows(db)["TC_A_01"]
    assert row["status"] == "failed" and row["waiver"]["status"] == "rejected"
    assert row["waiver"]["risk"]["reason"] == "It must pass"


def test_evidence_shows_what_was_expected_and_what_came_back(db):
    from app.services import cert_console_cases as cases
    _run(db, 1, [("TC_A_01", "fail", "U30")])
    ev = cases.evidence(db, _f(db), "TC_A_01")
    assert ev["row"]["actualRc"] == "U30" and ev["bank"] == "Olive Bank"
    [leg] = ev["txn"]["legs"]
    assert '"code": "00"' in leg["request"] and '"rc": "U30"' in leg["response"]
    with pytest.raises(LookupError):
        cases.evidence(db, _f(db), "NOPE")


def test_transactions_are_the_cases_that_ran_newest_first(db):
    from app.services import cert_console_cases as cases
    _run(db, 1, [("TC_A_01", "fail", "U30"), ("TC_A_02", "pass", "00"), ("TC_A_03", "error", None)])
    rows = cases.case_rows(db, _f(db))
    assert [t["name"] for t in cases.txns(rows, {})] == ["TC_A_02", "TC_A_01"]
    assert [t["name"] for t in cases.txns(rows, {"status": "failed"})] == ["TC_A_01"]
    assert [t["name"] for t in cases.txns(rows, {"q": "t11"})] == ["TC_A_02"]


def test_reports_per_pack_and_round_are_final_once_nothing_is_left(db):
    from app.services import cert_console_cases as cases
    _run(db, 1, [("TC_A_01", "pass", "00"), ("TC_A_02", "pass", "00")])
    _run(db, 2, [("TC_A_01", "fail", "U30"), ("TC_A_02", "pass", "00")], mode="application")
    r = cases.reports(db, _f(db))
    assert [(x["round"], x["state"], x["done"], x["failed"]) for x in r["reports"]] == [(1, "final", 2, 0), (2, "interim", 1, 1)]
    assert r["signoff"] == {"ready": False, "blocked": False, "sentAt": None}
    rep = cases.report(db, _f(db), "review", CID, 2)
    assert rep["final"] is False and rep["summary"]["failed"] == 1 and rep["bank"]["orgId"] == "OLI"
    assert '"rc": "U30"' in rep["cases"][0]["log"]["legs"][0]["response"]
    assert cases.report(db, _f(db), "final", CID, 1)["cases"][0]["log"] is None
    with pytest.raises(LookupError):
        cases.report(db, _f(db), "final", "other-pack", 1)


def test_a2a_traffic_is_the_pairs_messages_split_into_control_and_transactions(db):
    from app.models.phase_c import A2AMessage
    from app.services import cert_console_records as rec
    for i, (tt, d, err) in enumerate([("change_communication", "outbound", None), ("txn_request", "outbound", None),
                                      ("txn_ack", "inbound", "SIGNATURE_MISMATCH"), ("query", "inbound", None)]):
        db.add(A2AMessage(id=f"m{i}", change_request_id=CID, partner_id=P1, direction=d, task_type=tt, status="completed",
                          error_code=err, created_at=T0 + timedelta(minutes=i)))
    db.add(A2AMessage(id="other", change_request_id="chg-x", partner_id=P1, direction="outbound", task_type="query",
                      status="completed", created_at=T0))
    db.commit()
    out = rec.a2a_logs(db, _f(db), {})
    assert out["counts"] == {"all": 4, "txn": 2, "control": 2} and [r["id"] for r in out["items"]] == ["m3", "m2", "m1", "m0"]
    txn = rec.a2a_logs(db, _f(db), {"kind": "txn", "failedOnly": True})
    assert [r["id"] for r in txn["items"]] == ["m2"] and txn["stats"] == {"total": 2, "inbound": 1, "outbound": 1, "failed": 1}
    assert rec.a2a_logs(db, _f(db), {"kind": "control"})["taskTypes"] == ["change_communication", "query"]


def test_activity_maps_the_timeline_and_keeps_to_visible_changes(db, monkeypatch):
    from app.api import cert_timeline
    from app.services import cert_console_records as rec
    events = [{"timestamp": f"2026-12-0{i}T00:00:00+00:00", "kind": k, "title": t, "description": "", "change_id": c,
               "change_title": "X", "partner_id": P1, "partner_name": "Olive Bank", "actor": {"name": "pm"}}
              for i, (k, t, c) in enumerate([("approved_for_prod", "Approved", CID), ("partner_ready", "Ready", CID),
                                             ("test_cases_generated", "Generated", CID), ("query", "Hidden", "chg-x")], 1)]
    monkeypatch.setattr(cert_timeline, "cert_timeline", lambda **kw: {"events": events})
    out = rec.activity(db, None, [CID], {})
    assert [(x["kind"], x["text"]) for x in out["items"]] == [("approval", "Approved"), ("a2a", "Ready")]
    assert out["items"][0]["cflowId"] == f"{CID}:{P1}"
    assert [x["kind"] for x in rec.activity(db, None, [CID], {"includeEngine": True})["items"]] == ["approval", "a2a", "engine"]
    page = rec.activity(db, None, None, {"limit": 1, "kind": "a2a"})
    assert [x["text"] for x in page["items"]] == ["Ready"] and page["nextCursor"] == "1"


def test_the_signoff_certificate_comes_from_the_attempt_that_passed(db):
    from app.models.phase_c import ChangePartnerAssignment
    from app.services import cert_console_records as rec
    from app.services.cert_console_certs import Refused
    _run(db, 1, [("TC_A_01", "fail", "U30")])
    with pytest.raises(Refused, match="once the partner is certified"):
        rec.signoff_docx(db, _f(db))
    _run(db, 2, [("TC_A_01", "pass", "00")])
    db.get(ChangePartnerAssignment, "a-1").status = "certified"
    db.commit()
    name, data = rec.signoff_docx(db, _f(db))
    assert name == "Certification_Result_OLI_2.docx" and data[:2] == b"PK"


def test_the_library_merges_each_changes_published_cases(db, monkeypatch):
    from app.models.change_request import ChangeRequest
    from app.models.product_kit import ProductKitDocType, ProductKitDocument
    from app.services import cert_catalogue
    from app.services import cert_console_records as rec
    from app.services.cert_agent.execution import wire_initiator
    ProductKitDocument.__table__.create(db.get_bind(), checkfirst=True)
    db.add(ChangeRequest(id="chg-2", initial_prompt="x", title="Second", created_by="u1"))
    for cr in (CID, "chg-2"):
        db.add(ProductKitDocument(id=f"d-{cr}", change_request_id=cr, doc_type=ProductKitDocType.CERT_TEST_CASES, content="x"))
    db.commit()
    cat = {CID: [{"case_id": "TC_A_01", "api": "ReqPay", "initiator": wire_initiator("authority"),
                  "authority_batch": {"expected_rc": "SUCCESS"}},
                 {"case_id": "TC_B_01", "api": None, "initiator": wire_initiator("partner"),
                  "authority_batch": {"expected_rc": "U30"}}],
           "chg-2": [{"case_id": "TC_A_01", "api": "ReqPay", "initiator": wire_initiator("authority"),
                      "authority_batch": {"expected_rc": "SUCCESS"}}]}
    monkeypatch.setattr(cert_catalogue, "case_catalogue_for_change", lambda db, cr_id, role=None: cat[cr_id])
    lib = rec.library(db, None)
    a, b = lib["TC_A_01"], lib["TC_B_01"]
    assert (a["type"], a["initiatedBy"], a["apiName"], len(a["usedInCrs"])) == ("POSITIVE", "AUTHORITY", "ReqPay", 2)
    assert (b["type"], b["initiatedBy"], b["apiName"], b["group"]) == ("NEGATIVE", "BANK", "—", "TC_B")
    assert [c["name"] for c in rec.library_page(lib, {"initiatedBy": "BANK"})] == ["TC_B_01"]
    assert rec.library_page(lib, {"q": "tc_a"})[0]["usedInPacks"] == 2
    assert list(rec.library(db, ["chg-2"])) == ["TC_A_01"]


def test_a_round_that_has_not_run_still_has_a_report_cell(db):
    from app.services import cert_console_cases as cases
    _run(db, 1, [("TC_A_01", "pass", "00"), ("TC_A_02", "fail", "U30")])
    r = cases.reports(db, _f(db))["reports"]
    assert [(x["round"], x["state"], x["done"], x["total"]) for x in r] == [(1, "interim", 1, 2), (2, "not_run", 0, 2)]
