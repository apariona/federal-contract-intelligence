"""Pass-through statistics for the spending-shock simulator.

Unit of analysis: an agency's incumbent cohort. For agency a and transition t-1 -> t, the cohort is
every recipient in a's ranked list at t-1. At t a cohort member is either observed (in the list) or
censored: below that year's list floor (or zero if the list was complete). We never treat censored
values as known.

  X = log(A_t / A_{t-1})            agency contract-obligation change (complete, documented)
  Y = log(C_t / C_{t-1})            incumbent-cohort obligation change, C = sum over the cohort
  Y = alpha + beta * X + e          alpha: churn drift (contracts ending), beta: cohort elasticity

beta is a log-change elasticity: a 10% rise in agency obligations goes with roughly a beta*10% rise in
the cohort's obligations relative to the drift. It is NOT the share of incremental dollars that
incumbents capture; that share is dC/dA = beta * C/A (reported separately as `dollar_capture`).
"""
from __future__ import annotations

import math

import numpy as np
import pandas as pd

LIST_LIMIT_DEFAULT, LIST_LIMIT_DOD = 100, 300
DROPOUT_POLICIES = {"zero": 0.0, "half_floor": 0.5, "floor": 1.0}


def ols(x: np.ndarray, y: np.ndarray) -> tuple[float, float, float]:
    """Simple OLS. Returns alpha, beta, classical se(beta)."""
    x, y = np.asarray(x, float), np.asarray(y, float)
    xm, ym = x.mean(), y.mean()
    sxx = ((x - xm) ** 2).sum()
    b = ((x - xm) * (y - ym)).sum() / sxx
    a = ym - b * xm
    n = len(x)
    if n <= 2:
        return float(a), float(b), float("nan")
    s2 = ((y - a - b * x) ** 2).sum() / (n - 2)
    return float(a), float(b), float(math.sqrt(s2 / sxx))


def cohort_points(ar: pd.DataFrame, agency_total: dict, fys: list[int]) -> pd.DataFrame:
    """One row per (agency, transition) with cohort aggregates under each dropout policy."""
    rows = []
    for a, g in ar.groupby("agency"):
        limit = LIST_LIMIT_DOD if a == "Department of Defense" else LIST_LIMIT_DEFAULT
        by = {fy: d.set_index("recipient_id")["amount"] for fy, d in g.groupby("fy")}
        for y0, y1 in zip(fys[:-1], fys[1:]):
            if y0 not in by or y1 not in by:
                continue
            A0, A1 = agency_total.get((a, y0)), agency_total.get((a, y1))
            if not A0 or not A1 or A0 <= 0 or A1 <= 0:
                continue
            l0, l1 = by[y0], by[y1]
            coh = l0[l0 > 0]
            if len(coh) < 5:
                continue
            floor1 = float(l1.min()) if len(l1) >= limit else 0.0
            obs = l1.reindex(coh.index)
            surv = obs.notna()
            row = {"agency": a, "fy": y1, "A0": A0, "A1": A1, "x": math.log(A1 / A0), "C0": coh.sum(),
                   "n_cohort": len(coh), "n_dropouts": int((~surv).sum()), "floor1": floor1,
                   "cohort_share0": coh.sum() / A0}
            for k, f in DROPOUT_POLICIES.items():
                c1 = obs.fillna(floor1 * f).clip(lower=0).sum()
                row[f"C1_{k}"] = c1
            s = surv & (obs > 0)
            w = coh[s] / coh[s].sum()
            row["y_v01"] = float((w * np.log(obs[s] / coh[s])).sum()) if s.sum() else np.nan  # v0.1 estimator
            row["y_survivors"] = math.log(obs[s].sum() / coh[s].sum()) if s.sum() else np.nan
            rows.append(row)
    P = pd.DataFrame(rows)
    for k in DROPOUT_POLICIES:
        P[f"y_{k}"] = np.log(P[f"C1_{k}"].clip(lower=1.0) / P.C0)
    P["y"] = P["y_half_floor"]
    return P


def bootstrap(P: pd.DataFrame, ycol: str, by: str | None, n: int = 1000, seed: int = 7) -> tuple[float, float]:
    rng = np.random.default_rng(seed)
    bs = []
    if by is None:
        for _ in range(n):
            s = P.sample(len(P), replace=True, random_state=int(rng.integers(1e9)))
            bs.append(ols(s.x.values, s[ycol].values)[1])
    else:
        groups = [d for _, d in P.groupby(by)]
        for _ in range(n):
            s = pd.concat([groups[i] for i in rng.integers(0, len(groups), len(groups))])
            if s.x.std() > 0:
                bs.append(ols(s.x.values, s[ycol].values)[1])
    return float(np.percentile(bs, 5)), float(np.percentile(bs, 95))


def trim(P: pd.DataFrame) -> pd.DataFrame:
    return P[(P.x.abs() < 1.5) & (P.y.abs() < 1.5)]


def estimate(P_all: pd.DataFrame) -> dict:
    """Main estimate + sensitivity table + heterogeneity + influence diagnostics."""
    P = trim(P_all).copy()
    a, b, se = ols(P.x.values, P.y.values)
    lo, hi = bootstrap(P, "y", "fy")
    main = {"alpha": a, "beta": b, "se": se, "lo": lo, "hi": hi, "n": len(P), "n_untrimmed": len(P_all),
            "dollar_capture": b * float((P.C0 / P.A0).median()), "cohort_share_median": float((P.C0 / P.A0).median())}

    sens = []

    def add(name, df, ycol="y", note="", by="fy"):
        df = df.dropna(subset=[ycol])
        if len(df) < 8 or df.x.std() == 0:
            return
        aa, bb, _ = ols(df.x.values, df[ycol].values)
        l, h = bootstrap(df, ycol, by, n=400)
        sens.append({"variant": name, "beta": bb, "alpha": aa, "lo": l, "hi": h, "n": len(df), "note": note})

    add("Main: cohort, dropouts at half the list floor", P, note="Year-block bootstrap 90% CI")
    add("Dropouts at zero (lower bound)", P, "y_zero", "Censored cohort members assumed to receive nothing")
    add("Dropouts at the list floor (upper bound)", P, "y_floor", "Censored cohort members assumed just below the floor")
    add("Survivors only", P, "y_survivors", "Drops censored members: survivorship-biased")
    add("v0.1 estimator (weighted mean log change, survivors)", P, "y_v01", "Estimator shipped in v0.1")
    add("No trimming of |x| or |y| >= 1.5", P_all, note="Includes reorganizations and agency collapses")
    add("Excluding DoD", P[P.agency != "Department of Defense"])
    add("Excluding FY2020-21 (COVID)", P[~P.fy.isin([2020, 2021])])
    add("Agency-cluster bootstrap CI", P, by="agency", note="Resamples agencies instead of years")
    add("Pairs bootstrap CI", P, by=None, note="Resamples agency-year points independently")
    loo_y = [ols(P[P.fy != y].x.values, P[P.fy != y].y.values)[1] for y in sorted(P.fy.unique())]
    loo_a = [ols(P[P.agency != g].x.values, P[P.agency != g].y.values)[1] for g in sorted(P.agency.unique())]
    sens.append({"variant": "Leave-one-year-out range", "beta": float(np.median(loo_y)), "lo": min(loo_y), "hi": max(loo_y),
                 "n": len(P), "note": "Min / max beta when each fiscal year is dropped"})
    sens.append({"variant": "Leave-one-agency-out range", "beta": float(np.median(loo_a)), "lo": min(loo_a), "hi": max(loo_a),
                 "n": len(P), "note": "Min / max beta when each agency is dropped"})

    # influence (Cook's distance) on the pooled fit
    X = np.column_stack([np.ones(len(P)), P.x.values])
    H = X @ np.linalg.inv(X.T @ X) @ X.T
    h = np.diag(H)
    resid = P.y.values - (a + b * P.x.values)
    s2 = (resid ** 2).sum() / (len(P) - 2)
    P["cooks"] = resid ** 2 / (2 * s2) * h / (1 - h) ** 2
    P["resid"] = resid
    infl = P[P.cooks <= 4 / len(P)]
    add("Excluding influential points (Cook's D > 4/n)", infl, note=f"Drops {len(P) - len(infl)} points")

    # agency heterogeneity: DerSimonian-Laird random effects over per-agency slopes
    per = []
    for g, d in P.groupby("agency"):
        if len(d) >= 4 and d.x.std() > 0.02:
            aa, bb, ss = ols(d.x.values, d.y.values)
            if np.isfinite(ss) and ss > 0:
                per.append({"agency": g, "beta_raw": bb, "se": ss, "n": len(d)})
    per = pd.DataFrame(per)
    wts = 1 / per.se ** 2
    b_fe = (wts * per.beta_raw).sum() / wts.sum()
    Q = float((wts * (per.beta_raw - b_fe) ** 2).sum())
    df_ = len(per) - 1
    tau2 = max(0.0, (Q - df_) / (wts.sum() - (wts ** 2).sum() / wts.sum()))
    I2 = max(0.0, (Q - df_) / Q) if Q > 0 else 0.0
    # empirical-Bayes shrinkage toward the pooled beta
    per["beta"] = (per.beta_raw / per.se ** 2 + b / max(tau2, 1e-6)) / (1 / per.se ** 2 + 1 / max(tau2, 1e-6))
    post_sd = np.sqrt(1 / (1 / per.se ** 2 + 1 / max(tau2, 1e-6)))
    per["lo"], per["hi"] = per.beta - 1.645 * post_sd, per.beta + 1.645 * post_sd
    het = {"Q": Q, "df": df_, "tau2": tau2, "tau": math.sqrt(tau2), "I2": I2, "k": len(per), "beta_fixed": float(b_fe)}
    return {"main": main, "sensitivity": pd.DataFrame(sens), "per_agency": per, "heterogeneity": het, "points": P}


def backtest(P_all: pd.DataFrame, ar: pd.DataFrame, first_target: int = 2022) -> dict:
    """Chronological out-of-sample test: for each target year T, fit on transitions < T only,
    then predict T outcomes from the realized agency change (the simulator's conditioning)."""
    P_all = P_all.copy()
    years = sorted(P_all.fy.unique())
    cohort_rows, rec_rows = [], []
    for T in [y for y in years if y >= first_target]:
        train = trim(P_all[P_all.fy < T])
        test = P_all[P_all.fy == T]
        if len(train) < 8 or test.empty:
            continue
        a, b, _ = ols(train.x.values, train.y.values)
        drift = float((train.y - train.x).mean())
        stay = float(train.y.mean() - 0)  # persistence-with-drift baseline
        for r in test.itertuples():
            g = r.A1 / r.A0
            preds = {"persistence": r.C0, "persistence_drift": r.C0 * math.exp(stay),
                     "proportional": r.C0 * g, "proportional_drift": r.C0 * g * math.exp(drift),
                     "empirical": r.C0 * math.exp(a + b * r.x)}
            for m, p in preds.items():
                cohort_rows.append({"fy": T, "agency": r.agency, "model": m, "x": r.x, "pred": p, "C0": r.C0,
                                    "A0": r.A0, "actual_lo": r.C1_zero, "actual_mid": r.C1_half_floor,
                                    "actual_hi": r.C1_floor, "beta_train": b, "alpha_train": a})
        # recipient-level ratios for predictive intervals (empirical model)
        for (ag), g in ar[ar.fy.isin([T - 1, T])].groupby("agency"):
            pt = test[test.agency == ag]
            if pt.empty:
                continue
            pt = pt.iloc[0]
            l0 = g[g.fy == T - 1].set_index("recipient_id")["amount"]
            l1 = g[g.fy == T].set_index("recipient_id")["amount"]
            l0 = l0[l0 > 0]
            fac = math.exp(a + b * pt.x)
            obs = l1.reindex(l0.index)
            for rid, a0 in l0.items():
                a1 = obs.get(rid)
                cens = a1 is None or (isinstance(a1, float) and math.isnan(a1))
                a1v = pt.floor1 * 0.5 if cens else max(float(a1), 0.0)
                rec_rows.append({"fy": T, "agency": ag, "a0": a0, "pred": a0 * fac, "actual": a1v, "censored": cens,
                                 "ratio": a1v / (a0 * fac)})
    C = pd.DataFrame(cohort_rows)
    R = pd.DataFrame(rec_rows)
    # cohort-level scores: absolute log error vs mid, and whether the prediction falls in the censoring bounds
    C["abs_log_err"] = np.abs(np.log(C.pred / C.actual_mid.clip(lower=1)))
    C["abs_err_share_A0"] = (C.pred - C.actual_mid).abs() / C.A0
    C["in_bounds"] = (C.pred >= C.actual_lo) & (C.pred <= C.actual_hi)
    summ = C.groupby("model").agg(mean_abs_log_err=("abs_log_err", "mean"), median_abs_log_err=("abs_log_err", "median"),
                                  wape=("abs_err_share_A0", "mean"), n=("abs_log_err", "size")).reset_index()
    big = C[C.x.abs() >= 0.15].groupby("model").agg(mean_abs_log_err_big=("abs_log_err", "mean"),
                                                    n_big=("abs_log_err", "size")).reset_index()
    summ = summ.merge(big, on="model", how="left")
    by_year = C.groupby(["model", "fy"]).agg(mean_abs_log_err=("abs_log_err", "mean"), n=("abs_log_err", "size")).reset_index()
    # paired comparison empirical vs proportional_drift, year-block bootstrap of the mean difference
    piv = C.pivot_table(index=["fy", "agency"], columns="model", values="abs_log_err").reset_index()
    piv["d"] = piv["empirical"] - piv["proportional_drift"]
    piv["d0"] = piv["empirical"] - piv["proportional"]
    rng = np.random.default_rng(11)
    yrs = piv.fy.unique()
    boot = lambda col: [pd.concat([piv[piv.fy == y] for y in rng.choice(yrs, len(yrs))])[col].mean() for _ in range(2000)]
    comp = []
    for col, label in (("d", "empirical minus proportional+drift"), ("d0", "empirical minus proportional (no drift)")):
        bs = boot(col)
        comp.append({"comparison": label, "mean_diff": float(piv[col].mean()), "lo": float(np.percentile(bs, 5)),
                     "hi": float(np.percentile(bs, 95)), "share_empirical_better": float((piv[col] < 0).mean()), "n": len(piv)})
    # predictive intervals for recipient outcomes, by size bucket
    R["bucket"] = pd.cut(R.a0, [0, 1e8, 1e9, np.inf], labels=["<$100M", "$100M-$1B", ">$1B"])
    q = (R.groupby("bucket", observed=True)["ratio"].quantile([0.1, 0.5, 0.9]).unstack().reset_index()
         .rename(columns={0.1: "q10", 0.5: "q50", 0.9: "q90"}))
    cover = R.groupby("bucket", observed=True).agg(n=("ratio", "size"), dropout_rate=("censored", "mean")).reset_index()
    intervals = q.merge(cover, on="bucket")
    intervals["bucket"] = intervals.bucket.astype(str)
    return {"cohort": C, "summary": summ, "by_year": by_year, "comparison": pd.DataFrame(comp),
            "intervals": intervals, "recipients": R}


def replay(C: pd.DataFrame, ar: pd.DataFrame, names: dict, eid: dict, k: int = 8) -> pd.DataFrame:
    """Largest out-of-sample agency shocks with top-incumbent detail (for the historical replay view)."""
    emp = C[C.model == "empirical"].copy()
    emp["absx"] = emp.x.abs()
    top = emp.sort_values("absx", ascending=False).head(k)
    rows = []
    for r in top.itertuples():
        g = ar[(ar.agency == r.agency) & ar.fy.isin([r.fy - 1, r.fy])]
        l0 = g[g.fy == r.fy - 1].groupby("recipient_id")["amount"].sum()
        l1 = g[g.fy == r.fy].groupby("recipient_id")["amount"].sum()
        fac_e = math.exp(r.alpha_train + r.beta_train * r.x)
        for rid, a0 in l0.sort_values(ascending=False).head(10).items():
            rows.append({"agency": r.agency, "fy": r.fy, "x": r.x, "recipient_id": rid, "entity_id": eid.get(rid),
                         "name": names.get(eid.get(rid), rid), "a0": a0, "actual": l1.get(rid), "censored": rid not in l1.index,
                         "pred_proportional": a0 * math.exp(r.x), "pred_empirical": a0 * fac_e})
    return pd.DataFrame(rows)


def classify(series: pd.Series, base_years: list[int], recent_years: list[int]) -> dict:
    """Growth-story classification for one entity's yearly obligations (NaN = not in any list: censored)."""
    s = series.sort_index()
    obs = s.dropna()
    latest_fy = s.index.max()
    latest = s.get(latest_fy)
    base = s[base_years]
    recent = s[recent_years]
    base_avg, recent_avg = base.fillna(0).mean(), recent.fillna(0).mean()
    prior3 = s[[latest_fy - 3, latest_fy - 2, latest_fy - 1]].dropna()
    prior_med = float(prior3.median()) if len(prior3) else None
    surge_ratio = (latest / prior_med) if (latest is not None and not np.isnan(latest) and prior_med and prior_med > 0) else None
    full = s.dropna()
    yoy = full.pct_change().dropna()
    last5 = yoy.tail(5)
    up_years = int((last5 > 0).sum())
    slope = se = t = None
    if len(obs) >= 5 and (obs > 0).all():
        x = np.array(obs.index, float)
        y = np.log(obs.values.astype(float))
        b, a0 = np.polyfit(x, y, 1)
        r = y - (a0 + b * x)
        se = math.sqrt((r ** 2).sum() / (len(x) - 2) / ((x - x.mean()) ** 2).sum())
        slope, t = float(b), float(b / se) if se > 0 else None
    vol = float(np.std(np.diff(np.log(obs.values.astype(float))))) if len(obs) >= 4 and (obs > 0).all() else None
    early = s[[y for y in s.index if y < min(base_years)]].dropna()
    early_avg = float(early.mean()) if len(early) else None
    if base.isna().all() and recent.notna().any():
        cat = "new_entrant"
    elif recent.isna().all():
        cat = "exited"
    elif surge_ratio is not None and surge_ratio >= 2 and up_years <= 3 and not (t is not None and t >= 3):
        cat = "recent_surge"
    elif t is not None and t >= 2 and up_years >= 3 and slope > 0.03 and len(obs) >= 6:
        cat = "sustained_growth"
    elif surge_ratio is not None and surge_ratio <= 0.5:
        cat = "recent_drop"
    elif t is not None and t <= -2 and up_years <= 2:
        cat = "sustained_decline"
    elif recent_avg > base_avg * 1.25 and early_avg and early_avg >= recent_avg * 0.9:
        cat = "rebound"
    elif vol is not None and vol > 0.6 and (t is None or abs(t) < 2):
        cat = "volatile"
    elif recent_avg > base_avg * 1.25:
        cat = "rising"
    elif recent_avg < base_avg * 0.8:
        cat = "declining"
    else:
        cat = "stable"
    return {"category": cat, "surge_ratio": surge_ratio, "prior3_median": prior_med, "up_years_last5": up_years,
            "n_transitions_last5": int(len(last5)), "trend_slope": slope, "trend_se": se, "trend_t": t,
            "volatility": vol, "early_avg": early_avg, "base_avg": float(base_avg), "recent_avg": float(recent_avg)}
