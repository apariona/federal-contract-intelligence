import { useState } from 'react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Bar, Card, Delta, Kpi, Loading, agencyHref, axis, change, chartTip, entityHref, pct, sectorHref, short, usd, useApi, CatPill } from '../lib'

export default function Overview({ meta }: { meta: any }) {
  const [fy, setFy] = useState<number>(meta.latest)
  const d = useApi(`/overview?fy=${fy}`)
  if (!d) return <Loading />
  const yoy = change(d.total, d.prev_total)
  const maxAg = d.agencies[0]?.amount, maxE = d.entities[0]?.amount, maxS = d.sectors[0]?.amount
  const cov = d.coverage
  return <div className="grid">
    <div className="row">
      <div>
        <div className="hero-title">Who benefits when Washington spends?</div>
        <div className="muted">Prime contract obligations (awards and IDVs) by agency, contractor family and industry, as reported to USAspending.gov. Obligations are commitments of funds, not budgets or contractor revenue.</div>
      </div>
      <span className="spacer" />
      <span className="muted">Fiscal year</span>
      <select value={fy} onChange={e => setFy(+e.target.value)}>
        {[...meta.fiscal_years].reverse().map((y: number) => <option key={y} value={y}>FY{y}</option>)}
      </select>
    </div>

    <div className="grid g4">
      <Kpi label={`FY${fy} contract obligations`} tier="doc" value={usd(d.total)}
        foot={<><Delta v={yoy} /> vs FY{fy - 1}</>} />
      <Kpi label="Top-10 contractor share" tier="der" value={pct(d.concentration.top10 / d.total)}
        foot={<>Top 100 families: {pct(d.concentration.top100 / d.total)}</>} />
      <Kpi label="Largest buyer" tier="doc" value={short(d.agencies[0].agency)}
        foot={<>{pct(d.agencies[0].amount / d.total)} of all contract obligations</>} />
      <Kpi label="Network coverage" tier="der" value={pct(cov.agency_edges_captured / cov.total_obligations, 0)}
        foot="of obligations mapped to an agency→contractor edge" />
    </div>

    <div className="grid g-21">
      <Card title="Contract obligations by fiscal year" tier="doc" sub={<>All toptier awarding agencies. Award types A–D plus obligations recorded on IDVs (stacked). FY{meta.latest} is provisional: USAspending revises recent years, and DoD reports with a 90-day delay. Snapshot {meta.provenance?.snapshot}.</>}>
        <ResponsiveContainer width="100%" height={240}>
          <AreaChart data={d.trend} margin={{ left: 8, right: 8, top: 8 }}>
            <defs><linearGradient id="g1" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#5aa9ff" stopOpacity={.45} /><stop offset="1" stopColor="#5aa9ff" stopOpacity={0} /></linearGradient></defs>
            <CartesianGrid stroke="#1c2536" vertical={false} />
            <XAxis dataKey="fy" {...axis} tickFormatter={v => 'FY' + String(v).slice(2)} />
            <YAxis {...axis} tickFormatter={v => usd(v, 0)} width={60} />
            <Tooltip {...chartTip} formatter={(v: any) => usd(v)} labelFormatter={l => 'FY' + l} />
            <Area dataKey="award_obligations" name="Awards (A–D)" stackId="s" stroke="#5aa9ff" strokeWidth={2} fill="url(#g1)" />
            <Area dataKey="idv_obligations" name="On IDVs" stackId="s" stroke="#c77dff" strokeWidth={1.5} fill="#c77dff" fillOpacity={0.35} />
          </AreaChart>
        </ResponsiveContainer>
      </Card>
      <Card title="Industry mix" tier="doc" sub={`FY${fy} obligations by NAICS sector`}>
        <div style={{ maxHeight: 250, overflowY: 'auto' }}>
          <table className="t"><tbody>
            {d.sectors.slice(0, 12).map((s: any) => <tr key={s.sector}>
              <td className="name" style={{ maxWidth: 190 }}><a href={sectorHref(s.sector)}>{s.sector_name}</a></td>
              <td style={{ width: 70 }}><Bar v={s.amount} max={maxS} color="#7c6cff" /></td>
              <td className="r num">{usd(s.amount)}</td>
              <td className="r"><Delta v={change(s.amount, s.prev)} /></td>
            </tr>)}
          </tbody></table>
        </div>
      </Card>
    </div>

    <div className="grid g2">
      <Card title="Largest contractor families" tier="der" sub="Child recipients rolled up by SAM.gov parent link, corrected by audited override rules (current ownership). Dependence: share of the family's obligations from its #1 agency.">
        <table className="t">
          <thead><tr><th>#</th><th>Contractor</th><th className="r">FY{fy}</th><th className="r">YoY</th><th>Top buyer</th><th className="r">Dependence</th></tr></thead>
          <tbody>{d.entities.map((e: any, i: number) => <tr key={e.entity_id}>
            <td className="faint num">{i + 1}</td>
            <td className="name"><a href={entityHref(e.entity_id)}>{e.name}</a> <CatPill c={e.category} /><div style={{ marginTop: 3 }}><Bar v={e.amount} max={maxE} /></div></td>
            <td className="r num">{usd(e.amount)}</td>
            <td className="r"><Delta v={change(e.amount, e.prev)} /></td>
            <td className="muted">{e.top_agency ? short(e.top_agency) : '—'}</td>
            <td className="r num" style={{ color: e.top_agency_share > .9 ? 'var(--warn)' : undefined }}>{pct(e.top_agency_share, 0)}</td>
          </tr>)}</tbody>
        </table>
      </Card>
      <Card title="Largest buying agencies" tier="doc" sub="Toptier awarding agency obligations.">
        <table className="t">
          <thead><tr><th>Agency</th><th></th><th className="r">FY{fy}</th><th className="r">Share</th><th className="r">YoY</th></tr></thead>
          <tbody>{d.agencies.map((a: any) => <tr key={a.agency}>
            <td className="name"><a href={agencyHref(a.agency)}>{a.agency}</a></td>
            <td style={{ width: 90 }}><Bar v={a.amount} max={maxAg} color="#3ccf91" /></td>
            <td className="r num">{usd(a.amount)}</td>
            <td className="r num muted">{pct(a.amount / d.total)}</td>
            <td className="r"><Delta v={change(a.amount, a.prev)} /></td>
          </tr>)}</tbody>
        </table>
      </Card>
    </div>
  </div>
}
