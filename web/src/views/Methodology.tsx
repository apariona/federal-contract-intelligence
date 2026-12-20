import { Card, Tier, go, pct, usd } from '../lib'

const STATUS: Record<string, string> = { pass: 'var(--pos)', warn: 'var(--warn)', fail: 'var(--neg)' }

export default function Methodology({ meta }: { meta: any }) {
  const p = meta.provenance ?? {}
  return <div className="grid g-21">
    <div className="card md">
      <div className="hero-title">Data & methodology</div>
      <p>Every figure carries one of three evidence tiers:</p>
      <ul>
        <li><Tier t="doc" /> <b>Documented</b>: contract obligations exactly as agencies report them to USAspending.gov (sourced from FPDS), plus individual transaction records.</li>
        <li><Tier t="der" /> <b>Derived</b>: deterministic computations on documented data, such as corporate-family rollups, shares, growth classifications, CR4/HHI, network communities and similarity.
          They are exact given the inputs and inherit the coverage limits below.</li>
        <li><Tier t="mod" /> <b>Modeled</b>: statistical estimates and scenario outputs (pass-through elasticity, backtests, the shock simulator). They depend on stated assumptions.</li>
      </ul>

      <h2>Source and scope</h2>
      <p>Public USAspending API v2. Scope is prime <b>contract obligations</b>: definitive contracts, purchase orders, delivery and task orders (award types A–D), and obligations recorded directly on
        <b> indefinite-delivery vehicles</b> (IDV types). Fiscal years {meta.fiscal_years[0]}–{meta.latest}, by action date. IDVs are under 2% of government-wide obligations but about a quarter
        of NASA's and a sixth of HHS's, so leaving them out understated those agencies. Obligations are commitments of funds. They are not outlays, budget authority or contractor revenue.
        Grants, loans and sub-awards are out of scope.</p>
      <p>All search slices come from a <b>single dated snapshot</b> ({p.snapshot ?? p.fetched_to}). USAspending revises recent fiscal years daily, and DoD reports with a 90-day delay, so FY{meta.latest}{' '}
        values are provisional. An earlier build mixed responses from two times of day, which showed up as a 0.8% award-vs-total gap. Keying the cache by snapshot removed it.</p>

      <h2>How the dataset is assembled</h2>
      <p>The search API returns ranked slices, not a full transaction table. For each fiscal year the pipeline pulls:</p>
      <ul>
        <li>every toptier agency's total, split into awards and IDVs (complete);</li>
        <li>the top 1,000 recipients government-wide;</li>
        <li>the top 100 recipients inside each of the {meta.major_agencies.length} largest agencies (top 300 for DoD): the network edges;</li>
        <li>every agency inside each 2-digit NAICS prefix (a complete sector × agency matrix);</li>
        <li>the top 100 recipients inside each NAICS prefix, for concentration metrics.</li>
      </ul>
      <p>For contract-level drill-down and auditing, agency-year <b>bulk transaction archives</b> are loaded into Parquet and DuckDB. Where an archive is loaded, profile pages show its
        transactions with the archive's sha256. Elsewhere they query USAspending live. Every record links to its USAspending award page.</p>

      <h2>Corporate families</h2>
      <p>Each recipient (UEI) is placed in a family in three steps, and every step is logged and shown on the contractor profile:</p>
      <ol>
        <li><b>SAM.gov parent link</b> from the USAspending recipient profile;</li>
        <li><b>audited override rules</b> (<span className="num">pipeline/reference/corporate_families.csv</span>, {meta.family_rules?.length} rules, each with a source citation). They fix stale or wrong parents,
          such as Northrop Grumman entities whose SAM parent is a shell and Huntington Ingalls entities parented to a small subsidiary. They encode M&A with fiscal-year windows,
          and they dissolve private-equity sponsors and holding shells, which are not treated as operating parents;</li>
        <li><b>name-normalized merge</b> of families whose normalized names match.</li>
      </ol>
      <p>Two bases are kept. <b>Current ownership</b> (the default) applies today's family to every year, which gives pro forma comparisons. <b>As owned</b> credits each year to the owner at that time.
        Against transaction-time parent names in the bulk archives, resolved families agree on {meta.pilot?.map((x: any) => `${pct(x.reconciliation.resolved_family_agrees_share, 0)} (${x.reconciliation.agency.replace(/^(Department of |National )/, '')})`).join(' and ')} of obligations.</p>

      <h2>Key analytics</h2>
      <ul>
        <li><b>Dependence</b>: share of a family's obligations from its #1 agency, plus the Herfindahl index across agencies.</li>
        <li><b>Growth patterns</b>: a classification separates <i>sustained growth</i> (up in at least 3 of the last 5 years, log-linear trend t ≥ 2, at least 6 observations) from a <i>recent surge</i>{' '}
          (latest year at least 2× the prior 3-year median without a sustained trend), and also flags rebound, volatile, recent drop, sustained decline, new to top tier and left top tier.
          A family absent from every baseline list is <i>censored</i> (below the list threshold), never set to zero.</li>
        <li><b>Federal procurement concentration</b>: CR4 and HHI of contract obligations within a NAICS sector or agency. They describe the government's buying, not commercial market structure.
          The denominator is the larger of the net total and positive obligations to ranked families, because de-obligations can shrink the net total.
          This fixed v0.1's 107% CR4 for Management of Companies. Sector-years under $250M are flagged as immaterial. For reference, the 2023 Merger Guidelines treat HHI above 1,800 as highly concentrated.</li>
        <li><b>Procurement ecosystems</b>: Louvain communities on the weighted agency–contractor graph for FY{meta.window[0]}–{meta.window.at(-1)} combined (edges ≥ $5M).
          Weighted PageRank measures influence. Betweenness on edges ≥ $25M identifies brokers.</li>
        <li><b>Pass-through elasticity β</b>: for each agency-year, the log change in obligations to the prior year's incumbent cohort, regressed on the log change in the agency's total.
          Cohort members that drop out of the ranked list are interval-censored. The main estimate sets them at half the list floor and brackets that with zero and the full floor.
          β is a <b>log-change elasticity</b>. It is <b>not</b> the share of new dollars incumbents capture. That share is β × (incumbent share of agency obligations).
          The <a onClick={() => go('/validation')} style={{ cursor: 'pointer' }}>Model Validation</a> page reports a chronological out-of-sample backtest, sensitivity analysis,
          heterogeneity and influential points. Because the estimate does not beat proportional pass-through out of sample, the simulator defaults to β = 1.</li>
      </ul>

      <h2>Known limitations</h2>
      <ul>
        <li>Long-tail vendors are under-represented in contractor-level views. Agency, sector and sector × agency totals are complete.</li>
        <li>NASA FY2025: bulk transactions total 2.2% more than the API's in-scope total, and the gap traces to IDV-coded rows that the API's IDV filter misses. This inconsistency is inside
          USAspending and remains open. HUD FY2025 reconciles exactly.</li>
        <li>Obligations are lumpy. Multi-year awards land in one year, and de-obligations can make a year negative (HUD FY2025: −$1.3B net).</li>
        <li>Some histories cannot be separated with the data available, such as Perspecta's pre-merger obligations within Peraton. Joint ventures stay stand-alone by design.</li>
        <li>The simulator is first-order. It ignores re-competition, substitution and subcontracting flows, and its individual-contractor outcomes are dominated by normal contract churn.</li>
      </ul>
    </div>
    <div className="grid" style={{ alignContent: 'start' }}>
      <Card title="Reconciliation checks" tier="der" sub="Run on every build. Warnings are explained, not hidden">
        {meta.reconciliation.map((r: any, i: number) => <div key={i} style={{ padding: '7px 0', borderBottom: '1px solid #1a2232', fontSize: 12.5 }}>
          <span className="pill" style={{ color: STATUS[r.status], fontWeight: 650 }}>{r.status}</span> <b>{r.check}</b>
          <div className="faint" style={{ marginTop: 3 }}>{r.detail}</div></div>)}
      </Card>
      <Card title="Coverage by fiscal year" tier="der" sub="How much of total in-scope obligations each slice captures">
        <table className="t"><thead><tr><th>FY</th><th className="r">Total</th><th className="r">of which IDV</th><th className="r">Top-1000</th><th className="r">Agency edges</th><th className="r">List floor</th></tr></thead>
          <tbody>{meta.coverage.map((c: any) => <tr key={c.fy}><td className="num">{c.fy}</td><td className="r num">{usd(c.total_obligations)}</td>
            <td className="r num muted">{usd(c.idv_obligations)}</td>
            <td className="r num">{pct(c.govwide_top_captured / c.total_obligations, 0)}</td>
            <td className="r num">{pct(c.agency_edges_captured / c.total_obligations, 0)}</td>
            <td className="r num muted">{usd(c.threshold)}</td></tr>)}</tbody></table>
      </Card>
      <Card title="Provenance" tier="doc" sub="Recorded in the database at build time">
        <div className="kv">
          <span>Snapshot</span><span className="num">{p.snapshot ?? '—'}</span>
          <span>Built</span><span className="num">{p.built_at}</span>
          <span>Code</span><span className="num">{p.git_commit}{p.git_dirty ? ' (uncommitted changes)' : ''}</span>
          <span>Raw responses</span><span className="num">{p.raw_responses?.toLocaleString()}</span>
          <span>Extract sha256</span><span className="num" title={p.extract_sha256}>{p.extract_sha256?.slice(0, 16)}…</span>
          <span>Rules sha256</span><span className="num" title={p.rules_sha256}>{p.rules_sha256?.slice(0, 16)}…</span>
          <span>Transactions</span><span className="num">{p.transactions_loaded?.toLocaleString() ?? 0} loaded from bulk archives</span>
        </div>
      </Card>
    </div>
  </div>
}
