# Copyright 2026 The ATOM Authors
# SPDX-License-Identifier: MIT

"""Scoring for scoped gold cases: forbidden results, negative-only cases, and the
shipped scope gold set's shape. Pure; needs no database or embedder."""
from __future__ import annotations

import json

from tests.eval import run_retrieval_eval as runner

ASTER = {"source_file": "nm:a-0", "content": "[Aster Co / Webhooks / 2026-12-22]\nretries five times"}
BIRCH = {"source_file": "nm:b-0", "content": "[Birch Co / Webhooks / 2026-12-22]\nretries?"}
FORBID_BIRCH = [{"source_file_matches": "nm:", "content_contains_any": ["Birch Co"]}]


def test_a_forbidden_hit_marks_the_case_leaked_even_when_recall_is_perfect():
    case = {"id": "x", "expected": [{"content_contains_any": ["five times"]}], "forbidden": FORBID_BIRCH}
    result = runner.score_case(case, [ASTER, BIRCH])
    assert result["recall_at_5"] == 1.0 and result["leaked"] is True
    assert runner.score_case(case, [ASTER])["leaked"] is False


def test_negative_only_cases_count_leaks_but_stay_out_of_recall():
    positive = runner.score_case({"id": "p", "expected": [{"content_contains_any": ["five times"]}]}, [ASTER])
    negative = runner.score_case({"id": "n", "expected": [], "forbidden": FORBID_BIRCH}, [BIRCH])
    agg = runner.aggregate([positive, negative])
    assert agg["cases"] == 2 and agg["scope_leaks"] == 1
    assert agg["recall_at_5"] == 1.0 and agg["mrr"] == 1.0


def test_cases_without_forbidden_specs_score_as_before():
    case = {"id": "r", "expected": [{"content_contains_any": ["five times"]}]}
    assert runner.aggregate([runner.score_case(case, [BIRCH, ASTER])]) == {
        "cases": 1, "scope_leaks": 0, "recall_at_5": 1.0, "recall_at_10": 1.0,
        "mrr": 0.5, "citation_coverage": 1.0}


def test_the_scope_gold_set_only_names_fixture_ids_and_has_a_negative_case():
    fx = json.loads(runner.FIXTURE_PATH.read_text())
    partners = {p["id"] for p in fx["partners"]}
    cases = runner.load_gold(runner.SCOPE_GOLD_PATH)
    for case in cases:
        if case["scope"]:
            assert case["scope"]["change_request_id"] == fx["change"]["id"]
            assert case["scope"]["partner_id"] in partners
    assert any(not c["expected"] and c.get("forbidden") for c in cases)
