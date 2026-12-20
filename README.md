# Federal Contract Intelligence

**Who benefits when the U.S. government spends money, and what happens to them when that spending changes?**

**Live site: https://apariona.github.io/federal-contract-intelligence/** (runs in the browser, nothing to install)

An interactive analysis of $882.5B in FY2026 federal prime-contract obligations (FY2019–FY2026 history), built from
USAspending.gov. It maps which agencies buy from which contractors, follows corporate families through mergers and
spin-offs, flags firms that depend on a single customer, and models how an agency budget change passes through to its
contractors. The model was tested out of sample before it was allowed to drive the simulator.

![Briefing](docs/img/briefing.jpg)

## What it found (FY2026, snapshot 2026-12-19)

1. **One buyer, a few sellers.** The Department of Defense placed 56.8% of all contract obligations. Ten corporate families received 30.2%, and the 100 largest 59.1%.
2. **Most large contractors have one customer.** 61 of the 100 largest contractor families got more than 80% of their federal contract obligations from a single agency.
3. **A surge is not a trend.** Fisher Sand & Gravel's recent obligations are 52× its earlier average, but its trend is indistinguishable from noise (t = 0.6). General Dynamics grew less dramatically but rose in 4 of the last 5 years (t = 4.8). The platform classifies the first as a one-off surge and the second as sustained growth.
4. **Contractors move with their agency, about one-for-one.** In a chronological out-of-sample backtest on 118 agency-years, proportional pass-through with churn drift had the lowest error (10.1% mean absolute log error), against 10.7% for a fitted elasticity model and 17.8% for "next year equals this year". The difference from the fitted model is within noise (90% CI −0.6 to +1.7 points), so the simulator uses the simpler rule by default.

Every figure in the app is labeled **Documented** (reported data), **Derived** (computed from it) or **Modeled** (an estimate, shown with its uncertainty).

## What you can do in it

| View | What it answers |
| --- | --- |
| Relationship network | Which agencies fund which contractors; "procurement ecosystems" (Louvain communities), PageRank, focus on one node's neighbourhood |
| Contractor profiles | A family's agencies, industries, dependence, closest competitors, and how the family was assembled from individual registrations |
| Emerging beneficiaries | Who is growing, and whether it is sustained growth, a recent surge or lumpy awards |
| Industries & competition | How concentrated federal purchasing is in each industry (CR4, HHI, 2023 merger-guideline thresholds) |
| Spending shock simulator | What a ±X% change in an agency's contract obligations does to its contractors and industries |
| Model validation | The backtest, sensitivity analysis and historical shock replays behind the simulator |
| Contract records | The individual obligation actions behind any contractor or agency, linked to their USAspending.gov pages |

![Network](docs/img/network.jpg)
![Simulator](docs/img/simulator.jpg)

## Why the numbers can be trusted

- **Reconciliation.** Every rollup is checked against the totals it should add up to, and two agency-years (HUD and NASA, FY2025) were rebuilt from USAspending's raw transaction archives. Of 8 checks, 5 pass, 3 carry a documented explanation and none fail (see Data & Methodology in the app).
- **Auditable corporate families.** Registrations are grouped under their parent using SAM.gov ownership plus 29 written rules for mergers, spin-offs and stale records, each citing its source (`pipeline/reference/corporate_families.csv`). Against transaction-time parent records, the resulting families agree on 93% (HUD) and 96% (NASA) of obligations.
- **Tests.** `pytest` covers data invariants, the statistics on synthetic data with known answers, the API, and parity between the browser code and the Python API (the public site computes the network, search, emerging list and simulator in the browser, so they are checked against the server version).

**Limits.** Obligations are commitments of funds, not budgets or contractor revenue. Contractor-level views are built from each agency's ranked recipient lists, so they cover about 75% of obligations; agency and industry totals are complete. Concentration means concentration of federal purchasing, not market share. FY2026 is provisional. The simulator is a scenario model, not a forecast. Details: `docs/review-iteration-2.md`.

## How it is built

- **Pipeline (Python):** `pipeline/fetch.py` pulls USAspending API v2 slices into a dated snapshot cache; `entities.py` resolves corporate families; `stats.py` estimates the elasticity, runs the backtest and classifies growth; `build.py` writes everything to DuckDB with provenance and reconciliation checks; `bulk_pilot.py` reconciles against the raw transaction archives.
- **API (FastAPI):** `api/main.py` serves the views from DuckDB.
- **Web (React, TypeScript, d3, Recharts):** `web/`. The public build (`npm run build:pages`) needs no server: `pipeline/export_static.py` exports the database to static JSON, `web/src/static/` computes the parameterized views in the browser, and contract records are fetched live from the USAspending API.

## Run it locally

```powershell
python -m venv .venv; .venv\Scripts\pip install -r requirements.txt
$env:FCI_SNAPSHOT = (Get-Date -Format yyyy-MM-dd)    # one data vintage per build, cached in data\raw\<snapshot>
.venv\Scripts\python pipeline\fetch.py              # about 25 minutes cold; resumes from cache
.venv\Scripts\python pipeline\bulk_pilot.py         # optional: HUD and NASA FY2025 transaction archives
.venv\Scripts\python pipeline\build.py              # -> data\fci.duckdb
.venv\Scripts\python -m pytest
.venv\Scripts\python -m uvicorn api.main:app --port 8010
npm --prefix web install; npm --prefix web run dev   # http://localhost:5180
```

To rebuild the public site: `.venv\Scripts\python pipeline\export_static.py`, then `npm --prefix web run build:pages`
(or `run dev:pages` to preview it). GitHub Actions publishes `web/dist` to GitHub Pages on every push to `main`.

## Documentation

- `docs/review-iteration-2.md`: what was verified, what changed and what limitations remain
- `docs/decisions.md`: decision log
- `docs/bulk-download-evaluation.md`: bulk archives vs. API slices, with sizes, timings and a recommendation

## Credits

Built by **Alejandro Pariona** with two AI collaborators:
- **Claude** (Anthropic) wrote most of the code and documentation.
- **ChatGPT** (OpenAI) reviewed the methodology and findings.

Data: [USAspending.gov](https://www.usaspending.gov/) (U.S. Treasury, public domain). Not affiliated with the U.S. government. Code: MIT License.
