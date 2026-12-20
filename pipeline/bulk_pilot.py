"""Bulk-archive pilot: transaction-level USAspending data through DuckDB.

Purpose (see docs/bulk-download-evaluation.md):
  1. Measure what full transaction ingestion costs (download, unzip, CSV->Parquet, query).
  2. Reconcile the ranked-API slices used by the platform against the transaction records.
  3. Separate gross obligations from de-obligations (the API only reports net figures).
  4. Compare transaction-time parent names with the current SAM hierarchy.
  5. Produce traceable contract records (one row per transaction, with USAspending permalink).

Usage:  python pipeline/bulk_pilot.py [FY:TOPTIER_CODE ...]     default: 2025:086 2025:080
Bulk files are written under $FCI_BULK_DIR (default data/bulk). Full-scale ingestion is ~12 GB
zipped: keep it OUTSIDE any cloud-synced folder.
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
import time
import zipfile
from pathlib import Path

import duckdb
import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))
from entities import norm_name  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
BULK = Path(os.environ.get("FCI_BULK_DIR", ROOT / "data" / "bulk"))
API = "https://api.usaspending.gov/api/v2"
CONTRACT_TYPES = ("A", "B", "C", "D")  # plus every row with an idv_type_code: same scope as pipeline/fetch.py

# columns kept in Parquet (of ~297 in the archive)
KEEP = {
    "contract_transaction_unique_key": "VARCHAR", "contract_award_unique_key": "VARCHAR",
    "award_id_piid": "VARCHAR", "modification_number": "VARCHAR", "parent_award_id_piid": "VARCHAR",
    "federal_action_obligation": "DOUBLE", "action_date": "DATE", "action_date_fiscal_year": "INTEGER",
    "awarding_agency_code": "VARCHAR", "awarding_agency_name": "VARCHAR", "awarding_sub_agency_name": "VARCHAR",
    "recipient_uei": "VARCHAR", "recipient_name": "VARCHAR", "recipient_parent_uei": "VARCHAR",
    "recipient_parent_name": "VARCHAR", "recipient_state_code": "VARCHAR", "award_type_code": "VARCHAR", "idv_type_code": "VARCHAR",
    "naics_code": "VARCHAR", "naics_description": "VARCHAR", "product_or_service_code": "VARCHAR",
    "product_or_service_code_description": "VARCHAR", "transaction_description": "VARCHAR",
    "action_type_code": "VARCHAR", "action_type_description": "VARCHAR",
    "period_of_performance_start_date": "DATE", "period_of_performance_current_end_date": "DATE",
    "usaspending_permalink": "VARCHAR",
}


# toptier_code -> toptier_agency_id, captured from /bulk_download/list_agencies/ on 2026-12-19 (fallback only)
KNOWN_IDS = {"012": 14, "013": 15, "097": 126, "091": 80, "089": 78, "075": 68, "070": 63, "086": 76, "015": 17,
             "1601": 18, "019": 21, "014": 16, "020": 22, "069": 62, "036": 37, "068": 61, "047": 40, "080": 72,
             "049": 46, "031": 31, "024": 24, "073": 66, "028": 28, "072": 65}


def agency_ids() -> dict[str, int]:
    try:
        r = requests.post(f"{API}/bulk_download/list_agencies/", json={"type": "award_agencies"}, timeout=60).json()
        return {a["toptier_code"]: a["toptier_agency_id"] for k in ("cfo_agencies", "other_agencies")
                for a in r["agencies"].get(k, [])}
    except (requests.RequestException, ValueError, KeyError):
        return KNOWN_IDS


def resolve(fy: int, code: str, ids: dict[str, int]) -> str:
    for attempt in range(4):
        try:
            r = requests.post(f"{API}/bulk_download/list_monthly_files/",
                              json={"agency": ids[code], "fiscal_year": fy, "type": "contracts"}, timeout=60).json()
            return next(f["url"] for f in r["monthly_files"] if "_Full_" in f["file_name"])
        except (requests.RequestException, ValueError, StopIteration):
            time.sleep(2 ** attempt)
    local = sorted((BULK / "zips").glob(f"FY{fy}_{code}_Contracts_Full_*.zip"))
    if local:  # listing endpoint unavailable: reuse the archive already on disk (its sha256 is recorded)
        return "https://files.usaspending.gov/award_data_archive/" + local[-1].name
    raise RuntimeError(f"cannot resolve archive for FY{fy} {code}")


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def ingest(fy: int, code: str, ids: dict[str, int]) -> dict:
    tag = f"FY{fy}_{code}"
    t0 = time.time()
    url = resolve(fy, code, ids)
    z = BULK / "zips" / url.rsplit("/", 1)[1]
    z.parent.mkdir(parents=True, exist_ok=True)
    if not z.exists():
        with requests.get(url, stream=True, timeout=600) as r:
            r.raise_for_status()
            with z.open("wb") as f:
                for chunk in r.iter_content(1 << 20):
                    f.write(chunk)
    t_dl = time.time()
    out = BULK / "extract" / tag
    out.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(z) as zf:
        members = [m for m in zf.infolist() if m.filename.endswith(".csv")]
        for m in members:
            if not (out / m.filename).exists():
                zf.extract(m, out)
    csvs = sorted(str(p).replace("\\", "/") for p in out.glob("*.csv"))
    t_unz = time.time()
    pq = BULK / "parquet" / f"{tag}.parquet"
    pq.parent.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect()
    header = [d[0] for d in con.execute(f"SELECT * FROM read_csv('{csvs[0]}', all_varchar=true, header=true) LIMIT 0").description]
    sel = ", ".join(f"TRY_CAST(\"{c}\" AS {t}) AS {c}" if c in header else f"NULL::{t} AS {c}" for c, t in KEEP.items())
    files = ", ".join(f"'{c}'" for c in csvs)
    con.execute(f"""COPY (SELECT {sel} FROM read_csv([{files}], all_varchar=true, header=true))
                    TO '{str(pq).replace(chr(92), '/')}' (FORMAT parquet, COMPRESSION zstd)""")
    t_pq = time.time()
    rows = con.execute(f"SELECT count(*) FROM '{pq.as_posix()}'").fetchone()[0]
    return {"tag": tag, "fiscal_year": fy, "toptier_code": code, "url": url, "zip": z.name,
            "zip_sha256": sha256(z), "zip_bytes": z.stat().st_size,
            "csv_bytes": sum(Path(c).stat().st_size for c in csvs), "csv_columns": len(header),
            "parquet": pq.name, "parquet_bytes": pq.stat().st_size, "rows": rows,
            "seconds": {"download": round(t_dl - t0, 2), "unzip": round(t_unz - t_dl, 2),
                        "csv_to_parquet": round(t_pq - t_unz, 2)}}


def reconcile(info: dict) -> dict:
    """Compare transactions with the ranked-API slices stored in data/fci.duckdb."""
    pq = (BULK / "parquet" / info["parquet"]).as_posix()
    con = duckdb.connect()
    con.execute(f"ATTACH '{(ROOT / 'data' / 'fci.duckdb').as_posix()}' AS fci (READ_ONLY)")
    types = ",".join(f"'{t}'" for t in CONTRACT_TYPES)
    t = f"(SELECT * FROM '{pq}' WHERE award_type_code IN ({types}) OR idv_type_code IS NOT NULL)"
    agency = con.execute(f"SELECT any_value(awarding_agency_name) FROM {t}").fetchone()[0]
    fy = info["fiscal_year"]
    g = con.execute(f"""SELECT sum(federal_action_obligation) net,
                    sum(federal_action_obligation) FILTER (WHERE federal_action_obligation > 0) gross_pos,
                    sum(federal_action_obligation) FILTER (WHERE federal_action_obligation < 0) gross_neg,
                    count(*) n, count(*) FILTER (WHERE federal_action_obligation < 0) n_neg,
                    count(DISTINCT contract_award_unique_key) awards, count(DISTINCT recipient_uei) recipients
                    FROM {t}""").fetchone()
    all_types = con.execute(f"SELECT award_type_code, count(*), sum(federal_action_obligation) FROM '{pq}' GROUP BY 1 ORDER BY 1").fetchall()
    api_total = con.execute("SELECT amount FROM fci.agency_year WHERE agency=? AND fy=?", [agency, fy]).fetchone()
    # recipient level: API ranked list (by UEI) vs transaction sums by UEI
    cmp = con.execute(f"""WITH tx AS (SELECT recipient_uei uei, sum(federal_action_obligation) tx FROM {t} GROUP BY 1),
                      api AS (SELECT uei, sum(amount) api FROM fci.agency_recipient WHERE agency=? AND fy=? GROUP BY 1)
                      SELECT api.uei, api.api, tx.tx FROM api LEFT JOIN tx USING(uei) ORDER BY api.api DESC""",
                  [agency, fy]).fetchall()
    diffs = [abs((tx or 0) - a) / max(abs(a), 1) for _, a, tx in cmp]
    within = sum(d < 0.005 for d in diffs)
    # top-N completeness: does the API's ranked list contain the transaction-level top N?
    tx_top = [r[0] for r in con.execute(f"""SELECT recipient_uei FROM {t} GROUP BY 1
                                       ORDER BY sum(federal_action_obligation) DESC LIMIT 25""").fetchall()]
    api_ueis = {r[0] for r in cmp}
    # transaction-time parent (FPDS, as recorded on each action) vs current SAM parent vs the resolved family.
    # Compared on normalized legal names: parent UEIs churn even when the owner is unchanged.
    tx_par = con.execute(f"""SELECT recipient_uei, any_value(recipient_name), any_value(recipient_parent_name),
                              sum(federal_action_obligation) FROM {t} GROUP BY 1 ORDER BY 4 DESC""").fetchall()
    cur = {u: (sp, fam) for u, sp, fam in con.execute("""SELECT r.uei, any_value(r.sam_parent_name), any_value(e.name)
              FROM fci.recipient r JOIN fci.entity e USING(entity_id) GROUP BY 1""").fetchall()}
    comp, matched, sam_agree, fam_agree = [], 0.0, 0.0, 0.0
    for u, rn, tp, amt in tx_par:
        if u not in cur or not tp or amt <= 0:
            continue
        sp, fam = cur[u]
        a_sam = norm_name(sp or rn) == norm_name(tp)
        a_fam = norm_name(fam) == norm_name(tp) or norm_name(tp) in norm_name(fam) or norm_name(fam) in norm_name(tp)
        matched += amt
        sam_agree += amt * a_sam
        fam_agree += amt * a_fam
        if len(comp) < 25 and (not a_sam or not a_fam):
            comp.append({"recipient": rn, "transaction_parent": tp, "sam_parent": sp, "resolved_family": fam,
                         "obligations": amt, "sam_agrees": a_sam, "family_agrees": a_fam})
    return {"agency": agency, "fy": fy,
            "net": g[0], "gross_positive": g[1], "gross_negative": g[2], "transactions": g[3],
            "negative_transactions": g[4], "awards": g[5], "recipients": g[6],
            "api_agency_total": api_total[0] if api_total else None,
            "total_diff_pct": (g[0] / api_total[0] - 1) if api_total and api_total[0] else None,
            "award_types_in_archive": [{"type": a, "rows": n, "net": s} for a, n, s in all_types],
            "api_ranked_recipients": len(cmp), "recipients_within_0_5pct": within,
            "max_recipient_diff_pct": max(diffs) if diffs else None,
            "tx_top25_in_api_list": sum(u in api_ueis for u in tx_top),
            "parent_check_obligations": matched, "sam_parent_agrees_share": sam_agree / matched if matched else None,
            "resolved_family_agrees_share": fam_agree / matched if matched else None, "parent_disagreements": comp}


def _has(con, table: str) -> bool:
    return bool(con.execute(f"SELECT count(*) FROM duckdb_tables() WHERE database_name='fci' AND table_name='{table}'").fetchone()[0])


def main(argv: list[str]) -> None:
    jobs = [tuple(a.split(":")) for a in argv] or [("2025", "086"), ("2025", "080")]
    ids = agency_ids()
    report = []
    for fy, code in jobs:
        info = ingest(int(fy), code, ids)
        info["reconciliation"] = reconcile(info)
        report.append(info)
        print(json.dumps(info, indent=1, default=str))
    (BULK / "pilot_report.json").write_text(json.dumps({"generated": time.time(), "runs": report}, indent=1, default=str))


if __name__ == "__main__":
    main(sys.argv[1:])
