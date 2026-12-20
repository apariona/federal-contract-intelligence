"""Extract layer: pulls contract obligations from the public USAspending.gov API.

Every response is cached verbatim under data/raw/ (keyed by request hash), so the
build is reproducible and re-runs are offline. Nothing here is estimated: these
are documented obligations as reported by agencies (FPDS via USAspending).

Slices pulled per fiscal year (contracts only: award types A, B, C, D):
  agency_totals      all awarding toptier agencies                    (complete)
  recipient_totals   top N recipients government-wide                 (truncated)
  agency_recipient   top N recipients within each major agency        (truncated)
  sector_agency      every agency within each 2-digit NAICS prefix    (complete)
  sector_recipient   top N recipients within each 2-digit NAICS prefix(truncated)
  naics_totals       top 6-digit NAICS industries                     (truncated)
Plus one recipient profile per unique recipient (parent company linkage).
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
import time
from datetime import date
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests

API = "https://api.usaspending.gov/api/v2"
ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
# One snapshot = one data vintage. Search responses are cached per snapshot so a build never mixes
# vintages (USAspending revises recent fiscal years daily; DoD publishes with a 90-day delay).
# Recipient profiles are slow-moving and cached across snapshots (each file records its fetch time).
SNAPSHOT = os.environ.get("FCI_SNAPSHOT") or date.today().isoformat()
SNAP = RAW / SNAPSHOT
SNAP.mkdir(parents=True, exist_ok=True)

FISCAL_YEARS = list(range(2019, 2027))
AWARD_TYPES = ["A", "B", "C", "D"]  # definitive contracts, purchase orders, delivery orders, BPA calls
# Obligations recorded directly on indefinite-delivery vehicles. Excluded in v0.1; the bulk pilot showed
# they are ~25% of NASA's and ~17% of HHS's contract obligations (docs/bulk-download-evaluation.md).
IDV_TYPES = ["IDV_A", "IDV_B", "IDV_B_A", "IDV_B_B", "IDV_B_C", "IDV_C", "IDV_D", "IDV_E"]
CONTRACT_TYPES = AWARD_TYPES + IDV_TYPES
N_AGENCIES = 24          # major agencies get recipient-level detail
RECIPIENTS_PER_AGENCY = 100
RECIPIENTS_DOD = 300     # DoD is ~2/3 of contract spending; go deeper
RECIPIENTS_GOVWIDE = 1000
RECIPIENTS_PER_SECTOR = 100
NAICS_PREFIXES = ["11", "21", "22", "23", "31", "32", "33", "42", "44", "45", "48", "49",
                  "51", "52", "53", "54", "55", "56", "61", "62", "71", "72", "81", "92"]

session = requests.Session()
WORKERS = int(os.environ.get("FCI_WORKERS", 4))


def _cache_path(key: str, method: str) -> Path:
    base = RAW if method == "GET" else SNAP
    return base / f"{hashlib.sha1(key.encode()).hexdigest()[:20]}.json"


def call(method: str, path: str, body: dict | None = None) -> dict:
    key = json.dumps([method, path, body], sort_keys=True)
    cp = _cache_path(key, method)
    if cp.exists():
        return json.loads(cp.read_text())["response"]
    for attempt in range(6):
        try:
            if method == "POST":
                r = session.post(f"{API}/{path}", json=body, timeout=120)
            else:
                r = session.get(f"{API}/{path}", timeout=60)
            if r.status_code == 200:
                data = r.json()
                cp.write_text(json.dumps({"request": [method, path, body], "fetched": time.time(),
                                          "response": data}))
                return data
            if r.status_code in (400, 404, 422):
                data = {"error": r.status_code, "text": r.text[:500]}
                cp.write_text(json.dumps({"request": [method, path, body], "response": data}))
                return data
            if r.status_code in (403, 429):  # throttled: back off hard (30s, 60s, ... up to ~16 min in total)
                time.sleep(30 * 2 ** attempt)
                continue
        except requests.RequestException:
            pass
        time.sleep(2 ** attempt)
    raise RuntimeError(f"failed after retries (re-run to resume from cache): {path} {body}")


def fy_filter(fy: int, **extra) -> dict:
    return {"time_period": [{"start_date": f"{fy - 1}-10-01", "end_date": f"{fy}-09-30"}],
            "award_type_codes": CONTRACT_TYPES, **extra}


def category(cat: str, filters: dict, n: int) -> list[dict]:
    out, page = [], 1
    while len(out) < n:
        lim = min(100, n - len(out))
        d = call("POST", f"search/spending_by_category/{cat}/",
                 {"filters": filters, "limit": lim, "page": page})
        res = d.get("results", [])
        out += res
        if not d.get("page_metadata", {}).get("hasNext") or len(res) < lim:
            break
        page += 1
    return out


def run_parallel(jobs, workers=6):
    with ThreadPoolExecutor(workers) as ex:
        return list(ex.map(lambda j: j(), jobs))


def main() -> None:
    out: dict[str, list] = {k: [] for k in ["agency_totals", "recipient_totals", "agency_recipient",
                                             "sector_agency", "sector_recipient", "naics_totals"]}

    # 1. agency totals (complete) -> also defines which agencies get recipient detail
    for fy in FISCAL_YEARS:
        for r in category("awarding_agency", fy_filter(fy), 200):
            out["agency_totals"].append({"fy": fy, **r})
    print("agency totals", len(out["agency_totals"]), flush=True)
    # scope decomposition: the same totals split into award obligations vs. obligations on IDVs
    out["agency_totals_by_group"] = []
    for fy in FISCAL_YEARS:
        for grp, types in (("awards", AWARD_TYPES), ("idv", IDV_TYPES)):
            f = fy_filter(fy)
            f["award_type_codes"] = types
            for r in category("awarding_agency", f, 200):
                out["agency_totals_by_group"].append({"fy": fy, "group": grp, **r})

    latest = sorted((r for r in out["agency_totals"] if r["fy"] in FISCAL_YEARS[-3:]),
                    key=lambda r: -r["amount"])
    majors: list[str] = []
    for r in latest:
        if r["name"] not in majors:
            majors.append(r["name"])
    majors = majors[:N_AGENCIES]

    jobs = []
    for fy in FISCAL_YEARS:
        jobs.append(lambda fy=fy: [("recipient_totals", {"fy": fy, **r})
                                   for r in category("recipient", fy_filter(fy), RECIPIENTS_GOVWIDE)])
        jobs.append(lambda fy=fy: [("naics_totals", {"fy": fy, **r})
                                   for r in category("naics", fy_filter(fy), 400)])
        for ag in majors:
            n = RECIPIENTS_DOD if ag == "Department of Defense" else RECIPIENTS_PER_AGENCY
            f = fy_filter(fy, agencies=[{"type": "awarding", "tier": "toptier", "name": ag}])
            jobs.append(lambda f=f, n=n, fy=fy, ag=ag: [("agency_recipient", {"fy": fy, "agency": ag, **r})
                                                         for r in category("recipient", f, n)])
        for p in NAICS_PREFIXES:
            f = fy_filter(fy, naics_codes={"require": [p]})
            jobs.append(lambda f=f, fy=fy, p=p: [("sector_agency", {"fy": fy, "prefix": p, **r})
                                                  for r in category("awarding_agency", f, 200)])
            jobs.append(lambda f=f, fy=fy, p=p: [("sector_recipient", {"fy": fy, "prefix": p, **r})
                                                  for r in category("recipient", f, RECIPIENTS_PER_SECTOR)])
    print(f"{len(jobs)} slice jobs", flush=True)
    done = 0
    with ThreadPoolExecutor(WORKERS) as ex:
        for rows in ex.map(lambda j: j(), jobs):
            for k, v in rows:
                out[k].append(v)
            done += 1
            if done % 50 == 0:
                print(f"  {done}/{len(jobs)}", flush=True)

    # 2. recipient profiles -> parent company linkage
    ids = sorted({r["recipient_id"] for k in ["recipient_totals", "agency_recipient", "sector_recipient"]
                  for r in out[k] if r.get("recipient_id")})
    print(f"{len(ids)} recipient profiles", flush=True)
    profiles = []
    with ThreadPoolExecutor(WORKERS) as ex:
        for i, p in enumerate(ex.map(lambda rid: (rid, call("GET", f"recipient/{rid}/")), ids)):
            profiles.append(p)
            if i % 250 == 0:
                print(f"  {i}/{len(ids)}", flush=True)
    out["profiles"] = [{"recipient_id": rid, **{k: d.get(k) for k in
                        ["name", "uei", "recipient_level", "parent_id", "parent_name", "parent_uei",
                         "business_types", "location"]}} for rid, d in profiles if "error" not in d]
    out["meta"] = [{"fiscal_years": FISCAL_YEARS, "major_agencies": majors, "built": time.time(),
                    "source": API, "award_types": CONTRACT_TYPES,
                    "snapshot": SNAPSHOT}]

    dest = ROOT / "data" / "extract.json"
    dest.write_text(json.dumps(out))
    print("wrote", dest, {k: len(v) for k, v in out.items()})


if __name__ == "__main__":
    sys.exit(main())
