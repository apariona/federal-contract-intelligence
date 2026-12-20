# Iteration 2: what was verified, what changed, what remains

*For independent review. Snapshot 2026-12-19. Baseline commit `33075ce` (v0.1). Everything below is uncommitted on top of it.*
*Reproduce: `pipeline/fetch.py` (with `FCI_SNAPSHOT=2026-12-19`), then `pipeline/bulk_pilot.py`, `pipeline/build.py` and `pytest`.*

## 1. Verified

| Claim | Evidence |
|---|---|
| Sector × agency matrix sums to agency totals | Max gap 0.18% in any FY. The gap is awards with no NAICS code. Build check, and `tests/test_invariants.py` |
| Award + IDV obligations reconcile to in-scope agency totals | Pass. It failed at 0.79% before the single-snapshot fix (mixed vintages) |
| Ranked API slices match transaction records | HUD FY2025: exact, 100/100 recipients within 0.5%. NASA FY2025: +2.2%, 92/100. See §3. `docs/bulk-download-evaluation.md` |
| HUD's negative FY2025 net (−$1.33B) is real | $0.98B gross obligations against $2.32B de-obligations, checked transaction by transaction |
| Corporate families agree with transaction-time parents | 96% of NASA and 92% of HUD obligations. SAM's own parent field gets 80% and 90% |
| CR4 can no longer exceed 100% | Management of Companies (NAICS 55) FY2026: v0.1 107%, now 100% with the denominator adjusted. It is also flagged as immaterial ($146K in total) |
| Growth classification separates spikes from trends | Fisher Sand & Gravel = **recent surge** (FY2026 is 51.5× its prior 3-year median, trend t = 0.6). General Dynamics = **sustained growth** (up in 4 of 5 years, t = 4.8) |
| Cohort estimator recovers known elasticities | Synthetic panels with β = 0.5 and β = 1.0 are recovered within ±0.05 (`tests/test_stats.py`) |
| API returns strict JSON, and simulator decompositions add up | `tests/test_api.py` |
| Test suite | **32 passed**, plus `tsc -b` clean. Every page was checked in the browser with no console errors |

## 2. Changed

### Data integrity
- **Scope now includes obligations on IDVs.** They are under 2% government-wide but about 25% of NASA and 17% of HHS. Agency pages show the IDV share. (Decision D1)
- **Single dated snapshot per build.** The cache is keyed by `FCI_SNAPSHOT`, and provenance (snapshot, git commit, sha256 of the extract and the rules) is stored in the database and shown in the app.
- **Concentration:** positive amounts only, and denominator = max(net, captured positives). A $250M materiality flag was added, and an adjusted-denominator flag is shown wherever it applies. (D7)
- **HHI wording:** 2023 Merger Guidelines reference (above 1,800). Everything is relabeled *federal procurement concentration*, not market concentration. (D8)
- **Corporate families:** 29 audited override rules with source citations and fiscal-year windows, matching 270 recipients (`pipeline/reference/corporate_families.csv`).
  Rules can match a recipient name or a SAM parent name. Examples: Northrop (shell parent "Titan II" and the Orbital ATK units now merged into one family),
  Huntington Ingalls (SAM listed a small subsidiary as ultimate parent), RTX, L3Harris + Aerojet (from FY2023), Amentum, V2X, the GE spin-offs, and PE sponsors dissolved. (D2–D4)
  Each profile now shows how its family was assembled: method per UEI, rules applied, and current vs. as-owned history.
- **Transactions:** the HUD and NASA FY2025 bulk archives are loaded (27,110 rows) for reconciliation and drill-down.

### Statistical validation
- **Corrected β interpretation.** β is a log-change elasticity of the incumbent cohort. It is not the incumbents' dollar share.
  The marginal dollar capture is β × incumbent share ≈ 0.62 per $1. This is explained in the app (Model Validation, Simulator, Methodology).
- **New estimator:** an incumbent *cohort* (prior-year list) with interval-censored dropouts (zero / half the floor / the floor) replaces v0.1's survivors-only mean.
  The v0.1 estimator on the current data gives 0.79 [0.47, 1.01]. The estimator is unchanged, so the difference from the 0.55 reported in v0.1 comes from this iteration's data changes.
- **Chronological out-of-sample backtest** (118 agency-years, FY2022–26, each fit only on earlier years):

  | Model | Mean abs log error | Large shocks (n = 37) |
  |---|---:|---:|
  | Proportional + drift | **0.101** | **0.131** |
  | Empirical elasticity | 0.107 | 0.154 |
  | Proportional | 0.130 | 0.160 |
  | Persistence + drift | 0.168 | 0.303 |
  | Persistence | 0.178 | 0.305 |

  Empirical − proportional+drift = +0.006 (90% CI −0.006 to +0.017): **no evidence that the estimated β improves forecasts.** The simulator now defaults to β = 1. (D5)
- **Sensitivity (13 variants):** main 0.75 [0.53, 0.89], survivors only 0.61, dropouts at zero/floor 0.73/0.77, without DoD 0.75, without the COVID years 0.74,
  leave-one-year-out 0.66–0.85, leave-one-agency-out 0.70–0.89, **excluding the 11 most influential points 0.93 [0.89, 1.01]**.
- **Heterogeneity:** I² = 74%, τ = 0.19. Per-agency β uses empirical-Bayes shrinkage. With about 7 observations per agency, these are indicative only.
- **Two uncertainties, kept separate:** coefficient uncertainty (β CI, which ranges the *effect*) and predictive uncertainty (80% intervals from out-of-sample residuals by size bucket, which range the *outcome*).
  For a family with more than $1B from an agency, the next-year 80% band is 0.53×–1.57× with no shock at all.
- **Historical shock replay:** the 8 largest out-of-sample agency shocks (e.g., USAID FY2026 −77%), replayed contractor by contractor with models fit on earlier years.
- **Growth patterns:** 11 classes (sustained growth, recent surge, rebound, volatile, recent drop, sustained decline, new to top tier, left top tier, …), each with a plain-language explanation.

### Product
- **Model Validation page** (new): verdict, scoreboard, error by year, sensitivity forest plot, heterogeneity, Cook's distances, the two uncertainties and the replay.
- **Simulator:** multiplicative pass-through (1+s)^β, measured against a counterfactual. A breakdown bar splits the total shock into named contractors, the elasticity gap and vendors outside the ranked lists.
  Columns show the effect range (β) and the outcome range (80%), plus a "shock vs. normal churn" ratio. Wording now says contract obligations throughout.
- **Network:** agencies are anchored (a dominant agency is the central hub, the others sit on a ring grouped by ecosystem). Labels are placed to avoid collisions.
  Focus mode shows the ego network of a contractor or agency (search, double-click, or "Network view" on profiles). Timeframes are explicit: edges for the selected FY; ecosystems from FY2024–26 combined, edges ≥ $5M.
- **Contract drill-down** on contractor and agency pages. Records come from local bulk archives where loaded (with file name and sha256), otherwise from live USAspending search (cached). Every row links to its usaspending.gov award page.
- **Terminology:** "contract obligations" everywhere. No more budget, spend, revenue or "% of book".

## 3. Limitations and open items

1. **Ranked-list truncation remains** for contractor-level views. Agency, sector and sector × agency totals are complete. The recommended fix is full bulk ingest (≈12 GB zipped, kept outside any cloud-synced folder). See `docs/bulk-download-evaluation.md`. *Decision needed.*
2. **NASA FY2025 IDV inconsistency inside USAspending:** transactions exceed the API's in-scope total by 2.2% because the API's IDV filter misses IDV-coded rows. Open; reported as a warning.
3. **FY2026 is provisional.** USAspending revises recent years and DoD reports with a 90-day delay. Re-running the fetch on a later date will change FY2026.
4. **Families are rule-curated for the largest contractors only.** Mid-size M&A (and Perspecta's pre-merger history inside Peraton) is not separated. Joint ventures stay stand-alone by design.
5. **β depends on a handful of extreme agency-years** (USAID, OPM, HUD). Per-agency estimates rest on about 7 points each. Predictive intervals pool all agencies by size bucket, including the USAID collapse, which widens them.
6. **Live drill-down covers award types A–D only.** The search endpoint does not return IDV transactions that way. Local archives include IDVs.
7. **Simulator is first-order:** no re-competition, substitution or subcontract flows. The "shock vs. churn" figure is a median across exposed families.
8. **Network labels** are placed greedily. In the default view the three largest DoD primes sit inside the hub cluster and are labeled on hover only.
9. **SEC financial exposure** (obligations relative to reported revenue) is deferred until Alejandro approves a contact string for the SEC's required User-Agent. (D9)
10. **Nothing from this iteration is committed yet.**
