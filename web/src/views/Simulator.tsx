import { useEffect, useMemo, useState } from 'react'
import { Card, Kpi, Loading, Tier, api, entityHref, pct, sectorHref, short, signedPct, signedUsd, usd } from '../lib'

type Shock = { agency: string; pct: number }

function Decomposition({ dec, mode }: { dec: any; mode: string }) {
  const tot = Math.abs(dec.total) || 1
  const sign = dec.total < 0 ? -1 : 1
  const seg = [
    { k: 'Named contractors (modeled)', v: dec.named_modeled * sign, c: '#5aa9ff' },
    { k: mode === 'empirical' ? 'Elasticity gap: not passed to incumbents' : 'Elasticity gap', v: -dec.elasticity_gap * sign, c: '#f5b74f' },
    { k: 'Vendors outside the ranked lists', v: dec.outside_named * sign, c: '#5c677b' },
  ].filter(s => Math.abs(s.v) > tot * 0.002)
  return <div>
    <div className="stack">{seg.map(s => <div key={s.k} style={{ width: `${Math.max(0, s.v) / tot * 100}%`, background: s.c }} title={`${s.k}: ${usd(s.v * sign)}`}>
      {s.v / tot > 0.12 ? usd(s.v * sign) : ''}</div>)}</div>
    <div className="legend-row">{seg.map(s => <span key={s.k}><span className="dot" style={{ background: s.c }} />{s.k}: <b className="num">{signedUsd(s.v * sign)}</b></span>)}</div>
    <div className="note" style={{ marginTop: 6 }}>Total change in contract obligations: <b className="num">{signedUsd(dec.total)}</b>. Named contractors hold
      {' '}{usd(Math.abs(dec.named_proportional))} of it at proportional pass-through. The rest goes to vendors below the ranked-list thresholds, and that part is not attributed to any
      company.{mode === 'empirical' && <> Under the empirical β, incumbents absorb only part of the shock, and the gap is implied reallocation to new or long-tail vendors.</>}</div>
  </div>
}

export default function Simulator({ meta }: { meta: any }) {
  const civilian = meta.major_agencies.filter((a: string) => a !== 'Department of Defense' && a !== 'Department of Veterans Affairs')
  const PRESETS: [string, Shock[]][] = [
    ['DoD contract obligations +10%', [{ agency: 'Department of Defense', pct: 10 }]],
    ['Civilian −15% (12 agencies)', civilian.slice(0, 12).map((a: string) => ({ agency: a, pct: -15 }))],
    ['USAID −80%, State −20%', [{ agency: 'Agency for International Development', pct: -80 }, { agency: 'Department of State', pct: -20 }]],
    ['VA +10%, HHS −10%', [{ agency: 'Department of Veterans Affairs', pct: 10 }, { agency: 'Department of Health and Human Services', pct: -10 }]],
  ]
  const [shocks, setShocks] = useState<Shock[]>(() => {
    const p = sessionStorage.getItem('sim-preset'); sessionStorage.removeItem('sim-preset')
    return p ? JSON.parse(p) : PRESETS[0][1]
  })
  const [mode, setMode] = useState<'proportional' | 'empirical'>('proportional')
  const [sortBy, setSortBy] = useState<'dollars' | 'percent'>('dollars')
  const [res, setRes] = useState<any>(null)
  useEffect(() => {
    const t = setTimeout(() => api('/simulate', { shocks: shocks.filter(s => meta.agencies.some((a: any) => a.agency === s.agency)), mode }).then(setRes), 200)
    return () => clearTimeout(t)
  }, [shocks, mode])
  const ents = useMemo(() => {
    if (!res) return []
    const e = [...res.entities]
    if (sortBy === 'percent') e.sort((a, b) => Math.abs(b.pct_of_obligations ?? 0) - Math.abs(a.pct_of_obligations ?? 0))
    return e.filter(x => sortBy === 'dollars' || x.baseline > 1e8).slice(0, 40)
  }, [res, sortBy])
  const unused = meta.major_agencies.filter((a: string) => !shocks.some(s => s.agency === a))
  const maxSec = res ? Math.max(...res.sectors.map((s: any) => Math.abs(s.delta)), 1) : 1
  const exposed = res ? [...res.entities].filter((x: any) => x.baseline > 1e8).sort((a: any, b: any) => Math.abs(b.pct_of_obligations) - Math.abs(a.pct_of_obligations))[0] : null

  return <div className="grid">
    <div className="callout">
      <Tier t="mod" />&nbsp; <b>Scenario model, not a forecast.</b> You set a change in an agency's <b>contract obligations</b> (not its appropriation or budget). Each contractor's
      documented FY{meta.latest} obligations from that agency are scaled by (1 + shock)<sup>β</sup>. The default is <b>β = 1</b> (proportional), the rule that did best in the
      out-of-sample backtest (see Model Validation). Effects are relative to a no-shock counterfactual. Obligations are not contractor revenue.
    </div>
    <div className="grid g-12">
      <div className="grid" style={{ alignContent: 'start' }}>
        <Card title="Scenario" right={<div className="tabs">
          <button className={mode === 'proportional' ? 'on' : ''} onClick={() => setMode('proportional')}>Proportional (default)</button>
          <button className={mode === 'empirical' ? 'on' : ''} onClick={() => setMode('empirical')}>Empirical β</button></div>}>
          <div className="row" style={{ marginBottom: 10 }}>{PRESETS.map(([n, s]) =>
            <button key={n} className="pill" style={{ border: 0, cursor: 'pointer' }} onClick={() => setShocks(s)}>{n}</button>)}</div>
          {shocks.map((s, i) => <div className="shock" key={s.agency}>
            <span title={s.agency}>{short(s.agency)}</span>
            <input type="range" min={-100} max={50} step={1} value={s.pct} aria-label={`${s.agency} change in contract obligations`}
              onChange={e => setShocks(x => x.map((y, j) => j === i ? { ...y, pct: +e.target.value } : y))} />
            <span className={`num ${s.pct > 0 ? 'pos' : s.pct < 0 ? 'neg' : ''}`}>{s.pct > 0 ? '+' : ''}{s.pct}%</span>
            <a onClick={() => setShocks(x => x.filter((_, j) => j !== i))} aria-label="Remove shock">✕</a>
          </div>)}
          <select style={{ marginTop: 10, width: '100%' }} value="" onChange={e => e.target.value && setShocks(x => [...x, { agency: e.target.value, pct: -10 }])}>
            <option value="">+ Add an agency obligation shock…</option>{unused.map((a: string) => <option key={a}>{a}</option>)}</select>
        </Card>
        {res && <Card title="Pass-through assumption" tier="mod">
          <table className="t"><thead><tr><th>Agency</th><th className="r">Δ obligations</th><th className="r">β used</th><th className="r">Empirical 90% CI</th></tr></thead>
            <tbody>{res.agencies.map((a: any) => <tr key={a.agency}><td title={a.beta_source}>{short(a.agency)}</td><td className={`r num ${a.delta > 0 ? 'pos' : 'neg'}`}>{signedUsd(a.delta)}</td>
              <td className="r num">{a.beta.toFixed(2)}</td><td className="r num muted">{a.beta_lo.toFixed(2)}–{a.beta_hi.toFixed(2)}</td></tr>)}</tbody></table>
          <div className="note" style={{ marginTop: 8 }}>β is a log-change elasticity of the incumbent cohort, not a dollar share
            (pooled β = {res.global_beta.beta.toFixed(2)}, 90% CI {res.global_beta.lo.toFixed(2)}–{res.global_beta.hi.toFixed(2)}).
            In the backtest, β = 1 with churn drift was at least as accurate. The empirical estimate is driven by a few extreme agency-years.</div>
        </Card>}
      </div>
      <div className="grid" style={{ alignContent: 'start' }}>
        {!res ? <Loading /> : <>
          <div className="grid g3">
            <Kpi label="Change in contract obligations" tier="mod" value={signedUsd(res.total_delta)} foot={`across ${res.agencies.length} agenc${res.agencies.length === 1 ? 'y' : 'ies'}, vs FY${res.fy}`} />
            <Kpi label="Attributed to named contractors" tier="mod" value={signedUsd(res.attributed_delta)}
              foot={`${pct(res.attributed_delta / res.total_delta, 0)} of the change · ${res.n_entities} families`} />
            <Kpi label="Shock vs. normal churn" tier="mod" value={res.median_churn_ratio == null ? '—' : `${res.median_churn_ratio.toFixed(2)}×`}
              foot={<>median |effect| ÷ half-width of a family's no-shock 80% band (1× = a typical year's swing).{' '}
                {res.share_within_churn != null && <>{pct(res.share_within_churn, 0)} of shocked outcomes stay inside that band.</>}</>} />
          </div>
          <Card title="Where the shock goes" tier="mod"><Decomposition dec={res.decomposition} mode={mode} /></Card>
          <Card title="Contractor impact" tier="mod" right={<div className="tabs">
            <button className={sortBy === 'dollars' ? 'on' : ''} onClick={() => setSortBy('dollars')}>Largest $ effect</button>
            <button className={sortBy === 'percent' ? 'on' : ''} onClick={() => setSortBy('percent')}>Most exposed (&gt;$100M)</button></div>}
            sub={exposed ? <>Most exposed: <b>{exposed.name}</b> ({signedPct(exposed.pct_of_obligations, 0)} of its FY{res.fy} federal contract obligations)</> : null}>
            <table className="t">
              <thead><tr><th>Contractor</th><th className="r">FY{res.fy} obligations</th><th className="r">From shocked agencies</th><th className="r">Effect</th>
                <th className="r" title="Coefficient uncertainty: beta 90% CI">Effect range (β)</th>
                <th className="r" title="Predictive uncertainty: 80% interval of next-year obligations from the shocked agencies, from out-of-sample residuals">Outcome range (80%)</th>
                <th className="r">% of obligations</th></tr></thead>
              <tbody>{ents.map((e: any) => <tr key={e.entity_id}>
                <td className="name"><a href={entityHref(e.entity_id)}>{e.name}</a></td>
                <td className="r num muted">{usd(e.baseline)}{e.lower_bound ? '*' : ''}</td>
                <td className="r num muted">{usd(e.exposed)}</td>
                <td className={`r num ${e.delta > 0 ? 'pos' : 'neg'}`}>{signedUsd(e.delta)}</td>
                <td className="r num faint">{usd(e.coef_lo)} … {usd(e.coef_hi)}</td>
                <td className="r num" style={{ color: e.effect_within_churn ? 'var(--faint)' : 'var(--text)' }}>{usd(e.pred_lo)} – {usd(e.pred_hi)}</td>
                <td className={`r num ${e.delta > 0 ? 'pos' : 'neg'}`}>{signedPct(e.pct_of_obligations)}</td>
              </tr>)}</tbody>
            </table>
            <div className="note" style={{ marginTop: 6 }}>Effect range: the effect under the empirical β's 90% CI (coefficient uncertainty). Outcome range: where FY{res.fy + 1} obligations
              from the shocked agencies are likely to land (80%), including normal contract churn. That predictive uncertainty is far larger, and greyed values mean the shock is
              inside the band the contractor faces anyway. * Baseline is a lower bound.</div>
          </Card>
          <Card title="Industry impact" tier="mod" sub="Uses the complete agency × NAICS-sector matrix, so it covers every vendor, named or not">
            <table className="t"><tbody>{res.sectors.slice(0, 12).map((s: any) => <tr key={s.sector}>
              <td className="name" style={{ maxWidth: 260 }}><a href={sectorHref(s.sector)}>{s.sector_name}</a></td>
              <td style={{ width: 160 }}><div className="bar"><i style={{ width: `${Math.abs(s.delta) / maxSec * 100}%`, background: s.delta > 0 ? 'var(--pos)' : 'var(--neg)' }} /></div></td>
              <td className={`r num ${s.delta > 0 ? 'pos' : 'neg'}`}>{signedUsd(s.delta)}</td>
              <td className="r num muted">{signedPct(s.pct)} of sector</td>
              <td className="r num faint">{usd(s.baseline)}</td></tr>)}</tbody></table>
          </Card>
        </>}
      </div>
    </div>
  </div>
}
