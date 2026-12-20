# Bulk transaction downloads vs. ranked API slices

*Measured 2026-12-19 with `pipeline/bulk_pilot.py` on two agency-year archives. Reproduce: `.venv\Scripts\python pipeline\bulk_pilot.py`.*

## Question

The platform is built on ranked `spending_by_category` slices (top-N recipients per agency, sector and government-wide).
The concern was that the slices truncate the long tail, which biases concentration and pass-through estimates.
Should we move to USAspending's full transaction archives?

## Pilot measurements

| Archive | Rows | Zip | CSV (297 cols) | Parquet (28 cols, zstd) | Download | CSV→Parquet |
|---|---:|---:|---:|---:|---:|---:|
| HUD FY2025 (`FY2025_086_Contracts_Full_20261206.zip`) | 1,926 | 0.68 MB | 4.8 MB | 0.16 MB | 0.6 s | 0.7 s |
| NASA FY2025 (`FY2025_080_Contracts_Full_20261206.zip`) | 25,184 | 11.1 MB | 72.4 MB | 1.8 MB | 0.5 s | 0.5 s |

Per row (NASA): about 440 B zipped, 2.9 KB as CSV, 73 B as column-pruned Parquet.

## Does it reconcile?

| Check | HUD FY2025 | NASA FY2025 |
|---|---|---|
| Net obligations, transactions vs. API agency total | −$1.33B vs −$1.33B (exact) | $21.12B vs $20.67B (+2.2%) |
| Ranked API recipients matched within 0.5% | 100 / 100 | 92 / 100 |
| Top-25 transaction recipients present in the API list | 25 / 25 | 25 / 25 |
| SAM parent agrees with transaction-time parent (share of obligations) | 90% | 80% |
| Our resolved family agrees with transaction-time parent | 92% | 96% |

The NASA gap traces to transaction rows that carry an IDV type code. The API's IDV award-type filter does not return them
(Lockheed Martin: $1,037M via the API vs $1,338M in transactions, $659M of it on IDV rows). The inconsistency is inside
USAspending, not in our pipeline. It is logged as an open item.

The pilot also confirmed that HUD's negative FY2025 net (−$1.33B) is real: $0.98B in gross obligations against $2.32B
in de-obligations.

## Full-scale estimate (government-wide contracts, FY2019–FY2026)

| | Estimate | Basis |
|---|---|---|
| Zipped archives | ~12.2 GB (1.3–1.6 GB per FY) | `list_monthly_files` sizes |
| Transaction rows | ~25–30 M | zipped size ÷ 440 B/row |
| Unzipped CSV | ~80 GB if extracted at once | 6.5× zip ratio |
| Parquet (28 columns) | ~2 GB | 0.165× zip ratio |
| First ingest time | ~30–60 min, network-bound | 20 MB/s observed; DuckDB converts about 145 MB/s of CSV |
| Peak scratch disk | ~10–15 GB | one FY extracted at a time, then deleted |

DuckDB handles 30 M rows comfortably on a laptop. Aggregations over the Parquet set should take a few seconds.

## Recommendation

1. **Adopt bulk archives as the canonical source for contractor-level views.** They remove list truncation and give
   transaction-time parents, which strengthens the as-owned basis. They also make every figure traceable to individual records.
   Keep the API slices for agency totals and as an independent reconciliation check, which is how the pilot already uses them.
2. **Store bulk data outside any cloud-synced folder.** Syncing 12 GB of zips and tens of GB of scratch CSV would thrash the sync client.
   `bulk_pilot.py` already reads `FCI_BULK_DIR`. Point it at a local, non-synced folder such as `C:\fci-data\bulk`.
3. **Process one fiscal year at a time** (download, convert to column-pruned Parquet, delete the CSV) and record each
   archive's sha256 in provenance, as the pilot does.
4. **Rebase the analytics after ingest.** Recompute concentration and the cohort elasticity on complete data, so the
   censoring treatment, the main remaining modeling assumption, falls away.

**Decision needed from Alejandro:** whether to run the full ingest, and which local folder to use (about 15 GB free space needed during ingest, about 2 GB kept).
