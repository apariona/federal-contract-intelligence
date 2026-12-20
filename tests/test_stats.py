"""Unit tests for pipeline/stats.py and pipeline/entities.py on synthetic data with known answers."""
import math
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "pipeline"))
import entities  # noqa: E402
import stats  # noqa: E402

FYS = list(range(2019, 2027))


def synthetic(beta: float, alpha: float = -0.1, n_agencies: int = 12, n_rec: int = 60, seed: int = 0):
    """Agencies with known cohort elasticity. Lists are complete (no truncation) so dropouts are true zeros."""
    rng = np.random.default_rng(seed)
    rows, totals = [], {}
    for a in range(n_agencies):
        A = 1e10
        amounts = rng.lognormal(16, 1.2, n_rec)
        for fy in FYS:
            if fy > FYS[0]:
                x = rng.normal(0, 0.25)
                A *= math.exp(x)
                amounts = amounts * math.exp(alpha + beta * x) * rng.lognormal(0, 0.05, n_rec)
            totals[(f"Agency {a}", fy)] = A
            for i, v in enumerate(amounts):
                rows.append({"fy": fy, "agency": f"Agency {a}", "recipient_id": f"r{a}-{i}", "amount": float(v)})
    return pd.DataFrame(rows), totals


@pytest.mark.parametrize("beta", [0.5, 1.0])
def test_cohort_elasticity_recovers_known_beta(beta):
    ar, totals = synthetic(beta)
    P = stats.cohort_points(ar, totals, FYS)
    est = stats.estimate(P)
    assert abs(est["main"]["beta"] - beta) < 0.05
    assert est["main"]["lo"] < beta < est["main"]["hi"] or abs(est["main"]["beta"] - beta) < 0.02
    assert abs(est["main"]["alpha"] - (-0.1)) < 0.03


def test_backtest_prefers_true_model():
    ar, totals = synthetic(1.0)
    P = stats.cohort_points(ar, totals, FYS)
    bt = stats.backtest(P, ar)
    s = bt["summary"].set_index("model")
    # with beta = 1 and drift, proportional+drift and empirical should both beat persistence
    assert s.loc["proportional_drift", "mean_abs_log_err"] < s.loc["persistence", "mean_abs_log_err"]
    assert s.loc["empirical", "mean_abs_log_err"] < s.loc["persistence", "mean_abs_log_err"]


def test_censoring_bounds_ordered():
    ar, totals = synthetic(0.8)
    # truncate lists to the top 20 to create censoring
    ar = ar.sort_values("amount", ascending=False).groupby(["agency", "fy"]).head(20)
    P = stats.cohort_points(ar, totals, FYS)
    assert (P.C1_zero <= P.C1_half_floor + 1e-6).all() and (P.C1_half_floor <= P.C1_floor + 1e-6).all()


def test_classify_distinguishes_surge_from_sustained():
    surge = pd.Series([100, 110, 95, 105, 100, 98, 102, 900.0], index=FYS)
    sustained = pd.Series([100, 112, 125, 141, 158, 177, 199, 223.0], index=FYS)
    base, recent = [2022, 2023, 2024], [2025, 2026]
    assert stats.classify(surge, base, recent)["category"] == "recent_surge"
    assert stats.classify(sustained, base, recent)["category"] == "sustained_growth"
    new = pd.Series([np.nan] * 6 + [300, 500.0], index=FYS)
    assert stats.classify(new, base, recent)["category"] == "new_entrant"


def test_family_rules_respect_fiscal_year_windows():
    rules = entities.load_rules()
    recs = [{"recipient_id": "a", "name": "AEROJET ROCKETDYNE, INC.", "sam_parent_id": "p1-P",
             "sam_parent_name": "AEROJET ROCKETDYNE HOLDINGS, INC."},
            {"recipient_id": "b", "name": "NORTHROP GRUMMAN SYSTEMS CORPORATION", "sam_parent_id": "p2-P",
             "sam_parent_name": "TITAN II INC"},
            {"recipient_id": "c", "name": "RAYTHEON/LOCKHEED MARTIN JAVELIN JV", "sam_parent_id": "p3-P",
             "sam_parent_name": "RTX CORPORATION"}]
    cur, owned, names, hits = entities.resolve(recs, FYS, str.title, {}, rules)
    assert names[cur["a"][0]] == "L3Harris Technologies" and cur["a"][2] == "R011"
    assert names[owned[("a", 2022)]] == "Aerojet Rocketdyne Holdings"   # before the 2023 acquisition
    assert names[owned[("a", 2023)]] == "L3Harris Technologies"
    assert names[cur["b"][0]] == "Northrop Grumman Corporation"
    assert cur["c"][1] == "sam_parent"  # joint ventures are never reassigned by name rules


def test_rules_file_is_well_formed():
    rules = entities.load_rules()
    ids = [r.rule_id for r in rules]
    assert len(ids) == len(set(ids))
    for r in rules:
        assert r.action in ("assign", "dissolve_parent")
        assert r.source.strip(), f"{r.rule_id} has no source"
        if r.action == "assign":
            assert r.family_id and r.family_name
        if r.from_fy and r.to_fy:
            assert r.from_fy <= r.to_fy
