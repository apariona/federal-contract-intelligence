"""Transform layer: data/extract.json (+ optional bulk pilot) -> data/fci.duckdb

Evidence tiers, kept explicit in the schema and the UI:
  DOCUMENTED  obligations exactly as reported to USAspending (agency, recipient, NAICS slices, transactions)
  DERIVED     deterministic computations on documented data (rollups, shares, CR4/HHI, growth, networks)
  MODELED     statistical estimates and scenario outputs (pass-through elasticity, backtests, simulator)

All money is OBLIGATIONS (commitments of funds), not outlays and not contractor revenue.
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import subprocess
import sys
import time
from pathlib import Path

import duckdb
import networkx as nx
import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import entities  # noqa: E402
import stats  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "data" / "extract.json"
DB = ROOT / "data" / "fci.duckdb"
BULK = ROOT / "data" / "bulk"

SECTOR_OF = {"31": "31-33", "32": "31-33", "33": "31-33", "44": "44-45", "45": "44-45",
             "48": "48-49", "49": "48-49"}
SECTOR_NAMES = {
    "11": "Agriculture, Forestry & Fishing", "21": "Mining, Oil & Gas", "22": "Utilities",
    "23": "Construction", "31-33": "Manufacturing", "42": "Wholesale Trade", "44-45": "Retail Trade",
    "48-49": "Transportation & Warehousing", "51": "Information", "52": "Finance & Insurance",
    "53": "Real Estate & Rental", "54": "Professional, Scientific & Technical Services",
    "55": "Management of Companies", "56": "Administrative & Support Services",
    "61": "Educational Services", "62": "Health Care & Social Assistance",
    "71": "Arts & Recreation", "72": "Accommodation & Food Services", "81": "Other Services",
    "92": "Public Administration"}
MATERIALITY = 250e6  # sector-years below this are flagged immaterial for concentration metrics

KEEP_UPPER = {"LLC", "LP", "LLP", "USA", "US", "II", "III", "IV", "IBM", "SAIC", "CACI", "GDIT", "BAE", "L3",
              "L3HARRIS", "AECOM", "KBR", "HII", "SRA", "CGI", "ICF", "MITRE", "DXC", "AT&T", "BWXT", "BWX", "NV",
              "NASA", "RTX", "JV", "PC", "PLLC", "N.A.", "AI", "IT", "SA", "AG", "SE", "AB", "BV", "ATS", "PAE",
              "DRS", "CSRA", "ASRC", "GE", "AM", "HP", "V2X", "UES", "CDM", "CH2M", "URS", "AAR", "FMC", "TRW"}
SUFFIX = {"INC": "Inc.", "INC.": "Inc.", "CORP": "Corp.", "CORP.": "Corp.", "CO": "Co.", "CO.": "Co.",
          "LTD": "Ltd.", "LTD.": "Ltd.", "PLC": "plc"}


def pretty(name: str | None) -> str:
    if not name:
        return "Unknown"
    out = []
    for w in re.split(r"(\s+)", name.strip()):
        core = w.strip(",.()")
        if w.isspace():
            out.append(" ")
        elif w.upper().rstrip(",") in SUFFIX:
            out.append(SUFFIX[w.upper().rstrip(",")] + ("," if w.endswith(",") else ""))
        elif core.upper() in KEEP_UPPER or (len(core) <= 3 and not core.isalpha()):
            out.append(w.upper())
        else:
            out.append("-".join(p[:1].upper() + p[1:].lower() for p in w.split("-")))
    s = "".join(out)
    for small in ("of", "and", "the", "for"):
        s = re.sub(rf"(?<=\s){small.capitalize()}\b", small, s)
    s = s.replace(", Inc.", " Inc.").replace(" ,", ",")
    return s[:1].upper() + s[1:]


def usd(v: float | None) -> str:
    if v is None or not np.isfinite(v):
        return "n/a"
    a = abs(v)
    s = f"${a / 1e9:.1f}B" if a >= 1e9 else f"${a / 1e6:.0f}M" if a >= 1e6 else f"${a / 1e3:.0f}K"
    return ("-" if v < 0 else "") + s


def story(c: dict, latest: int, top_agency: str | None, top_share: float | None) -> str:
    cat = c["category"]
    dep = f" {top_share:.0%} of FY{latest} obligations came from {top_agency}." if top_agency and top_share else ""
    if cat == "recent_surge":
        return (f"Surge: FY{latest} obligations of {usd(c['latest'])} are {c['surge_ratio']:.1f}x the FY{latest - 3}-{str(latest - 1)[2:]} "
                f"median ({usd(c['prior3_median'])}); up in {c['up_years_last5']} of the last {c['n_transitions_last5']} years.{dep}")
    if cat == "sustained_growth":
        return (f"Sustained growth: up in {c['up_years_last5']} of the last {c['n_transitions_last5']} years; trend "
                f"{math.expm1(c['trend_slope']):+.0%}/yr (t = {c['trend_t']:.1f}).{dep}")
    if cat == "new_entrant":
        return f"New to the top tier: no ranked-list appearance in the baseline years; recent average {usd(c['recent_avg'])}.{dep}"
    if cat == "recent_drop":
        return f"Recent drop: FY{latest} is {c['surge_ratio']:.1f}x the prior three-year median ({usd(c['prior3_median'])}).{dep}"
    if cat == "sustained_decline":
        return f"Sustained decline: trend {math.expm1(c['trend_slope']):+.0%}/yr (t = {c['trend_t']:.1f}).{dep}"
    if cat == "rebound":
        return f"Rebound: recent average {usd(c['recent_avg'])} returns toward the FY2019-21 level ({usd(c['early_avg'])}).{dep}"
    if cat == "volatile":
        return f"Lumpy: year-to-year log changes have s.d. {c['volatility']:.2f}, with no significant trend.{dep}"
    if cat == "exited":
        return "Left the top tier: absent from every ranked list in the recent years (value censored, not zero)."
    return f"{cat.capitalize()}: {usd(c['base_avg'])} -> {usd(c['recent_avg'])} average annual obligations.{dep}"


def concentration(amounts: pd.Series, net_total: float) -> dict:
    """CR4/HHI on positive amounts against D = max(net total, sum of captured positives).
    Net totals can fall below the sum of the largest recipients when other vendors are de-obligated."""
    pos = amounts[amounts > 0].sort_values(ascending=False)
    D = max(net_total, float(pos.sum()), 1.0)
    sh = (pos / D).values
    return {"cr4": float(sh[:4].sum()), "hhi_lower_bound": float((sh ** 2).sum() * 1e4), "captured_share": float(sh.sum()),
            "denominator": D, "denominator_adjusted": bool(pos.sum() > net_total), "n_competitors": int(len(pos)),
            "net_total": net_total}


def file_sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def main() -> None:
    t0 = time.time()
    raw = json.loads(SRC.read_text())
    meta = raw["meta"][0]
    fys = meta["fiscal_years"]
    latest = max(fys)
    recent_y, base_y = fys[-2:], fys[-5:-2]

    # ---------------- documented base tables ----------------
    agency = (pd.DataFrame(raw["agency_totals"]).rename(columns={"name": "agency", "code": "agency_code"})
              .groupby(["fy", "agency", "agency_code"], as_index=False)["amount"].sum())
    codes = dict(zip(agency.agency, agency.agency_code))
    scope = pd.DataFrame(raw.get("agency_totals_by_group", []))
    if len(scope):
        scope = (scope.rename(columns={"name": "agency"}).pivot_table(index=["fy", "agency"], columns="group",
                 values="amount", aggfunc="sum").reset_index().fillna(0))
    else:
        scope = agency[["fy", "agency"]].assign(awards=agency.amount, idv=0.0)

    def rec(key, extra):
        df = pd.DataFrame(raw[key])
        return df[df.recipient_id.notna()][["fy", *extra, "recipient_id", "name", "uei", "amount"]]

    ar = rec("agency_recipient", ["agency"])
    rt = rec("recipient_totals", [])
    sr = rec("sector_recipient", ["prefix"])
    sr["sector"] = sr.prefix.map(lambda p: SECTOR_OF.get(p, p))
    sr = sr.groupby(["fy", "sector", "recipient_id"], as_index=False).agg(amount=("amount", "sum"), name=("name", "first"))
    sa = pd.DataFrame(raw["sector_agency"]).rename(columns={"name": "agency"})
    sa["sector"] = sa.prefix.map(lambda p: SECTOR_OF.get(p, p))
    sa = sa.groupby(["fy", "sector", "agency"], as_index=False)["amount"].sum()
    naics = pd.DataFrame(raw["naics_totals"])[["fy", "code", "name", "amount"]]
    agency_total = {(r.agency, r.fy): r.amount for r in agency.itertuples()}

    # ---------------- entity resolution ----------------
    prof = {p["recipient_id"]: p for p in raw["profiles"]}
    names_by_rid = pd.concat([ar, rt, sr])[["recipient_id", "name"]].dropna().drop_duplicates("recipient_id")
    recs, rows = [], []
    for rid, nm in names_by_rid.itertuples(index=False):
        p = prof.get(rid, {})
        recs.append({"recipient_id": rid, "name": p.get("name") or nm, "sam_parent_id": p.get("parent_id"),
                     "sam_parent_name": p.get("parent_name")})
    amt_r = pd.concat([ar, rt]).groupby("recipient_id")["amount"].sum()
    size: dict[str, float] = {}
    for r in recs:
        v = float(amt_r.get(r["recipient_id"], 0))
        size[r["recipient_id"]] = v
        if r["sam_parent_id"]:
            size[r["sam_parent_id"]] = size.get(r["sam_parent_id"], 0) + v
    rules = entities.load_rules()
    cur, owned, ename, hits = entities.resolve(recs, fys, pretty, size, rules)
    for r in recs:
        p = prof.get(r["recipient_id"], {})
        loc, bt = p.get("location") or {}, p.get("business_types") or []
        e, method, rule = cur[r["recipient_id"]]
        rows.append({"recipient_id": r["recipient_id"], "recipient_name": pretty(r["name"]), "uei": p.get("uei"),
                     "state": loc.get("state_code"), "country": loc.get("country_code"),
                     "small_business": "small_business" in bt, "business_types": ",".join(bt),
                     "sam_parent_id": r["sam_parent_id"], "sam_parent_name": r["sam_parent_name"],
                     "sam_parent_uei": p.get("parent_uei"), "entity_id": e, "method": method, "rule_id": rule or None})
    recipient = pd.DataFrame(rows)
    eid = dict(zip(recipient.recipient_id, recipient.entity_id))
    for df in (ar, rt, sr):
        df["entity_id"] = df.recipient_id.map(eid)
    rules_df = pd.DataFrame([{"rule_id": r.rule_id, "action": r.action, "match_field": r.match_field,
                              "pattern": r.pattern.pattern, "family_id": r.family_id or None, "family_name": r.family_name or None,
                              "from_fy": r.from_fy, "to_fy": r.to_fy, "source": r.source, "note": r.note,
                              "recipients_matched": hits.get(r.rule_id, 0)} for r in rules])

    # ---------------- derived: entity facts (current basis) ----------------
    ent_agency = ar.groupby(["fy", "entity_id", "agency"], as_index=False)["amount"].sum()
    ent_sector = sr.groupby(["fy", "entity_id", "sector"], as_index=False)["amount"].sum()
    c_tot = rt.groupby(["fy", "recipient_id"])["amount"].sum()
    c_ag = ar.groupby(["fy", "recipient_id"])["amount"].sum()
    c_se = sr.groupby(["fy", "recipient_id"])["amount"].sum()
    child = pd.concat({"govwide": c_tot, "agency": c_ag, "sector": c_se}, axis=1).reset_index()
    child["is_lower_bound"] = child.govwide.isna()
    child["total"] = child.govwide.fillna(child[["agency", "sector"]].max(axis=1))
    child["entity_id"] = child.recipient_id.map(eid)
    child["entity_asowned"] = [owned.get((r, f), eid.get(r)) for r, f in zip(child.recipient_id, child.fy)]
    ent_year = child.groupby(["fy", "entity_id"], as_index=False).agg(
        total=("total", "sum"), lower_bound=("is_lower_bound", "any"), n_children=("recipient_id", "nunique"))
    attributed = ent_agency.groupby(["fy", "entity_id"])["amount"].sum().rename("agency_attributed")
    ent_year = ent_year.merge(attributed, on=["fy", "entity_id"], how="left").fillna({"agency_attributed": 0})
    ent_year["total"] = ent_year[["total", "agency_attributed"]].max(axis=1)
    ent_year_owned = child.groupby(["fy", "entity_asowned"], as_index=False)["total"].sum().rename(
        columns={"entity_asowned": "entity_id"})
    # attach each entity's as-owned series and the families its children belonged to
    owned_pairs = (child[child.entity_id != child.entity_asowned]
                   .groupby(["entity_id", "fy", "entity_asowned"], as_index=False)["total"].sum())
    owned_pairs["owner_name"] = owned_pairs.entity_asowned.map(ename)

    dep_rows = []
    tot_idx = ent_year.set_index(["fy", "entity_id"])["total"]
    for (fy, e), g in ent_agency.groupby(["fy", "entity_id"]):
        tot = max(float(tot_idx.get((fy, e), 0)), float(g.amount.clip(lower=0).sum()), 1.0)
        sh = (g.amount.clip(lower=0) / tot).values
        top = g.sort_values("amount").iloc[-1]
        dep_rows.append({"fy": fy, "entity_id": e, "n_agencies": int((g.amount > 0).sum()), "top_agency": top.agency,
                         "top_agency_share": float(max(top.amount, 0) / tot),
                         "hhi": float((sh ** 2).sum() + max(0.0, 1 - sh.sum()) ** 2 / 4),
                         "unattributed_share": float(max(0.0, 1 - sh.sum()))})
    dependence = pd.DataFrame(dep_rows)
    threshold = rt.groupby("fy")["amount"].min().rename("threshold").reset_index()
    thr = dict(zip(threshold.fy, threshold.threshold))

    # ---------------- derived: growth stories ----------------
    piv = ent_year.pivot(index="entity_id", columns="fy", values="total").reindex(columns=fys)
    piv_owned = ent_year_owned.pivot(index="entity_id", columns="fy", values="total").reindex(columns=fys)
    dep_latest = dependence[dependence.fy == latest].set_index("entity_id")
    em = []
    for e, row in piv.iterrows():
        c = stats.classify(row, base_y, recent_y)
        c["latest"] = row.get(latest)
        d = dep_latest.loc[e] if e in dep_latest.index else None
        ow = piv_owned.loc[e] if e in piv_owned.index else None
        adj = bool(ow is not None and any(abs((row.get(y) or 0) - (ow.get(y) or 0)) > 0.1 * max(row.get(y) or 0, 1)
                                           for y in fys if not (np.isnan(row.get(y, np.nan)) and np.isnan(ow.get(y, np.nan)))))
        em.append({"entity_id": e, **{k: v for k, v in c.items() if k != "latest"},
                   "delta": c["recent_avg"] - c["base_avg"],
                   "growth": (c["recent_avg"] / c["base_avg"] - 1) if c["base_avg"] > 0 else None,
                   "base_censored": bool(row[base_y].isna().any()),
                   "base_upper_bound": float(np.mean([thr[y] for y in base_y])) if row[base_y].isna().all() else None,
                   "years_observed": int(row.notna().sum()), "pro_forma_adjusted": adj,
                   "story": story(c, latest, d.top_agency if d is not None else None,
                                  d.top_agency_share if d is not None else None)})
    emerging = pd.DataFrame(em)

    # ---------------- derived: procurement concentration ----------------
    sector_year = sa.groupby(["fy", "sector"], as_index=False)["amount"].sum()
    st_idx = sector_year.set_index(["fy", "sector"])["amount"]
    comp = []
    for (fy, s), g in ent_sector.groupby(["fy", "sector"]):
        net = float(st_idx.get((fy, s), 0))
        comp.append({"fy": fy, "sector": s, "total": net, **concentration(g.amount, net), "immaterial": net < MATERIALITY})
    competition = pd.DataFrame(comp)
    vend = []
    for (fy, a), g in ent_agency.groupby(["fy", "agency"]):
        net = float(agency_total.get((a, fy), 0))
        vend.append({"fy": fy, "agency": a, **concentration(g.amount, net)})
    vendor_conc = pd.DataFrame(vend)

    # ---------------- derived: network (FY window, edges >= $5M) ----------------
    win = fys[-3:]
    ea_win = ent_agency[ent_agency.fy.isin(win)].groupby(["entity_id", "agency"], as_index=False)["amount"].sum()
    G = nx.Graph()
    for r in ea_win.itertuples():
        if r.amount >= 5e6:
            G.add_edge("A:" + r.agency, "E:" + r.entity_id, weight=float(r.amount))
    comms = nx.community.louvain_communities(G, weight="weight", seed=7, resolution=1.0)
    comm_of = {n: i for i, c in enumerate(comms) for n in c}
    pr = nx.pagerank(G, weight="weight")
    Gt = nx.Graph()
    Gt.add_edges_from((u, v) for u, v, d in G.edges(data=True) if d["weight"] >= 2.5e7)
    btw = nx.betweenness_centrality(Gt, k=min(400, len(Gt)), seed=7) if len(Gt) else {}
    labels = []
    for i, c in enumerate(comms):
        ags = sorted((n for n in c if n.startswith("A:")), key=lambda n: -G.degree(n, weight="weight"))
        ents = sorted((n for n in c if n.startswith("E:")), key=lambda n: -G.degree(n, weight="weight"))
        internal = sum(d["weight"] for u, v, d in G.edges(data=True) if comm_of[u] == i and comm_of[v] == i)
        labels.append({"community": i, "lead_agency": ags[0][2:] if ags else None,
                       "agencies": ";".join(a[2:] for a in ags), "n_entities": len(ents), "n_agencies": len(ags),
                       "volume": sum(G.degree(n, weight="weight") for n in ents), "internal_volume": internal,
                       "lead_entity": ename.get(ents[0][2:]) if ents else None})
    communities = pd.DataFrame(labels)
    node_metrics = pd.DataFrame([{"node": n, "kind": "agency" if n.startswith("A:") else "entity", "key": n[2:],
                                  "community": comm_of.get(n), "pagerank": pr.get(n, 0), "betweenness": btw.get(n, 0.0),
                                  "degree": G.degree(n), "strength": G.degree(n, weight="weight")} for n in G.nodes])

    # ---------------- derived: peers ----------------
    es_win = ent_sector[ent_sector.fy.isin(win)].groupby(["entity_id", "sector"], as_index=False)["amount"].sum()
    va = ea_win[ea_win.amount > 0].pivot(index="entity_id", columns="agency", values="amount").fillna(0)
    vs = es_win[es_win.amount > 0].pivot(index="entity_id", columns="sector", values="amount").fillna(0)
    va, vs = va.div(va.sum(axis=1), axis=0), vs.div(vs.sum(axis=1), axis=0)
    V = pd.concat([va.add_prefix("a:"), vs.add_prefix("s:")], axis=1).fillna(0)
    sz = ent_year[ent_year.fy.isin(win)].groupby("entity_id")["total"].sum()
    V = V.loc[V.index.intersection(sz.sort_values(ascending=False).index[:1500])]
    M = V.values / np.linalg.norm(V.values, axis=1, keepdims=True).clip(min=1e-12)
    S = M @ M.T
    np.fill_diagonal(S, -1)
    peers = pd.DataFrame([{"entity_id": e, "peer_id": V.index[j], "similarity": float(S[i, j])}
                          for i, e in enumerate(V.index) for j in np.argsort(-S[i])[:12]])

    # ---------------- modeled: pass-through ----------------
    P = stats.cohort_points(ar, agency_total, fys)
    est = stats.estimate(P)
    bt = stats.backtest(P, ar)
    rp = stats.replay(bt["cohort"], ar, ename, eid)
    m = est["main"]
    el_rows = [{"agency": "__global__", "beta": m["beta"], "alpha": m["alpha"], "lo": m["lo"], "hi": m["hi"], "n": m["n"],
                "se": m["se"], "beta_raw": None, "dollar_capture": m["dollar_capture"]}]
    for r in est["per_agency"].itertuples():
        el_rows.append({"agency": r.agency, "beta": r.beta, "alpha": m["alpha"], "lo": r.lo, "hi": r.hi, "n": r.n,
                        "se": r.se, "beta_raw": r.beta_raw, "dollar_capture": None})
    elasticity = pd.DataFrame(el_rows)

    # ---------------- coverage, reconciliation, provenance ----------------
    tot_fy = agency.groupby("fy")["amount"].sum()
    sc_fy = scope.groupby("fy")[["awards", "idv"]].sum()
    cov = pd.DataFrame({"fy": fys, "total_obligations": [tot_fy.get(y, 0) for y in fys],
                        "award_obligations": [sc_fy.awards.get(y, np.nan) for y in fys],
                        "idv_obligations": [sc_fy.idv.get(y, np.nan) for y in fys],
                        "govwide_top_captured": [rt[rt.fy == y].amount.sum() for y in fys],
                        "agency_edges_captured": [ar[ar.fy == y].amount.sum() for y in fys],
                        "sector_edges_captured": [sr[sr.fy == y].amount.sum() for y in fys]}).merge(threshold, on="fy")
    checks = []

    def check(name, status, detail, value=None):
        checks.append({"check": name, "status": status, "detail": detail, "value": value})

    sec_fy = sa.groupby("fy")["amount"].sum()
    worst = max(abs(sec_fy[y] / tot_fy[y] - 1) for y in fys)
    check("Sector x agency matrix sums to agency totals", "pass" if worst < 0.005 else "warn",
          f"max |difference| {worst:.3%} across FY (gap = awards with no NAICS code)", worst)
    if len(raw.get("agency_totals_by_group", [])):
        worst = max(abs((sc_fy.awards[y] + sc_fy.idv[y]) / tot_fy[y] - 1) for y in fys)
        check("Award + IDV obligations reconcile to in-scope totals", "pass" if worst < 0.005 else "warn",
              f"max |difference| {worst:.3%}", worst)
    e_sum = ar.groupby(["fy", "agency"])["amount"].sum()
    over = [(f, a) for (f, a), v in e_sum.items() if v > agency_total.get((a, f), 0) * 1.0001]
    check("Named-contractor edges never exceed agency totals", "pass" if not over else "warn",
          f"{len(over)} agency-years exceed: net totals reduced by de-obligations to vendors outside the ranked list "
          f"(verified at transaction level for HUD FY2025)" if over else "all within totals", len(over))
    adj = competition[competition.denominator_adjusted]
    check("Sector CR4 / HHI denominators", "pass" if adj.empty else "warn",
          f"{len(adj)} sector-years where captured positives exceed the net total: denominator set to captured positives "
          f"(de-obligation distortion); {int(competition.immaterial.sum())} sector-years below the {usd(MATERIALITY)} materiality floor",
          len(adj))
    check("Concentration ratios bounded", "pass" if (competition.cr4 <= 1 + 1e-9).all() and (competition.captured_share <= 1 + 1e-9).all()
          else "fail", "CR4 and captured share within [0, 1]", float(competition.cr4.max()))
    unmatched = [r.rule_id for r in rules if hits.get(r.rule_id, 0) == 0]
    check("Corporate-family rules match recipients", "pass" if not unmatched else "warn",
          f"{len(rules)} rules; unmatched: {', '.join(unmatched) or 'none'}", len(unmatched))
    pilot = BULK / "pilot_report.json"
    pilot_runs = json.loads(pilot.read_text())["runs"] if pilot.exists() else []
    for run in pilot_runs:
        rc = run["reconciliation"]
        ok = rc["total_diff_pct"] is not None and abs(rc["total_diff_pct"]) < 0.001 and \
            rc["recipients_within_0_5pct"] == rc["api_ranked_recipients"]
        check(f"Transaction-level reconciliation: {rc['agency']} FY{rc['fy']}", "pass" if ok else "warn",
              f"{rc['transactions']:,} transactions net {usd(rc['net'])} vs API {usd(rc['api_agency_total'])} "
              f"({rc['total_diff_pct']:+.4%}); {rc['recipients_within_0_5pct']}/{rc['api_ranked_recipients']} ranked recipients "
              f"within 0.5%; gross {usd(rc['gross_positive'])} less de-obligations {usd(rc['gross_negative'])}",
              rc["total_diff_pct"])
    reconciliation = pd.DataFrame(checks)

    snap = meta.get("snapshot")
    raw_files = list(((ROOT / "data" / "raw" / snap) if snap else (ROOT / "data" / "raw")).glob("*.json"))
    fetched = []
    for f in raw_files[:: max(1, len(raw_files) // 400)]:
        try:
            fetched.append(json.loads(f.read_text()).get("fetched"))
        except Exception:
            pass
    fetched = [x for x in fetched if x]
    try:
        commit = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True, text=True).stdout.strip()
        dirty = bool(subprocess.run(["git", "status", "--porcelain"], cwd=ROOT, capture_output=True, text=True).stdout.strip())
    except Exception:
        commit, dirty = None, None
    provenance = {"built_at": time.strftime("%Y-%m-%d %H:%M:%S"), "git_commit": commit, "git_dirty": dirty,
                  "extract_sha256": file_sha(SRC), "rules_sha256": file_sha(entities.RULES), "raw_responses": len(raw_files),
                  "fetched_from": time.strftime("%Y-%m-%d", time.localtime(min(fetched))) if fetched else None,
                  "fetched_to": time.strftime("%Y-%m-%d", time.localtime(max(fetched))) if fetched else None,
                  "award_types": meta.get("award_types"), "source": meta.get("source"), "snapshot": snap, "build_seconds": None}

    # ---------------- optional: transaction records from the bulk pilot ----------------
    tx = None
    pqs = sorted((BULK / "parquet").glob("*.parquet")) if (BULK / "parquet").exists() else []

    # ---------------- write ----------------
    ent = (recipient.groupby("entity_id").agg(n_children=("recipient_id", "nunique"),
           state=("state", lambda s: s.mode().iat[0] if s.notna().any() else None),
           small_business=("small_business", "all"), rule_based=("method", lambda m: bool((m == "rule").any())))
           .reset_index())
    ent["name"] = ent.entity_id.map(ename)
    ent["is_parent"] = ent.entity_id.str.endswith("-P") | ent.entity_id.str.startswith("F:")
    if DB.exists():
        DB.unlink()
    con = duckdb.connect(str(DB))
    tables = {"agency_year": agency, "agency_scope": scope, "agency_recipient": ar, "recipient_year": rt,
              "sector_agency": sa, "sector_recipient": sr, "naics_year": naics, "recipient": recipient, "entity": ent,
              "family_rules": rules_df, "entity_agency": ent_agency, "entity_sector": ent_sector, "entity_year": ent_year,
              "entity_year_asowned": ent_year_owned, "ownership_history": owned_pairs, "dependence": dependence,
              "emerging": emerging, "sector_year": sector_year, "competition": competition, "vendor_concentration": vendor_conc,
              "communities": communities, "node_metrics": node_metrics, "peers": peers, "elasticity": elasticity,
              "elasticity_points": est["points"], "elasticity_sensitivity": est["sensitivity"],
              "backtest_cohort": bt["cohort"], "backtest_summary": bt["summary"], "backtest_by_year": bt["by_year"],
              "backtest_comparison": bt["comparison"], "prediction_intervals": bt["intervals"], "replay": rp,
              "coverage": cov, "reconciliation": reconciliation,
              "sector_names": pd.DataFrame({"sector": list(SECTOR_NAMES), "sector_name": list(SECTOR_NAMES.values())})}
    for name, df in tables.items():
        con.register("t", df)
        con.execute(f"CREATE TABLE {name} AS SELECT * FROM t")
        con.unregister("t")
    if pqs:
        files = ", ".join(f"'{p.as_posix()}'" for p in pqs)
        con.execute(f"""CREATE TABLE transactions AS SELECT * FROM read_parquet([{files}], union_by_name=true)
                        WHERE award_type_code IN ('A','B','C','D') OR idv_type_code IS NOT NULL""")
        con.execute("""CREATE TABLE transactions_scope AS SELECT DISTINCT action_date_fiscal_year fy, awarding_agency_name agency
                       FROM transactions""")
        tx = con.execute("SELECT count(*) FROM transactions").fetchone()[0]
    provenance["build_seconds"] = round(time.time() - t0, 1)
    provenance["transactions_loaded"] = tx
    heur = est["heterogeneity"]
    con.execute("CREATE TABLE meta AS SELECT ? AS json", [json.dumps({
        **meta, "latest": latest, "window": win, "recent_years": recent_y, "base_years": base_y, "agency_codes": codes,
        "provenance": provenance, "heterogeneity": heur, "materiality": MATERIALITY,
        "pilot": [{k: v for k, v in r.items() if k != "reconciliation"} | {"reconciliation": r["reconciliation"]}
                  for r in pilot_runs]}, default=str)])
    con.close()
    print("built", DB, f"{provenance['build_seconds']}s", {k: len(v) for k, v in tables.items()})
    print("beta", {k: round(v, 3) if isinstance(v, float) else v for k, v in m.items()})
    print("heterogeneity", {k: round(v, 3) if isinstance(v, float) else v for k, v in heur.items()})
    print(bt["summary"].round(3).to_string())
    print(bt["comparison"].round(3).to_string())
    print(reconciliation[["check", "status", "detail"]].to_string())


if __name__ == "__main__":
    main()
