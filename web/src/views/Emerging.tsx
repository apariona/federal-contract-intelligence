import { useState } from 'react'
import { CATEGORY, CatPill, Card, Loading, Spark, Tier, entityHref, pct, sectorHref, short, signedPct, signedUsd, usd, useApi } from '../lib'

export default function Emerging() {
  const [minRecent, setMin] = useState(5e7)
  const [status, setStatus] = useState('')
  const [side, setSide] = useState<'gainers' | 'losers'>('gainers')
  const d = useApi(`/emerging?min_recent=${minRecent}${status ? '&category=' + status : ''}`)
  if (!d) return <Loading />
  const b = `FY${d.base_years[0]}–${String(d.base_years.at(-1)).slice(2)}`, r = `FY${d.recent_years[0]}–${String(d.recent_years.at(-1)).slice(2)}`
  const rows = d[side]
  const maxShift = Math.max(...d.sector_shift.map((s: any) => Math.abs(s.recent - s.base)))
  return <div className="grid">
    <div className="callout info">
      Each contractor family's average annual contract obligations in <b>{r}</b> are compared with its <b>{b}</b> baseline. A classification then tells{' '}
      <b>sustained growth</b> (up in at least 3 of the last 5 years with a significant log-linear trend) apart from a <b>recent surge</b> (the latest year at least 2× the
      prior 3-year median without a sustained trend) and from <b>lumpy</b> award patterns. <b>New to top tier</b> means the family was absent from every ranked list in the
      baseline: its earlier value is censored below the list threshold, not zero. Families are on the current-ownership basis. ⓜ flags growth that includes acquisitions.
    </div>
    <div className="row">
      <div className="tabs">
        <button className={side === 'gainers' ? 'on' : ''} onClick={() => setSide('gainers')}>Biggest gainers</button>
        <button className={side === 'losers' ? 'on' : ''} onClick={() => setSide('losers')}>Biggest decliners</button>
      </div>
      <select value={status} onChange={e => setStatus(e.target.value)}>
        <option value="">All patterns</option>{Object.entries(CATEGORY).map(([k, v]) => <option key={k} value={k}>{v[0]}</option>)}</select>
      <label className="muted">Min. size <select value={minRecent} onChange={e => setMin(+e.target.value)}>
        {[1e7, 5e7, 2.5e8, 1e9].map(v => <option key={v} value={v}>{usd(v, 0)}/yr</option>)}</select></label>
      <span className="spacer" />
      <span className="note" style={{ maxWidth: 560 }}>{d.counts.map((c: any) => `${CATEGORY[c.category]?.[0] ?? c.category}: ${c.n}`).join(' · ')}</span>
    </div>
    <div className="grid g-21">
      <Card title={side === 'gainers' ? 'Emerging beneficiaries' : 'Fading beneficiaries'} tier="der" sub={`Change in average annual obligations, ${b} → ${r}`}>
        <table className="t">
          <thead><tr><th>Contractor</th><th>Pattern</th><th className="r">{b} avg</th><th className="r">{r} avg</th><th className="r">Δ $</th><th className="r">Δ %</th>
            <th className="r" title="t-statistic of the log-linear trend slope">Trend t</th><th>FY trend</th><th>Why</th></tr></thead>
          <tbody>{rows.map((e: any) => <tr key={e.entity_id}>
            <td className="name"><a href={entityHref(e.entity_id)}>{e.name}</a>{e.pro_forma_adjusted && <span className="faint" title="Family includes acquired companies (current-ownership basis): growth partly reflects M&A"> ⓜ</span>}
              <div className="faint" style={{ fontSize: 11 }}>{e.top_agency ? short(e.top_agency) : '—'}{e.top_agency_share ? ` ${pct(e.top_agency_share, 0)}` : ''} · {e.sector_name ?? '—'}</div></td>
            <td><CatPill c={e.category} /></td>
            <td className="r num muted">{e.category === 'new_entrant' ? <span title="Censored: below the top-list threshold">&lt;{usd(e.base_upper_bound, 0)}</span> : usd(e.base_avg)}</td>
            <td className="r num">{usd(e.recent_avg)}</td>
            <td className={`r num ${e.delta > 0 ? 'pos' : 'neg'}`}>{signedUsd(e.delta)}</td>
            <td className="r num">{e.category === 'new_entrant' ? <span className="faint">n/a</span> : signedPct(e.growth, 0)}</td>
            <td className="r num" style={{ color: e.trend_t == null ? undefined : Math.abs(e.trend_t) >= 2 ? (e.trend_t > 0 ? 'var(--pos)' : 'var(--neg)') : 'var(--faint)' }}>
              {e.trend_t == null ? '—' : e.trend_t.toFixed(1)}</td>
            <td><Spark pts={d.sparks[e.entity_id]} /></td>
            <td className="story">{e.story}</td>
          </tr>)}</tbody>
        </table>
      </Card>
      <div className="grid" style={{ alignContent: 'start' }}>
        <Card title="Where procurement is shifting" tier="der" sub={`Average annual sector obligations, ${b} → ${r}`}>
          <table className="t"><tbody>
            {d.sector_shift.map((s: any) => {
              const dv = s.recent - s.base
              return <tr key={s.sector}>
                <td className="name" style={{ maxWidth: 170 }}><a href={sectorHref(s.sector)}>{s.sector_name}</a></td>
                <td style={{ width: 110 }}>
                  <div style={{ display: 'flex', height: 8 }}>
                    <div style={{ width: '50%', display: 'flex', justifyContent: 'flex-end' }}>{dv < 0 && <i style={{ width: `${(-dv / maxShift) * 100}%`, background: 'var(--neg)', borderRadius: 2 }} />}</div>
                    <div style={{ width: '50%' }}>{dv > 0 && <i style={{ display: 'block', height: '100%', width: `${(dv / maxShift) * 100}%`, background: 'var(--pos)', borderRadius: 2 }} />}</div>
                  </div></td>
                <td className={`r num ${dv > 0 ? 'pos' : 'neg'}`}>{signedUsd(dv)}</td>
                <td className="r num muted" title="Change in share of all contract obligations">{((s.recent_share - s.base_share) * 100).toFixed(1)}pp</td>
              </tr>
            })}
          </tbody></table>
        </Card>
        <div className="note"><Tier t="der" /> Growth compares documented contract obligations. Obligations are not revenue: they record when money is committed, and they can be
          lumpy (multi-year awards, de-obligations). Contractor totals marked as lower bounds come from agency and sector slices only.</div>
      </div>
    </div>
  </div>
}
