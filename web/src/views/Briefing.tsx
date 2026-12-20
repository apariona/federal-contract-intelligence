import { Tier, entityHref, go, pct, usd } from '../lib'

/* Landing page: the question, four findings and how they were checked. Every number comes from meta.briefing,
 * computed by pipeline/export_static.py from the database, so the text cannot drift from the data. */
export const REPO_URL = 'https://github.com/apariona/federal-contract-intelligence'

function Finding({ n, tier, title, children, cta, to }: { n: number; tier: 'doc' | 'der' | 'mod'; title: string; children: React.ReactNode; cta: string; to: string }) {
  return <div className="card finding">
    <div className="finding-head"><span className="finding-n">{n}</span><Tier t={tier} /></div>
    <h2>{title}</h2>
    <p>{children}</p>
    <button className="link-btn" onClick={() => go(to)}>{cta} →</button>
  </div>
}

export default function Briefing({ meta }: { meta: any }) {
  const b = meta.briefing
  if (!b) return null
  const [gd, fisher] = ['sustained_growth', 'recent_surge'].map(c => b.growth.find((g: any) => g.category === c))
  const bt = b.backtest
  const pp = (v: number) => (v * 100).toFixed(1)
  const agree = b.checks.family_agreement.map((f: any) => `${pct(f.share, 0)} (${f.agency.replace('National Aeronautics and Space Administration', 'NASA').replace('Department of Housing and Urban Development', 'HUD')})`).join(' and ')
  return <div className="briefing">
    <section className="brief-hero">
      <div className="eyebrow">Federal Contract Intelligence · FY{meta.fiscal_years[0]}–FY{b.fy} · {meta.provenance?.snapshot ? `data as of ${meta.provenance.snapshot}` : ''}</div>
      <h1>Who benefits when the U.S. government spends money, and what happens to them when that spending changes?</h1>
      <p className="lede">An analysis of {usd(b.total)} in FY{b.fy} federal contract obligations, built from prime contract obligations reported to
        USAspending.gov. It maps which agencies buy from which contractors, follows corporate families through acquisitions, flags which
        firms depend on a single customer, and models how a budget change would pass through to them. The model was tested on years it never saw.</p>
      <div className="row" style={{ gap: 10, marginTop: 18 }}>
        <button className="primary-btn" onClick={() => go('/simulator')}>Run a spending shock</button>
        <button className="ghost-btn" onClick={() => go('/network')}>Explore the network</button>
        <a className="ghost-btn" href={REPO_URL} target="_blank" rel="noreferrer">Code and methodology ↗</a>
      </div>
    </section>

    <div className="findings">
      <Finding n={1} tier="doc" title="One buyer, a few sellers" cta="See the overview" to="/overview">
        The Department of Defense placed {pct(b.dod / b.total)} of all FY{b.fy} contract obligations. Ten corporate families received{' '}
        {pct(b.top10 / b.total)} of the total, and the 100 largest received {pct(b.top100 / b.total)}.
      </Finding>
      <Finding n={2} tier="der" title="Most large contractors have one customer" cta="See it in the network" to="/network">
        {b.dependent_80} of the 100 largest contractor families got more than 80% of their FY{b.fy} contract obligations from a single agency.
        For them, one agency's purchasing decisions set the size of their federal business.
      </Finding>
      {gd && fisher && <Finding n={3} tier="der" title="A surge is not a trend" cta="See emerging beneficiaries" to="/emerging">
        Fisher Sand &amp; Gravel's recent obligations are {fisher.surge_ratio.toFixed(0)}× its earlier average, but its year-to-year trend is not
        statistically distinguishable from noise (t = {fisher.trend_t.toFixed(1)}). General Dynamics grew far less dramatically yet rose in{' '}
        {gd.up_years_last5} of the last 5 years (t = {gd.trend_t.toFixed(1)}). The platform labels the first a one-off surge and the second sustained growth.
      </Finding>}
      <Finding n={4} tier="mod" title="Contractors move with their agency, about one-for-one" cta="See the model validation" to="/validation">
        Tested out of sample on {bt.n} agency-years, the simplest rule (incumbents' obligations scale with their agency's, minus normal churn)
        had the lowest error: {pp(bt.prop_drift)}% mean absolute log error, against {pp(bt.empirical)}% for a fitted elasticity model and{' '}
        {pp(bt.persistence)}% for "next year equals this year". The gap to the fitted model ({pp(bt.diff)} points, 90% CI {pp(bt.lo)} to {pp(bt.hi)})
        is within noise, so the simulator defaults to the simpler rule.
      </Finding>
    </div>

    <div className="grid g-21">
      <div className="card">
        <h3>Why the numbers can be trusted</h3>
        <ul className="checks">
          <li><b>Reconciled to the source.</b> Every rollup is cross-checked against the totals it should add up to, and two agency-years were
            rebuilt from USAspending's raw transaction files. Of {b.checks.pass + b.checks.warn + b.checks.fail} checks, {b.checks.pass} pass,{' '}
            {b.checks.warn} carry a documented explanation and {b.checks.fail ? `${b.checks.fail} fail` : 'none fail'}.</li>
          <li><b>Corporate families are auditable.</b> Subsidiaries are grouped under their parent using SAM.gov ownership plus{' '}
            {b.checks.rules} written rules for mergers, spin-offs and stale records, each citing its source (an SEC filing, a deal
            announcement or a documented policy). Against transaction-time parent records, the families agree on {agree} of obligations.</li>
          <li><b>Every figure carries its evidence level.</b> <Tier t="doc" /> is reported data, <Tier t="der" /> is computed from it, and{' '}
            <Tier t="mod" /> is a model estimate with its uncertainty shown.</li>
          <li><b>Traceable to the contract.</b> Contractor and agency pages list the underlying obligation actions, each linking to its record on USAspending.gov.</li>
        </ul>
        <button className="link-btn" onClick={() => go('/methodology')}>Data and methodology →</button>
      </div>
      <div className="card">
        <h3>What this is not</h3>
        <ul className="checks muted">
          <li>Obligations are commitments of funds, not budgets or contractor revenue.</li>
          <li>Concentration here means concentration of federal purchasing, not market share in an industry.</li>
          <li>The simulator is a scenario model, not a forecast: it holds everything else fixed.</li>
          <li>FY{b.fy} figures are provisional; USAspending revises recent years and DoD reports with a 90-day delay.</li>
        </ul>
        <div className="note" style={{ marginTop: 12 }}>
          Built by <b>Alejandro Pariona</b> (University of Florida, Data Science) with two AI collaborators: Claude wrote most of the code,
          and ChatGPT reviewed the methodology. Data: USAspending.gov (public domain). Not affiliated with the U.S. government.
        </div>
        <button className="link-btn" style={{ marginTop: 8 }} onClick={() => go(entityHref('F:NORTHROP').slice(1))}>Example: how Northrop Grumman's family was assembled →</button>
      </div>
    </div>
  </div>
}
