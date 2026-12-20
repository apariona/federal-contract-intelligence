"""Federal Contract Intelligence: analytics API over data/fci.duckdb (read-only).

All money is contract OBLIGATIONS. Endpoints return evidence tiers implicitly by table:
documented (agency_year, agency_recipient, sector_agency, transactions, live USAspending records),
derived (entity_*, competition, network), modeled (elasticity, backtest, simulate).
"""
from __future__ import annotations

import hashlib
import json
import math
import os
from functools import lru_cache
from pathlib import Path

import duckdb
import requests
from concurrent.futures import ThreadPoolExecutor
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

ROOT = Path(__file__).resolve().parents[1]
DB = Path(os.environ.get("FCI_DB", ROOT / "data" / "fci.duckdb"))
LIVE = ROOT / "data" / "raw" / "live"
USAS = "https://api.usaspending.gov/api/v2"
app = FastAPI(title="Federal Contract Intelligence API", version="0.2.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
_con = duckdb.connect(str(DB), read_only=True)


def _clean(v):
    return None if isinstance(v, float) and not math.isfinite(v) else v  # NaN/inf are not valid JSON


def q(sql: str, *params) -> list[dict]:
    cur = _con.cursor()
    res = cur.execute(sql, list(params))
    cols = [d[0] for d in res.description]
    return [{c: _clean(v) for c, v in zip(cols, r)} for r in res.fetchall()]


def q1(sql: str, *params):
    r = q(sql, *params)
    return r[0] if r else None


def has_table(name: str) -> bool:
    return bool(q1("SELECT count(*) n FROM duckdb_tables() WHERE table_name=?", name)["n"])


@lru_cache
def meta() -> dict:
    return json.loads(q1("SELECT json FROM meta")["json"])


def fy_or_latest(fy: int | None) -> int:
    return fy or meta()["latest"]


def ph(n: int) -> str:
    return ",".join("?" * n) or "NULL"


# ------------------------------------------------------------------ meta / overview
def briefing(m: dict) -> dict:
    """Headline findings for the landing view. Every number is computed here from the database, never typed in."""
    fy = m["latest"]
    tot = q1("SELECT total_obligations t FROM coverage WHERE fy=?", fy)["t"]
    top = q1("""WITH r AS (SELECT total, row_number() OVER (ORDER BY total DESC) rk FROM entity_year WHERE fy=?)
                SELECT sum(total) FILTER (WHERE rk<=10) t10, sum(total) FILTER (WHERE rk<=100) t100 FROM r""", fy)
    dod = q1("SELECT amount FROM agency_year WHERE fy=? AND agency='Department of Defense'", fy)["amount"]
    dep = q1("""WITH r AS (SELECT y.entity_id, d.top_agency_share s, row_number() OVER (ORDER BY y.total DESC) rk
                FROM entity_year y JOIN dependence d USING(entity_id, fy) WHERE y.fy=? AND NOT y.lower_bound)
                SELECT count(*) FILTER (WHERE s>0.8) n80, count(*) n FROM r WHERE rk<=100""", fy)
    bt = {r["model"]: r for r in q("SELECT * FROM backtest_summary")}
    cmp = q1("SELECT * FROM backtest_comparison WHERE comparison LIKE 'empirical minus proportional+drift%'")
    em = {r["entity_id"]: r for r in q("""SELECT m.entity_id, e.name, m.category, m.surge_ratio, m.trend_t, m.up_years_last5
                                          FROM emerging m JOIN entity e USING(entity_id)
                                          WHERE e.name IN ('General Dynamics Corp.', 'Fisher Sand & Gravel Co.')""")}
    rec = q("SELECT * FROM reconciliation")
    pilot = [p["reconciliation"] for p in m.get("pilot", [])]
    return {
        "fy": fy, "total": tot, "top10": top["t10"], "top100": top["t100"], "dod": dod,
        "dependent_80": dep["n80"], "dependent_n": dep["n"],
        "backtest": {"n": bt["empirical"]["n"], "best": min(bt.values(), key=lambda r: r["mean_abs_log_err"])["model"],
                     "prop_drift": bt["proportional_drift"]["mean_abs_log_err"], "empirical": bt["empirical"]["mean_abs_log_err"],
                     "persistence": bt["persistence"]["mean_abs_log_err"], "diff": cmp["mean_diff"], "lo": cmp["lo"], "hi": cmp["hi"]},
        "growth": list(em.values()),
        "checks": {"pass": sum(r["status"] == "pass" for r in rec), "warn": sum(r["status"] == "warn" for r in rec),
                   "fail": sum(r["status"] == "fail" for r in rec),
                   "rules": q1("SELECT count(*) n FROM family_rules")["n"],
                   "family_agreement": [{"agency": p["agency"], "share": p.get("resolved_family_agrees_share")} for p in pilot]},
    }


@app.get("/api/meta")
def get_meta():
    m = meta()
    return {**m,
            "agencies": q("SELECT agency, sum(amount) amount FROM agency_year WHERE fy=? GROUP BY 1 ORDER BY 2 DESC", m["latest"]),
            "sectors": q("""SELECT s.sector, n.sector_name, sum(amount) amount FROM sector_year s
                            JOIN sector_names n USING(sector) WHERE fy=? GROUP BY 1,2 ORDER BY 3 DESC""", m["latest"]),
            "coverage": q("SELECT * FROM coverage ORDER BY fy"),
            "reconciliation": q("SELECT * FROM reconciliation"),
            "family_rules": q("SELECT * FROM family_rules ORDER BY rule_id"),
            "transactions_scope": q("SELECT * FROM transactions_scope") if has_table("transactions_scope") else [],
            "briefing": briefing(m)}


@app.get("/api/overview")
def overview(fy: int | None = None):
    fy = fy_or_latest(fy)
    trend = q("""SELECT c.fy, c.total_obligations amount, c.award_obligations, c.idv_obligations FROM coverage c ORDER BY fy""")
    total = next((t["amount"] for t in trend if t["fy"] == fy), 0)
    prev = next((t["amount"] for t in trend if t["fy"] == fy - 1), None)
    return {
        "fy": fy, "total": total, "prev_total": prev, "trend": trend,
        "agencies": q("""SELECT a.agency, a.amount, p.amount prev FROM agency_year a
                         LEFT JOIN agency_year p ON p.agency=a.agency AND p.fy=a.fy-1
                         WHERE a.fy=? ORDER BY a.amount DESC LIMIT 15""", fy),
        "entities": q("""SELECT y.entity_id, e.name, y.total amount, p.total prev, d.top_agency, d.top_agency_share, m.category
                         FROM entity_year y JOIN entity e USING(entity_id)
                         LEFT JOIN entity_year p ON p.entity_id=y.entity_id AND p.fy=y.fy-1
                         LEFT JOIN dependence d ON d.entity_id=y.entity_id AND d.fy=y.fy
                         LEFT JOIN emerging m ON m.entity_id=y.entity_id
                         WHERE y.fy=? ORDER BY y.total DESC LIMIT 20""", fy),
        "sectors": q("""SELECT s.sector, n.sector_name, s.amount, p.amount prev FROM sector_year s
                        JOIN sector_names n USING(sector)
                        LEFT JOIN sector_year p ON p.sector=s.sector AND p.fy=s.fy-1
                        WHERE s.fy=? ORDER BY s.amount DESC""", fy),
        "concentration": q1("""WITH r AS (SELECT total, row_number() OVER (ORDER BY total DESC) rk FROM entity_year WHERE fy=?)
                               SELECT sum(total) FILTER (WHERE rk<=10) top10, sum(total) FILTER (WHERE rk<=100) top100 FROM r""", fy),
        "coverage": q1("SELECT * FROM coverage WHERE fy=?", fy),
    }


# ------------------------------------------------------------------ network
def _nodes(fy: int, ent_ids: list[str], edges: list[dict]) -> list[dict]:
    ags = sorted({e["agency"] for e in edges})
    agn = q(f"""SELECT a.agency, a.amount total, m.community, m.pagerank FROM agency_year a
               LEFT JOIN node_metrics m ON m.kind='agency' AND m.key=a.agency
               WHERE a.fy=? AND a.agency IN ({ph(len(ags))})""", fy, *ags) if ags else []
    ents = q(f"""SELECT y.entity_id, e.name, y.total, m.community, m.pagerank, m.betweenness, m.degree
                FROM entity_year y JOIN entity e USING(entity_id)
                LEFT JOIN node_metrics m ON m.kind='entity' AND m.key=y.entity_id
                WHERE y.fy=? AND y.entity_id IN ({ph(len(ent_ids))})""", fy, *ent_ids) if ent_ids else []
    linked = {e["entity_id"] for e in edges}
    nodes = [{"id": "A:" + a["agency"], "kind": "agency", "label": a["agency"], "value": a["total"],
              "community": a["community"], "pagerank": a["pagerank"]} for a in agn]
    nodes += [{"id": "E:" + e["entity_id"], "kind": "entity", "label": e["name"], "value": e["total"], "community": e["community"],
               "pagerank": e["pagerank"], "betweenness": e["betweenness"], "degree": e["degree"]}
              for e in ents if e["entity_id"] in linked]
    return nodes


@app.get("/api/network")
def network(fy: int | None = None, agency: str | None = None, sector: str | None = None,
            top: int = Query(120, le=400), min_edge: float = 2.5e7, focus: str | None = None):
    """Documented agency->contractor obligation edges for one fiscal year.
    focus='E:<entity_id>' or 'A:<agency>' returns that node's ego network instead."""
    fy = fy_or_latest(fy)
    m = meta()
    comms = q("SELECT * FROM communities ORDER BY volume DESC")
    ctx = {"fy": fy, "communities": comms, "community_window": m["window"], "community_min_edge": 5e6}
    if focus and focus.startswith("E:"):
        e = focus[2:]
        own = q("SELECT entity_id, agency, amount FROM entity_agency WHERE fy=? AND entity_id=? AND amount>0", fy, e)
        ags = [r["agency"] for r in own]
        co = q(f"""SELECT entity_id, agency, amount FROM (SELECT *, row_number() OVER (PARTITION BY agency ORDER BY amount DESC) rk
                  FROM entity_agency WHERE fy=? AND agency IN ({ph(len(ags))}) AND entity_id<>?) WHERE rk<=8""",
               fy, *ags, e) if ags else []
        edges = own + co
        ids = sorted({r["entity_id"] for r in edges})
        return {**ctx, "focus": focus, "nodes": _nodes(fy, ids, edges),
                "links": [{"source": "E:" + r["entity_id"], "target": "A:" + r["agency"], "value": r["amount"]} for r in edges]}
    if focus and focus.startswith("A:"):
        a = focus[2:]
        tops = q("SELECT entity_id FROM entity_agency WHERE fy=? AND agency=? ORDER BY amount DESC LIMIT 40", fy, a)
        ids = [r["entity_id"] for r in tops]
        edges = q(f"""SELECT entity_id, agency, amount FROM entity_agency WHERE fy=? AND entity_id IN ({ph(len(ids))})
                     AND (agency=? OR amount>=?)""", fy, *ids, a, min_edge) if ids else []
        return {**ctx, "focus": focus, "nodes": _nodes(fy, ids, edges),
                "links": [{"source": "E:" + r["entity_id"], "target": "A:" + r["agency"], "value": r["amount"]} for r in edges]}
    params: list = [fy]
    filt = ""
    if agency:
        filt += " AND entity_id IN (SELECT entity_id FROM entity_agency WHERE fy=? AND agency=?)"
        params += [fy, agency]
    if sector:
        filt += " AND entity_id IN (SELECT entity_id FROM entity_sector WHERE fy=? AND sector=? AND amount>1e6)"
        params += [fy, sector]
    ids = [r["entity_id"] for r in q(f"SELECT entity_id FROM entity_year WHERE fy=? {filt} ORDER BY total DESC LIMIT {int(top)}", *params)]
    edges = q(f"""SELECT entity_id, agency, amount FROM entity_agency WHERE fy=? AND amount>=? AND entity_id IN ({ph(len(ids))})""",
              fy, min_edge, *ids) if ids else []
    return {**ctx, "focus": None, "nodes": _nodes(fy, ids, edges),
            "links": [{"source": "E:" + r["entity_id"], "target": "A:" + r["agency"], "value": r["amount"]} for r in edges]}


# ------------------------------------------------------------------ search / profiles
@app.get("/api/search")
def search(q_: str = Query(..., alias="q", min_length=2)):
    like = f"%{q_.upper()}%"
    ents = q("""SELECT e.entity_id id, e.name, 'entity' kind, coalesce(sum(y.total),0) amount
                FROM entity e LEFT JOIN entity_year y USING(entity_id)
                WHERE upper(e.name) LIKE ? OR e.entity_id IN (SELECT entity_id FROM recipient
                      WHERE upper(recipient_name) LIKE ? OR uei = ?)
                GROUP BY 1,2 ORDER BY amount DESC LIMIT 12""", like, like, q_.upper())
    ags = q("""SELECT agency id, agency name, 'agency' kind, sum(amount) amount FROM agency_year
               WHERE upper(agency) LIKE ? GROUP BY 1 ORDER BY 4 DESC LIMIT 5""", like)
    secs = q("SELECT sector id, sector_name name, 'sector' kind, 0 amount FROM sector_names WHERE upper(sector_name) LIKE ? LIMIT 5", like)
    return ags + secs + ents


@app.get("/api/entity/{entity_id}")
def entity(entity_id: str):
    e = q1("SELECT * FROM entity WHERE entity_id=?", entity_id)
    if not e:
        raise HTTPException(404, "unknown entity")
    m = meta()
    children = q("""SELECT r.recipient_id, r.recipient_name, r.uei, r.state, r.small_business, r.sam_parent_name, r.method, r.rule_id,
                    (SELECT sum(amount) FROM recipient_year y WHERE y.recipient_id=r.recipient_id AND fy=?) latest
                    FROM recipient r WHERE entity_id=? ORDER BY latest DESC NULLS LAST LIMIT 60""", m["latest"], entity_id)
    rule_ids = sorted({c["rule_id"] for c in children if c["rule_id"]})
    return {
        "entity": e, "children": children,
        "methods": q("SELECT method, rule_id, count(*) n FROM recipient WHERE entity_id=? GROUP BY ALL ORDER BY n DESC", entity_id),
        "rules": q(f"SELECT * FROM family_rules WHERE rule_id IN ({ph(len(rule_ids))}) OR family_id=?", *rule_ids, entity_id),
        "trend": q("SELECT fy, total, lower_bound, agency_attributed FROM entity_year WHERE entity_id=? ORDER BY fy", entity_id),
        "trend_asowned": q("SELECT fy, total FROM entity_year_asowned WHERE entity_id=? ORDER BY fy", entity_id),
        "ownership_history": q("SELECT fy, entity_asowned, owner_name, total FROM ownership_history WHERE entity_id=? ORDER BY fy",
                               entity_id),
        "agencies": q("SELECT fy, agency, amount FROM entity_agency WHERE entity_id=? ORDER BY fy, amount DESC", entity_id),
        "sectors": q("""SELECT fy, s.sector, n.sector_name, amount FROM entity_sector s JOIN sector_names n USING(sector)
                        WHERE entity_id=? ORDER BY fy, amount DESC""", entity_id),
        "dependence": q("SELECT * FROM dependence WHERE entity_id=? ORDER BY fy", entity_id),
        "network": q1("""SELECT m.*, c.lead_agency, c.lead_entity, c.n_entities FROM node_metrics m
                         LEFT JOIN communities c USING(community) WHERE kind='entity' AND key=?""", entity_id),
        "network_rank": q1("""SELECT count(*) FILTER (WHERE pagerank > (SELECT pagerank FROM node_metrics
                              WHERE kind='entity' AND key=?)) + 1 rank, count(*) n FROM node_metrics WHERE kind='entity'""", entity_id),
        "emerging": q1("SELECT * FROM emerging WHERE entity_id=?", entity_id),
        "peers": q("""SELECT p.peer_id entity_id, e.name, p.similarity, y.total latest
                      FROM peers p JOIN entity e ON e.entity_id=p.peer_id
                      LEFT JOIN entity_year y ON y.entity_id=p.peer_id AND y.fy=?
                      WHERE p.entity_id=? ORDER BY similarity DESC""", m["latest"], entity_id),
    }


@app.get("/api/agency/{agency}")
def agency(agency: str, fy: int | None = None):
    fy = fy_or_latest(fy)
    trend = q("""SELECT a.fy, a.amount, s.awards, s.idv FROM agency_year a LEFT JOIN agency_scope s USING(fy, agency)
                 WHERE agency=? ORDER BY fy""", agency)
    if not trend:
        raise HTTPException(404, "unknown agency")
    vc = q1("SELECT * FROM vendor_concentration WHERE agency=? AND fy=?", agency, fy)
    denom = (vc or {}).get("denominator") or 1
    return {
        "agency": agency, "fy": fy, "trend": trend,
        "top": q("""SELECT a.entity_id, e.name, a.amount, y.total entity_total, a.amount / y.total share_of_entity, a.amount / ? share
                    FROM entity_agency a JOIN entity e USING(entity_id) JOIN entity_year y ON y.entity_id=a.entity_id AND y.fy=a.fy
                    WHERE a.agency=? AND a.fy=? ORDER BY a.amount DESC LIMIT 40""", denom, agency, fy),
        "vendor_concentration": vc,
        "captive": q("""SELECT a.entity_id, e.name, a.amount, a.amount / y.total share_of_entity
                        FROM entity_agency a JOIN entity e USING(entity_id) JOIN entity_year y ON y.entity_id=a.entity_id AND y.fy=a.fy
                        WHERE a.agency=? AND a.fy=? AND a.amount>5e7 AND NOT y.lower_bound
                        ORDER BY share_of_entity DESC, a.amount DESC LIMIT 15""", agency, fy),
        "sectors": q("""SELECT s.sector, n.sector_name, s.amount FROM sector_agency s JOIN sector_names n USING(sector)
                        WHERE agency=? AND fy=? ORDER BY amount DESC""", agency, fy),
        "elasticity": q1("SELECT * FROM elasticity WHERE agency=?", agency),
        "has_transactions": bool(has_table("transactions_scope") and q1("SELECT count(*) n FROM transactions_scope WHERE agency=? AND fy=?",
                                                                       agency, fy)["n"]),
    }


# ------------------------------------------------------------------ emerging / sectors
@app.get("/api/emerging")
def emerging(category: str | None = None, min_recent: float = 5e7, limit: int = 60):
    m = meta()
    filt, params = "", [min_recent]
    if category:
        filt, params = " AND category=?", [min_recent, category]
    rows = q(f"""SELECT m.*, e.name, d.top_agency, d.top_agency_share, x.sector top_sector, n.sector_name
                FROM emerging m JOIN entity e USING(entity_id)
                LEFT JOIN dependence d ON d.entity_id=m.entity_id AND d.fy={m['latest']}
                LEFT JOIN (SELECT entity_id, sector FROM entity_sector WHERE fy={m['latest']}
                           QUALIFY row_number() OVER (PARTITION BY entity_id ORDER BY amount DESC)=1) x ON x.entity_id=m.entity_id
                LEFT JOIN sector_names n ON n.sector=x.sector
                WHERE greatest(recent_avg, base_avg) >= ? {filt} ORDER BY delta DESC""", *params)
    gainers = [r for r in rows if r["delta"] > 0][:limit]
    losers = sorted([r for r in rows if r["delta"] < 0], key=lambda r: r["delta"])[:limit]
    ids = [r["entity_id"] for r in gainers + losers]
    sparks: dict = {}
    for r in (q(f"SELECT entity_id, fy, total FROM entity_year WHERE entity_id IN ({ph(len(ids))}) ORDER BY fy", *ids) if ids else []):
        sparks.setdefault(r["entity_id"], []).append([r["fy"], r["total"]])
    b, rc = m["base_years"], m["recent_years"]
    sector_shift = q(f"""WITH t AS (SELECT fy, sum(amount) tot FROM sector_year GROUP BY fy)
        SELECT s.sector, n.sector_name,
          avg(s.amount) FILTER (WHERE s.fy IN ({','.join(map(str, b))})) base,
          avg(s.amount) FILTER (WHERE s.fy IN ({','.join(map(str, rc))})) recent,
          avg(s.amount/t.tot) FILTER (WHERE s.fy IN ({','.join(map(str, b))})) base_share,
          avg(s.amount/t.tot) FILTER (WHERE s.fy IN ({','.join(map(str, rc))})) recent_share
        FROM sector_year s JOIN t USING(fy) JOIN sector_names n USING(sector) GROUP BY 1,2 ORDER BY recent-base DESC""")
    counts = q("SELECT category, count(*) n FROM emerging WHERE greatest(recent_avg, base_avg) >= ? GROUP BY 1 ORDER BY 2 DESC, 1", min_recent)
    return {"base_years": b, "recent_years": rc, "gainers": gainers, "losers": losers, "sparks": sparks,
            "sector_shift": sector_shift, "counts": counts}


@app.get("/api/sector/{sector}")
def sector(sector: str, fy: int | None = None):
    fy = fy_or_latest(fy)
    name = q1("SELECT sector_name FROM sector_names WHERE sector=?", sector)
    if not name:
        raise HTTPException(404, "unknown sector")
    leaders = q("""SELECT s.entity_id, e.name, s.amount, c.denominator, s.amount / c.denominator share,
                   p.amount prev, p.amount / pc.denominator prev_share
                   FROM entity_sector s JOIN entity e USING(entity_id)
                   JOIN competition c ON c.sector=s.sector AND c.fy=s.fy
                   LEFT JOIN entity_sector p ON p.entity_id=s.entity_id AND p.sector=s.sector AND p.fy=s.fy-1
                   LEFT JOIN competition pc ON pc.sector=s.sector AND pc.fy=s.fy-1
                   WHERE s.sector=? AND s.fy=? AND s.amount>0 ORDER BY s.amount DESC LIMIT 25""", sector, fy)
    ids = [r["entity_id"] for r in leaders[:8]]
    share_trend = q(f"""SELECT s.fy, s.entity_id, e.name, s.amount / c.denominator share FROM entity_sector s
                       JOIN entity e USING(entity_id) JOIN competition c ON c.sector=s.sector AND c.fy=s.fy
                       WHERE s.sector=? AND s.entity_id IN ({ph(len(ids))}) ORDER BY s.fy""", sector, *ids) if ids else []
    lo, hi = (sector.split("-") + [sector])[:2]
    return {"sector": sector, "sector_name": name["sector_name"], "fy": fy,
            "competition": q("SELECT * FROM competition WHERE sector=? ORDER BY fy", sector),
            "agencies": q("SELECT agency, amount FROM sector_agency WHERE sector=? AND fy=? ORDER BY amount DESC LIMIT 12", sector, fy),
            "leaders": leaders, "share_trend": share_trend,
            "naics": q("""SELECT code, name, amount FROM naics_year WHERE fy=? AND substr(code,1,2) BETWEEN ? AND ?
                          ORDER BY amount DESC LIMIT 12""", fy, lo[:2], hi[:2])}


@app.get("/api/sectors")
def sectors():
    return q("""SELECT c.*, n.sector_name FROM competition c JOIN sector_names n USING(sector) ORDER BY sector, fy""")


# ------------------------------------------------------------------ simulator
class Shock(BaseModel):
    agency: str
    pct: float  # change in the agency's contract obligations, e.g. -10


class SimRequest(BaseModel):
    shocks: list[Shock]
    mode: str = "proportional"  # "proportional" (beta = 1) or "empirical" (historical incumbent elasticity)


def _interval(amount: float) -> dict:
    b = "<$100M" if amount < 1e8 else "$100M-$1B" if amount < 1e9 else ">$1B"
    return q1("SELECT * FROM prediction_intervals WHERE bucket=?", b) or {"q10": None, "q90": None}


@app.post("/api/simulate")
def simulate(req: SimRequest):
    """MODELED. First-order pass-through of agency contract-obligation shocks.

    Effect (vs. a no-shock counterfactual) on contractor e:  sum_a v_ea * (g_a ** beta_a - 1), g_a = 1 + shock_a,
    with v_ea = documented baseline-FY obligations from agency a. The churn drift alpha cancels in the effect.
    Two uncertainties are reported separately:
      coefficient  - beta's 90% CI (empirical mode only)
      predictive   - 80% interval for next-year obligations from the shocked agencies, from out-of-sample
                     backtest residuals (includes normal contract churn, which usually dominates)."""
    m = meta()
    fy = m["latest"]
    el = {r["agency"]: r for r in q("SELECT * FROM elasticity")}
    g = el["__global__"]
    shocks = {s.agency: max(-100.0, s.pct) / 100 for s in req.shocks if s.pct}
    if not shocks:
        return {"entities": [], "sectors": [], "agencies": [], "total_delta": 0, "attributed_delta": 0, "decomposition": None}

    def beta(a):
        r = el.get(a, g)
        if req.mode == "proportional":
            return 1.0, r["lo"], r["hi"]  # report the empirical CI as the alternative
        return r["beta"], r["lo"], r["hi"]

    def factor(s, b):
        return (1 + s) ** b if 1 + s > 0 else 0.0

    ag_rows = []
    for a, s in shocks.items():
        base = q1("SELECT amount FROM agency_year WHERE agency=? AND fy=?", a, fy)
        b, lo, hi = beta(a)
        ag_rows.append({"agency": a, "shock": s, "baseline": base["amount"] if base else 0, "beta": b, "beta_lo": lo, "beta_hi": hi,
                        "beta_source": "assumption (beta = 1)" if req.mode == "proportional" else
                        ("agency estimate, shrunk to pooled" if a in el else "pooled estimate"),
                        "delta": (base["amount"] if base else 0) * s})
    agencies = list(shocks)
    edges = q(f"""SELECT a.entity_id, e.name, a.agency, a.amount, y.total, y.lower_bound
                 FROM entity_agency a JOIN entity e USING(entity_id) JOIN entity_year y ON y.entity_id=a.entity_id AND y.fy=a.fy
                 WHERE a.fy=? AND a.agency IN ({ph(len(agencies))}) AND a.amount>0""", fy, *agencies)
    alpha = g["alpha"] or 0.0
    ents: dict[str, dict] = {}
    named_prop = 0.0
    for r in edges:
        s = shocks[r["agency"]]
        b, lo, hi = beta(r["agency"])
        v = r["amount"]
        f, flo, fhi = factor(s, b), factor(s, lo), factor(s, hi)
        iv = _interval(v)
        d = ents.setdefault(r["entity_id"], {"entity_id": r["entity_id"], "name": r["name"], "baseline": r["total"],
                                             "lower_bound": r["lower_bound"], "delta": 0.0, "coef_lo": 0.0, "coef_hi": 0.0,
                                             "exposed": 0.0, "pred_lo": 0.0, "pred_mid": 0.0, "pred_hi": 0.0,
                                             "cf_lo": 0.0, "cf_hi": 0.0, "by_agency": {}})
        d["delta"] += v * (f - 1)
        a_, b_ = sorted([v * (flo - 1), v * (fhi - 1)])
        d["coef_lo"] += a_
        d["coef_hi"] += b_
        d["exposed"] += v
        named_prop += v * s
        if iv.get("q10") is not None:
            d["pred_lo"] += v * f * iv["q10"]
            d["pred_mid"] += v * f * iv["q50"]
            d["pred_hi"] += v * f * iv["q90"]
            d["cf_lo"] += v * iv["q10"]
            d["cf_hi"] += v * iv["q90"]
        d["by_agency"][r["agency"]] = v
    out = sorted(ents.values(), key=lambda d: abs(d["delta"]), reverse=True)
    for d in out:
        d["pct_of_obligations"] = d["delta"] / d["baseline"] if d["baseline"] else None
        d["effect_within_churn"] = bool(d["cf_lo"] <= d["exposed"] + d["delta"] <= d["cf_hi"]) if d["cf_hi"] else None
        half = (d["cf_hi"] - d["cf_lo"]) / 2
        d["churn_ratio"] = abs(d["delta"]) / half if half > 0 else None  # 1.0 = effect as large as a typical year's swing
    secs = q(f"""SELECT s.sector, n.sector_name, s.agency, s.amount, y.amount sector_total
                FROM sector_agency s JOIN sector_names n USING(sector) JOIN sector_year y ON y.sector=s.sector AND y.fy=s.fy
                WHERE s.fy=? AND s.agency IN ({ph(len(agencies))})""", fy, *agencies)
    sec: dict[str, dict] = {}
    for r in secs:
        b, _, _ = beta(r["agency"])
        d = sec.setdefault(r["sector"], {"sector": r["sector"], "sector_name": r["sector_name"], "baseline": r["sector_total"], "delta": 0.0})
        d["delta"] += max(r["amount"], 0) * (factor(shocks[r["agency"]], b) - 1)
    sectors_out = sorted(sec.values(), key=lambda d: abs(d["delta"]), reverse=True)
    for d in sectors_out:
        d["pct"] = d["delta"] / d["baseline"] if d["baseline"] else None
    total = sum(r["delta"] for r in ag_rows)
    attributed = sum(d["delta"] for d in out)
    within = [d for d in out if d["effect_within_churn"] is not None]
    ratios = sorted(d["churn_ratio"] for d in out if d["churn_ratio"] is not None and d["exposed"] >= 1e7)
    return {"fy": fy, "mode": req.mode, "agencies": ag_rows, "entities": out[:150], "n_entities": len(out),
            "sectors": sectors_out, "global_beta": g, "alpha": alpha,
            "total_delta": total, "attributed_delta": attributed,
            "decomposition": {"total": total, "named_proportional": named_prop, "named_modeled": attributed,
                              "elasticity_gap": attributed - named_prop, "outside_named": total - named_prop},
            "share_within_churn": (sum(d["effect_within_churn"] for d in within) / len(within)) if within else None,
            "median_churn_ratio": ratios[len(ratios) // 2] if ratios else None,
            "intervals": q("SELECT * FROM prediction_intervals")}


# ------------------------------------------------------------------ validation
@app.get("/api/validation")
def validation():
    m = meta()
    return {"main": q1("SELECT * FROM elasticity WHERE agency='__global__'"),
            "per_agency": q("SELECT * FROM elasticity WHERE agency<>'__global__' ORDER BY beta"),
            "heterogeneity": m.get("heterogeneity"),
            "sensitivity": q("SELECT * FROM elasticity_sensitivity"),
            "points": q("SELECT agency, fy, x, y, y_zero, y_floor, y_survivors, n_cohort, n_dropouts, cooks, resid FROM elasticity_points"),
            "summary": q("SELECT * FROM backtest_summary ORDER BY mean_abs_log_err"),
            "by_year": q("SELECT * FROM backtest_by_year ORDER BY fy, model"),
            "comparison": q("SELECT * FROM backtest_comparison"),
            "intervals": q("SELECT * FROM prediction_intervals"),
            "replay_cases": q("""SELECT agency, fy, any_value(x) x, count(*) n FROM replay GROUP BY 1,2 ORDER BY abs(any_value(x)) DESC"""),
            "replay_cohort": q("""SELECT * FROM backtest_cohort WHERE (agency, fy) IN (SELECT agency, fy FROM replay)
                                  AND model IN ('proportional','proportional_drift','empirical','persistence')"""),
            "replay": q("SELECT * FROM replay ORDER BY agency, fy, a0 DESC")}


@app.get("/api/elasticity")
def elasticity():
    return {"estimates": q("SELECT * FROM elasticity ORDER BY n DESC"),
            "points": q("SELECT agency, fy, x, y, cooks FROM elasticity_points")}


# ------------------------------------------------------------------ drill-down (documented records)
def _live(path: str, body: dict) -> dict:
    """POST to USAspending with an on-disk cache (data/raw/live). Records are documented source data."""
    LIVE.mkdir(parents=True, exist_ok=True)
    key = hashlib.sha1(json.dumps([path, body], sort_keys=True).encode()).hexdigest()[:20]
    cp = LIVE / f"{key}.json"
    if cp.exists():
        return json.loads(cp.read_text())
    r = requests.post(f"{USAS}/{path}", json=body, timeout=60)
    r.raise_for_status()
    data = r.json()
    cp.write_text(json.dumps(data))
    return data


@app.get("/api/awards")
def awards(entity: str | None = None, agency: str | None = None, fy: int | None = None, level: str = "transactions",
           limit: int = Query(25, le=100)):
    """Contract-level drill-down. Prefers local bulk-archive transactions (sha256-recorded files) when the
    agency-year is covered, otherwise live USAspending search results. Every row links to its source page."""
    fy = fy_or_latest(fy)
    m = meta()
    ueis = [r["uei"] for r in q("SELECT DISTINCT uei FROM recipient WHERE entity_id=? AND uei IS NOT NULL", entity)][:50] if entity else []
    if entity and not ueis:
        return {"source": None, "rows": [], "note": "No UEIs on record for this family."}
    local = agency and has_table("transactions_scope") and q1("SELECT count(*) n FROM transactions_scope WHERE agency=? AND fy=?",
                                                              agency, fy)["n"]
    if local:
        filt, params = "", [agency, fy]
        if ueis:
            filt = f" AND recipient_uei IN ({ph(len(ueis))})"
            params += ueis
        rows = q(f"""SELECT award_id_piid award_id, modification_number modification, action_date, federal_action_obligation amount,
                    recipient_name, awarding_sub_agency_name sub_agency, naics_code, product_or_service_code psc,
                    transaction_description description, action_type_description action_type, usaspending_permalink url
                    FROM transactions WHERE awarding_agency_name=? AND action_date_fiscal_year=? {filt}
                    ORDER BY abs(federal_action_obligation) DESC LIMIT {int(limit)}""", *params)
        pilot = next((p for p in m.get("pilot", []) if p["reconciliation"]["agency"] == agency and p["fiscal_year"] == fy), {})
        return {"source": "bulk_archive", "file": pilot.get("zip"), "sha256": pilot.get("zip_sha256"), "rows": rows, "level": "transactions"}
    base = {"time_period": [{"start_date": f"{fy - 1}-10-01", "end_date": f"{fy}-09-30"}], "award_type_codes": ["A", "B", "C", "D"]}
    if agency:
        base["agencies"] = [{"type": "awarding", "tier": "toptier", "name": agency}]
    # USAspending times out (503) on large recipient lists: query UEIs in chunks of 10 and merge.
    chunks = [ueis[i:i + 10] for i in range(0, len(ueis), 10)] or [[]]

    def run(chunk):
        f = {**base, **({"recipient_search_text": chunk} if chunk else {})}
        if level == "awards":
            d = _live("search/spending_by_award/", {"filters": f, "limit": limit, "sort": "Award Amount", "order": "desc",
                      "fields": ["Award ID", "Recipient Name", "Award Amount", "Description", "Start Date", "End Date",
                                 "Awarding Agency", "Awarding Sub Agency", "NAICS", "PSC", "generated_internal_id"]})
            return [{"award_id": r.get("Award ID"), "recipient_name": r.get("Recipient Name"), "amount": r.get("Award Amount"),
                     "description": r.get("Description"), "start": r.get("Start Date"), "end": r.get("End Date"),
                     "sub_agency": r.get("Awarding Sub Agency"), "naics_code": (r.get("NAICS") or {}).get("code"),
                     "psc": (r.get("PSC") or {}).get("code"),
                     "url": f"https://www.usaspending.gov/award/{r.get('generated_internal_id')}"} for r in d.get("results", [])]
        d = _live("search/spending_by_transaction/", {"filters": f, "limit": limit, "sort": "Transaction Amount", "order": "desc",
                  "fields": ["Award ID", "Recipient Name", "Action Date", "Transaction Amount", "Transaction Description", "Mod",
                             "Awarding Agency", "Awarding Sub Agency", "generated_internal_id"]})
        return [{"award_id": r.get("Award ID"), "modification": r.get("Mod"), "action_date": r.get("Action Date"),
                 "amount": r.get("Transaction Amount"), "recipient_name": r.get("Recipient Name"),
                 "sub_agency": r.get("Awarding Sub Agency"), "description": r.get("Transaction Description"),
                 "url": f"https://www.usaspending.gov/award/{r.get('generated_internal_id')}"} for r in d.get("results", [])]

    rows, failed = [], 0
    with ThreadPoolExecutor(3) as ex:
        for fut in [ex.submit(run, c) for c in chunks]:
            try:
                rows += fut.result()
            except requests.RequestException:
                failed += 1
    if failed == len(chunks):
        return {"source": "usaspending_live", "rows": [], "error": "USAspending is not responding. Try again shortly."}
    rows = sorted(rows, key=lambda r: -(r["amount"] or 0))[:limit]
    filters = {**base, "recipient_uei_count": len(ueis)}
    return {"source": "usaspending_live", "level": level, "rows": rows, "query": {"filters": filters},
            "partial": failed > 0,
            "note": "Award Amount is lifetime obligations on the award; transaction amounts are obligations in the fiscal year."
                    if level == "awards" else "Largest obligation actions in the fiscal year (A-D award types)."}
