"""Export data/fci.duckdb to static JSON for the public (GitHub Pages) build.

Fixed views are produced by calling the API functions themselves (api/main.py), so the static site serves exactly what
the API would. Views with free parameters (network filters, search, emerging filters, the simulator) are exported as
raw inputs, and the browser computes them with code that tests/parity.test.ts checks against the API.

Usage:  .venv\\Scripts\\python pipeline\\export_static.py          -> web/public/data/
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import sys
import time
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from api import main as A  # noqa: E402

OUT = ROOT / "web" / "public" / "data"
q, q1 = A.q, A.q1


def bucket(key: str) -> str:
    """Shard key shared with web/src/static/keys.ts: first two hex digits of sha1."""
    return hashlib.sha1(key.encode()).hexdigest()[:2]


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def clean(o):
    if isinstance(o, float):
        return float(f"{o:.10g}") if math.isfinite(o) else None  # 10 significant digits: exact to the cent below $100M
    if isinstance(o, dict):
        return {k: clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [clean(v) for v in o]
    return o


sizes: dict[str, int] = defaultdict(int)
written: set[Path] = set()


def write(rel: str, obj) -> None:
    p = OUT / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    s = json.dumps(clean(obj), separators=(",", ":"), ensure_ascii=False, default=str)
    p.write_text(s, encoding="utf-8")
    written.add(p)
    sizes[rel.split("/")[0]] += len(s)


def main() -> None:
    t0 = time.time()
    OUT.mkdir(parents=True, exist_ok=True)  # overwrite in place: sync clients can lock folders against rmtree
    m = A.get_meta()
    fys = m["fiscal_years"]
    m = {**m, "static": True, "exported_at": time.strftime("%Y-%m-%d %H:%M:%S")}
    write("meta.json", m)

    write("overview.json", {str(fy): A.overview(fy) for fy in fys})
    write("validation.json", A.validation())
    write("elasticity.json", A.elasticity())
    write("sectors.json", A.sectors())
    for s in [r["sector"] for r in q("SELECT sector FROM sector_names")]:
        write(f"sector/{s}.json", {str(fy): A.sector(s, fy) for fy in fys})

    agencies = [r["agency"] for r in q("SELECT DISTINCT agency FROM agency_year ORDER BY 1")]
    slugs = {slug(a) for a in agencies}
    assert len(slugs) == len(agencies), "agency slug collision"
    for a in agencies:
        write(f"agency/{slug(a)}.json", {str(fy): A.agency(a, fy) for fy in fys})

    # entity profiles, sharded into 256 files
    shards: dict[str, dict] = defaultdict(dict)
    for (eid,) in A._con.execute("SELECT entity_id FROM entity").fetchall():
        prof = A.entity(eid)
        # UEIs for the browser's live USAspending drill-down (largest current recipients first, as the API caps at 50)
        prof["ueis"] = [r["uei"] for r in q("""SELECT r.uei, sum(y.amount) a FROM recipient r LEFT JOIN recipient_year y USING(recipient_id)
                                               WHERE r.entity_id=? AND r.uei IS NOT NULL GROUP BY 1 ORDER BY a DESC NULLS LAST, 1 LIMIT 50""", eid)]
        shards[bucket(eid)][eid] = prof
    for b, d in shards.items():
        write(f"entity/{b}.json", d)

    # ---- raw inputs for browser-side views ----
    names = {r["entity_id"]: r["name"] for r in q("SELECT entity_id, name FROM entity")}
    write("search.json", {
        "entities": [[r["entity_id"], r["name"], r["amount"]] for r in
                     q("SELECT e.entity_id, e.name, coalesce(sum(y.total),0) amount FROM entity e LEFT JOIN entity_year y USING(entity_id) GROUP BY 1,2")],
        "recipients": [[r["entity_id"], r["n"], r["uei"]] for r in q("SELECT entity_id, upper(recipient_name) n, uei FROM recipient")],
        "agencies": [[r["agency"], r["amount"]] for r in q("SELECT agency, sum(amount) amount FROM agency_year GROUP BY 1")],
        "sectors": [[r["sector"], r["sector_name"]] for r in q("SELECT sector, sector_name FROM sector_names")],
    })
    metrics = {r["key"]: r for r in q("SELECT * FROM node_metrics")}
    write("network/nodes.json", {
        "names": names,
        "entity_metrics": {k: [v["community"], v["pagerank"], v["betweenness"], v["degree"]] for k, v in metrics.items() if v["kind"] == "entity"},
        "agency_metrics": {k: [v["community"], v["pagerank"]] for k, v in metrics.items() if v["kind"] == "agency"},
        "communities": q("SELECT * FROM communities ORDER BY volume DESC"),
    })
    for fy in fys:
        write(f"network/{fy}.json", {
            "fy": fy,
            "entity_total": {r["entity_id"]: r["total"] for r in q("SELECT entity_id, total FROM entity_year WHERE fy=?", fy)},
            "agency_total": {r["agency"]: r["amount"] for r in q("SELECT agency, amount FROM agency_year WHERE fy=?", fy)},
            "edges": [[r["entity_id"], r["agency"], r["amount"]] for r in q("SELECT entity_id, agency, amount FROM entity_agency WHERE fy=?", fy)],
            "sector_members": [[r["entity_id"], r["sector"]] for r in
                               q("SELECT entity_id, sector FROM entity_sector WHERE fy=? AND amount>1e6", fy)],
        })

    latest = m["latest"]
    em_rows = q(f"""SELECT m.*, e.name, d.top_agency, d.top_agency_share, x.sector top_sector, n.sector_name
                    FROM emerging m JOIN entity e USING(entity_id)
                    LEFT JOIN dependence d ON d.entity_id=m.entity_id AND d.fy={latest}
                    LEFT JOIN (SELECT entity_id, sector FROM entity_sector WHERE fy={latest}
                               QUALIFY row_number() OVER (PARTITION BY entity_id ORDER BY amount DESC)=1) x ON x.entity_id=m.entity_id
                    LEFT JOIN sector_names n ON n.sector=x.sector
                    WHERE greatest(recent_avg, base_avg) >= 1e7 ORDER BY delta DESC""")
    ids = [r["entity_id"] for r in em_rows]
    sparks: dict = defaultdict(list)
    for r in q(f"SELECT entity_id, fy, total FROM entity_year WHERE entity_id IN ({A.ph(len(ids))}) ORDER BY fy", *ids):
        sparks[r["entity_id"]].append([r["fy"], r["total"]])
    base = A.emerging(None, 1e7, 0)
    write("emerging.json", {"base_years": base["base_years"], "recent_years": base["recent_years"], "sector_shift": base["sector_shift"],
                            "rows": em_rows, "sparks": sparks})

    write("simulate.json", {
        "fy": latest,
        "agency_total": {r["agency"]: r["amount"] for r in q("SELECT agency, amount FROM agency_year WHERE fy=?", latest)},
        "elasticity": q("SELECT * FROM elasticity"),
        "edges": [[r["entity_id"], r["agency"], r["amount"], r["total"], r["lower_bound"], r["name"]] for r in
                  q("""SELECT a.entity_id, a.agency, a.amount, y.total, y.lower_bound, e.name FROM entity_agency a JOIN entity e USING(entity_id)
                       JOIN entity_year y ON y.entity_id=a.entity_id AND y.fy=a.fy WHERE a.fy=? AND a.amount>0""", latest)],
        "sector_agency": [[r["sector"], r["agency"], r["amount"]] for r in q("SELECT sector, agency, amount FROM sector_agency WHERE fy=?", latest)],
        "sector_total": {r["sector"]: r["amount"] for r in q("SELECT sector, amount FROM sector_year WHERE fy=?", latest)},
        "sector_names": {r["sector"]: r["sector_name"] for r in q("SELECT sector, sector_name FROM sector_names")},
        "intervals": q("SELECT * FROM prediction_intervals"),
    })

    # documented transaction records from bulk archives (agency-level drill-down)
    if A.has_table("transactions_scope"):
        for r in q("SELECT agency, fy FROM transactions_scope"):
            d = A.awards(entity=None, agency=r["agency"], fy=r["fy"], level="transactions", limit=50)
            write(f"tx/{slug(r['agency'])}_{r['fy']}.json", d)

    stale = [f for f in OUT.rglob("*") if f.is_file() and f not in written]
    for f in stale:
        f.unlink()
    total = sum(sizes.values())
    print(f"exported to {OUT} in {time.time() - t0:.1f}s, {total / 1e6:.1f} MB:",
          {k: f"{v / 1e6:.2f} MB" for k, v in sorted(sizes.items(), key=lambda kv: -kv[1])})


if __name__ == "__main__":
    main()
