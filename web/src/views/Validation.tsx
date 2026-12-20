import { useMemo, useState } from 'react'
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Card, Loading, Tier, axis, chartTip, entityHref, pct, short, signedPct, usd, useApi } from '../lib'

const MODEL: Record<string, [string, string, string]> = {
  persistence: ['Persistence', 'Next year = this year', '#5c677b'],
  persistence_drift: ['Persistence + drift', 'This year × average historical cohort change', '#8b97ab'],
  proportional: ['Proportional', 'Cohort moves 1:1 with the agency', '#5aa9ff'],
  proportional_drift: ['Proportional + drift', '1:1 with the agency, plus historical churn drift', '#3ccf91'],
  empirical: ['Empirical elasticity', 'exp(α + β·Δlog agency), α and β fit on prior years only', '#f5b74f'],
}

function Forest({ rows, ref1 = 1, label }: { rows: { name: string; b: number; lo: number; hi: number; strong?: boolean; sub?: string }[]; ref1?: number; label: (r: any) => string }) {
  const lo = Math.min(0, ...rows.map(r => r.lo)), hi = Math.max(1.3, ...rows.map(r => r.hi))
  const X = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`
  return <div>
    {rows.map((r, i) => <div key={i} style={{ display: 'grid', gridTemplateColumns: 'minmax(150px, 260px) 1fr 118px', gap: 10, alignItems: 'center', padding: '4px 0', borderBottom: '1px solid #1a2232' }}>
      <div style={{ fontSize: 12.5, fontWeight: r.strong ? 650 : 400 }} title={r.sub}>{r.name}{r.sub && <div className="faint" style={{ fontSize: 11 }}>{r.sub}</div>}</div>
      <div style={{ position: 'relative', height: 16 }}>
        <div style={{ position: 'absolute', left: X(ref1), top: -3, bottom: -3, borderLeft: '1px dashed #5c677b' }} />
        <div style={{ position: 'absolute', left: X(0), top: -3, bottom: -3, borderLeft: '1px solid #2c3850' }} />
        <div style={{ position: 'absolute', left: X(r.lo), width: `calc(${X(r.hi)} - ${X(r.lo)})`, top: 7, height: 2, background: r.strong ? '#f5b74f' : '#5aa9ff' }} />
        <div style={{ position: 'absolute', left: `calc(${X(r.b)} - 5px)`, top: 3, width: 10, height: 10, borderRadius: 5, background: r.strong ? '#f5b74f' : '#5aa9ff' }} />
      </div>
      <div className="num r" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{label(r)}</div>
    </div>)}
    <div className="faint" style={{ fontSize: 11, marginTop: 4 }}>Dashed line: β = 1 (proportional pass-through). Bars: 90% intervals.</div>
  </div>
}

export default function Validation() {
  const d = useApi('/validation')
  const [ci, setCi] = useState(0)
  const yearly = useMemo(() => {
    if (!d) return []
    const by: Record<number, any> = {}
    d.by_year.forEach((r: any) => { (by[r.fy] ??= { fy: r.fy })[r.model] = r.mean_abs_log_err })
    return Object.values(by)
  }, [d])
  if (!d) return <Loading />
  const S = Object.fromEntries(d.summary.map((s: any) => [s.model, s]))
  const cmp = d.comparison[0], cmp0 = d.comparison[1], m = d.main, h = d.heterogeneity
  const best = d.summary[0].model
  const cases = d.replay_cases
  const cur = cases[ci]
  const curCoh = d.replay_cohort.filter((r: any) => r.agency === cur?.agency && r.fy === cur?.fy)
  const curRows = d.replay.filter((r: any) => r.agency === cur?.agency && r.fy === cur?.fy)
  const infl = [...d.points].sort((a: any, b: any) => b.cooks - a.cooks).slice(0, 6)
  const sens = d.sensitivity.find((s: any) => s.variant.startsWith("Excluding influential"))
  return <div className="grid">
    <div className="verdict">
      <div className="row" style={{ marginBottom: 6 }}><Tier t="mod" /><b style={{ fontSize: 15 }}>Verdict: the simulator defaults to proportional pass-through</b></div>
      <div className="note" style={{ fontSize: 13, color: '#c2cbda' }}>
        In a chronological out-of-sample backtest ({S.empirical?.n} agency-year cohorts, FY2022–FY{Math.max(...d.by_year.map((r: any) => r.fy))}, each
        fit only on earlier years), <b>{MODEL[best][0]}</b> has the lowest error.
        The estimated elasticity is <b>not better</b> than proportional + drift: the mean absolute log error difference is {cmp.mean_diff >= 0 ? '+' : ''}{cmp.mean_diff.toFixed(3)} (90% CI {cmp.lo.toFixed(3)} to {cmp.hi.toFixed(3)}),
        and it wins in only {pct(cmp.share_empirical_better, 0)} of cohorts. Almost all of its gain over plain proportional ({cmp0.mean_diff.toFixed(3)}) comes from the churn drift α, which cancels when a
        scenario is compared with its no-shock counterfactual. The pooled β = {m.beta.toFixed(2)} is driven by a few extreme agency-years: without
        the {sens ? m.n - sens.n : ''} most influential points, β = {sens?.beta.toFixed(2)} ({sens?.lo.toFixed(2)}–{sens?.hi.toFixed(2)}).
      </div>
    </div>

    <div className="grid g2">
      <Card title="Backtest scoreboard" tier="mod" sub="Predicting each agency's incumbent cohort obligations next year, given the realized agency change">
        <table className="t">
          <thead><tr><th>Model</th><th className="r">Mean |log err|</th><th className="r">Median</th><th className="r">|Δagency| ≥ 15%</th><th className="r">Error / agency $</th></tr></thead>
          <tbody>{d.summary.map((s: any) => <tr key={s.model}>
            <td><span className="dot" style={{ background: MODEL[s.model][2] }} /><b style={{ fontWeight: s.model === best ? 700 : 500 }}>{MODEL[s.model][0]}</b>
              <div className="faint" style={{ fontSize: 11, marginLeft: 15 }}>{MODEL[s.model][1]}</div></td>
            <td className="r num">{s.mean_abs_log_err.toFixed(3)}</td><td className="r num muted">{s.median_abs_log_err.toFixed(3)}</td>
            <td className="r num">{s.mean_abs_log_err_big?.toFixed(3)} <span className="faint">n={s.n_big}</span></td>
            <td className="r num muted">{pct(s.wape)}</td></tr>)}</tbody>
        </table>
        <div className="note" style={{ marginTop: 8 }}>Cohort outcomes are interval-censored: members that drop out of the ranked list have obligations between 0 and the list floor.
          Errors use the midpoint; the bounds give the same ranking.</div>
      </Card>
      <Card title="Out-of-sample error by target year" tier="mod">
        <ResponsiveContainer width="100%" height={250}>
          <LineChart data={yearly} margin={{ left: 0, right: 8, top: 6 }}>
            <CartesianGrid stroke="#1c2536" vertical={false} />
            <XAxis dataKey="fy" {...axis} tickFormatter={v => 'FY' + String(v).slice(2)} />
            <YAxis {...axis} width={40} />
            <Tooltip {...chartTip} formatter={(v: any, k: any) => [Number(v).toFixed(3), MODEL[k]?.[0]]} labelFormatter={l => 'FY' + l} />
            <Legend formatter={(k: string) => <span style={{ fontSize: 11, color: '#8b97ab' }}>{MODEL[k]?.[0]}</span>} />
            {Object.keys(MODEL).map(k => <Line key={k} dataKey={k} stroke={MODEL[k][2]} strokeWidth={k === 'empirical' || k === 'proportional_drift' ? 2.4 : 1.3} dot={false} />)}
          </LineChart>
        </ResponsiveContainer>
      </Card>
    </div>

    <div className="grid g-12">
      <Card title="What β means" tier="mod">
        <div className="kv" style={{ marginBottom: 10 }}>
          <span>Cohort elasticity β</span><span className="num">{m.beta.toFixed(2)} (90% CI {m.lo.toFixed(2)}–{m.hi.toFixed(2)})</span>
          <span>Churn drift α</span><span className="num">{signedPct(Math.expm1(m.alpha))} / yr at flat agency obligations</span>
          <span>Marginal dollar capture</span><span className="num">≈ {m.dollar_capture.toFixed(2)} per $1</span>
          <span>Agency-years</span><span className="num">{m.n}</span>
        </div>
        <div className="note">β is a <b>log-change elasticity</b>. A 10% rise in an agency's contract obligations goes with about a {(m.beta * 10).toFixed(1)}% rise in
          obligations to last year's incumbent cohort, relative to drift. It is <b>not</b> the share of new dollars incumbents capture.
          That share is ∂C/∂A = β · C/A. Incumbents held a median {pct(m.dollar_capture / m.beta, 0)} of agency obligations, so they capture about
          ${m.dollar_capture.toFixed(2)} of each marginal dollar.</div>
      </Card>
      <Card title="Sensitivity of β" tier="mod" sub="Estimator, censoring treatment, sample and interval method">
        <Forest rows={d.sensitivity.map((s: any) => ({ name: s.variant, b: s.beta, lo: s.lo, hi: s.hi, strong: s.variant.startsWith('Main'), sub: s.note }))}
          label={r => `${r.b.toFixed(2)} [${r.lo.toFixed(2)}, ${r.hi.toFixed(2)}]`} />
        <div className="note" style={{ marginTop: 8 }}>Survivorship: dropping censored cohort members lowers β (survivors {d.sensitivity.find((s: any) => s.variant === 'Survivors only')?.beta.toFixed(2)}),
          so the v0.1 survivor-based estimator was not conservative.</div>
      </Card>
    </div>

    <div className="grid g2">
      <Card title="Agency heterogeneity" tier="mod" sub={`Per-agency β, empirical-Bayes shrunk toward the pooled value · I² = ${pct(h.I2, 0)}, τ = ${h.tau.toFixed(2)} (Q = ${h.Q.toFixed(0)}, df = ${h.df})`}>
        <div style={{ maxHeight: 420, overflowY: 'auto' }}>
          <Forest rows={d.per_agency.map((a: any) => ({ name: short(a.agency), b: a.beta, lo: a.lo, hi: a.hi, sub: `raw ${a.beta_raw.toFixed(2)} ± ${a.se.toFixed(2)}, n = ${a.n}` }))}
            label={r => r.b.toFixed(2)} />
        </div>
        <div className="note" style={{ marginTop: 8 }}>I² = {pct(h.I2, 0)}: most of the spread in raw agency slopes is real heterogeneity, not noise. A single pooled β misdescribes some agencies,
          but per-agency series have only about 7 points each, so shrinkage is necessary.</div>
      </Card>
      <Card title="Influential observations" tier="mod" sub="Largest Cook's distances in the pooled fit">
        <svg viewBox="0 0 400 220" style={{ width: '100%', maxHeight: 280 }}>
          {(() => {
            const X = (x: number) => 200 + x * 120, Y = (y: number) => 110 - y * 75
            const cut = 4 / d.points.length
            return <>
              <line x1={0} x2={400} y1={110} y2={110} stroke="#222c3e" /><line x1={200} x2={200} y1={0} y2={220} stroke="#222c3e" />
              <line x1={X(-1.5)} y1={Y(-1.5)} x2={X(1.5)} y2={Y(1.5)} stroke="#5c677b" strokeDasharray="4 3" />
              <line x1={X(-1.5)} y1={Y(m.alpha - 1.5 * m.beta)} x2={X(1.5)} y2={Y(m.alpha + 1.5 * m.beta)} stroke="#f5b74f" strokeWidth={1.8} />
              {d.points.map((p: any, i: number) => <circle key={i} cx={X(p.x)} cy={Y(p.y)} r={p.cooks > cut ? 4 : 2.4}
                fill={p.cooks > cut ? '#ff7a90' : '#5aa9ff'} fillOpacity={0.7}><title>{`${p.agency} FY${p.fy}: Δlog agency ${p.x.toFixed(2)}, cohort ${p.y.toFixed(2)}`}</title></circle>)}
              <text x={396} y={106} textAnchor="end" fontSize={9} fill="#5c677b">Δlog agency</text>
              <text x={204} y={10} fontSize={9} fill="#5c677b">Δlog incumbent cohort</text>
            </>
          })()}
        </svg>
        <table className="t"><tbody>{infl.map((p: any) => <tr key={p.agency + p.fy}><td>{short(p.agency)} FY{p.fy}</td>
          <td className="r num">Δagency {signedPct(Math.expm1(p.x), 0)}</td><td className="r num">cohort {signedPct(Math.expm1(p.y), 0)}</td>
          <td className="r num muted">D = {p.cooks.toFixed(2)}</td></tr>)}</tbody></table>
      </Card>
    </div>

    <Card title="Coefficient uncertainty vs. predictive uncertainty" tier="mod" sub="The simulator reports both, separately">
      <div className="grid g2">
        <div className="note"><b>Coefficient uncertainty</b> is how precisely the average pass-through β is known: 90% CI {m.lo.toFixed(2)}–{m.hi.toFixed(2)}.
          It drives the range on the <i>effect</i> of a shock relative to a no-shock counterfactual. Per contractor it is small.
          <br /><br /><b>Predictive uncertainty</b> is how far an individual contractor's next-year obligations from an agency land from the model's forecast,
          measured on out-of-sample residuals. It includes ordinary churn (contracts ending, option years, lumpy awards) and is much larger.
          For most contractors a ±10% agency shock sits inside the band they would face anyway.</div>
        <table className="t">
          <thead><tr><th>Prior-year obligations from agency</th><th className="r">10th pct</th><th className="r">Median</th><th className="r">90th pct</th><th className="r">Dropped from list</th><th className="r">n</th></tr></thead>
          <tbody>{d.intervals.map((r: any) => <tr key={r.bucket}><td>{r.bucket}</td>
            <td className="r num">{r.q10.toFixed(2)}×</td><td className="r num">{r.q50.toFixed(2)}×</td><td className="r num">{r.q90.toFixed(2)}×</td>
            <td className="r num muted">{pct(r.dropout_rate, 0)}</td><td className="r num faint">{r.n.toLocaleString()}</td></tr>)}</tbody>
        </table>
      </div>
    </Card>

    {cur && <Card title="Historical shock replay" tier="mod" sub="The largest agency shocks in the out-of-sample years, replayed with models fit only on earlier years"
      right={<select value={ci} onChange={e => setCi(+e.target.value)}>{cases.map((c: any, i: number) =>
        <option key={i} value={i}>{short(c.agency)} FY{c.fy} ({signedPct(Math.expm1(c.x), 0)})</option>)}</select>}>
      <div className="grid g-12">
        <div>
          <div className="kv" style={{ marginBottom: 10 }}>
            <span>Agency change</span><span className="num">{signedPct(Math.expm1(cur.x), 0)} ({short(cur.agency)}, FY{cur.fy - 1}→FY{cur.fy})</span>
            <span>Cohort FY{cur.fy - 1}</span><span className="num">{usd(curCoh[0]?.C0)}</span>
            <span>Actual FY{cur.fy}</span><span className="num">{usd(curCoh[0]?.actual_mid)} <span className="faint">[{usd(curCoh[0]?.actual_lo)} – {usd(curCoh[0]?.actual_hi)}]</span></span>
          </div>
          <table className="t"><thead><tr><th>Model</th><th className="r">Predicted</th><th className="r">log err</th></tr></thead>
            <tbody>{curCoh.map((r: any) => <tr key={r.model}><td><span className="dot" style={{ background: MODEL[r.model][2] }} />{MODEL[r.model][0]}</td>
              <td className="r num">{usd(r.pred)}</td><td className="r num">{Math.log(r.pred / r.actual_mid).toFixed(2)}</td></tr>)}</tbody></table>
        </div>
        <table className="t">
          <thead><tr><th>Largest incumbents</th><th className="r">FY{cur.fy - 1}</th><th className="r">Proportional</th><th className="r">Empirical</th><th className="r">Actual FY{cur.fy}</th></tr></thead>
          <tbody>{curRows.map((r: any) => <tr key={r.recipient_id}>
            <td className="name">{r.entity_id ? <a href={entityHref(r.entity_id)}>{r.name}</a> : r.name}</td>
            <td className="r num muted">{usd(r.a0)}</td><td className="r num">{usd(r.pred_proportional)}</td><td className="r num">{usd(r.pred_empirical)}</td>
            <td className="r num">{r.censored ? <span className="faint" title="Not in the ranked list: below the list floor">below list</span> : usd(r.actual)}</td></tr>)}</tbody>
        </table>
      </div>
    </Card>}
  </div>
}
