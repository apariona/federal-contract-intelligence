import { useState } from 'react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Bar, Card, Delta, Drilldown, Kpi, Loading, axis, change, chartTip, entityHref, go, pct, sectorHref, usd, useApi } from '../lib'

export default function AgencyPage({ agency, meta }: { agency: string; meta: any }) {
  const [fy, setFy] = useState<number>(meta.latest)
  const d = useApi(`/agency/${encodeURIComponent(agency)}?fy=${fy}`)
  if (!d) return <Loading />
  const cur = d.trend.find((t: any) => t.fy === fy), prev = d.trend.find((t: any) => t.fy === fy - 1)
  const vc = d.vendor_concentration, el = d.elasticity
  const secTot = d.sectors.reduce((s: number, x: any) => s + x.amount, 0)
  return <div className="grid">
    <div className="row">
      <div><div className="hero-title">{agency}</div><div className="muted">Awarding agency · prime contract obligations (awards + IDVs){cur?.idv ? ` · IDV share ${pct(cur.idv / cur.amount, 0)}` : ''}</div></div>
      <span className="spacer" />
      <button className="inp" style={{ cursor: 'pointer' }} onClick={() => { sessionStorage.setItem('sim-preset', JSON.stringify([{ agency, pct: -10 }])); go('/simulator') }}>⚡ Simulate a cut</button>
      <button className="inp" style={{ cursor: 'pointer' }} onClick={() => { sessionStorage.setItem('net-focus', 'A:' + agency); go('/network') }}>⬡ Network view</button>
      <select value={fy} onChange={e => setFy(+e.target.value)}>{[...meta.fiscal_years].reverse().map((y: number) => <option key={y} value={y}>FY{y}</option>)}</select>
    </div>
    <div className="grid g4">
      <Kpi label={`FY${fy} obligations`} tier="doc" value={usd(cur?.amount)} foot={<><Delta v={change(cur?.amount, prev?.amount)} /> YoY</>} />
      <Kpi label="Top-4 vendor share" tier="der" value={pct(vc?.cr4, 0)} foot={`Ranked families hold ${pct(vc?.captured_share, 0)} of obligations`} />
      <Kpi label="Vendor HHI (lower bound)" tier="der" value={vc ? Math.round(vc.hhi_lower_bound).toLocaleString() : '—'} foot="federal procurement concentration, not market concentration" />
      <Kpi label="Pass-through elasticity" tier="mod" value={el ? el.beta.toFixed(2) : '—'}
        foot={el ? <>shrunk · raw {el.beta_raw?.toFixed(2)} · n={el.n} · simulator default is β = 1</> : 'insufficient history; pooled estimate used'} />
    </div>
    <div className="grid g-21">
      <Card title="Contract obligations" tier="doc">
        <ResponsiveContainer width="100%" height={220}>
          <AreaChart data={d.trend} margin={{ left: 0, right: 8, top: 6 }}>
            <CartesianGrid stroke="#1c2536" vertical={false} />
            <XAxis dataKey="fy" {...axis} tickFormatter={v => 'FY' + String(v).slice(2)} />
            <YAxis {...axis} tickFormatter={v => usd(v, 0)} width={56} />
            <Tooltip {...chartTip} formatter={(v: any) => usd(v)} labelFormatter={l => 'FY' + l} />
            <Area dataKey="amount" stroke="#3ccf91" fill="#3ccf91" fillOpacity={0.15} strokeWidth={2} />
          </AreaChart>
        </ResponsiveContainer>
      </Card>
      <Card title="What it buys" tier="doc" sub={`FY${fy} by NAICS sector`}>
        <table className="t"><tbody>{d.sectors.slice(0, 8).map((s: any) => <tr key={s.sector}>
          <td className="name" style={{ maxWidth: 200 }}><a href={sectorHref(s.sector)}>{s.sector_name}</a></td>
          <td style={{ width: 60 }}><Bar v={s.amount} max={d.sectors[0].amount} color="#7c6cff" /></td>
          <td className="r num">{pct(s.amount / secTot, 0)}</td></tr>)}</tbody></table>
      </Card>
    </div>
    <div className="grid g2">
      <Card title="Who benefits" tier="der" sub={`Largest contractor families, FY${fy}. 'Reliance' = share of the family's total federal obligations from this agency.`}>
        <table className="t">
          <thead><tr><th>#</th><th>Contractor</th><th className="r">From agency</th><th className="r">Agency share</th><th className="r">Reliance</th></tr></thead>
          <tbody>{d.top.map((t: any, i: number) => <tr key={t.entity_id}>
            <td className="faint num">{i + 1}</td>
            <td className="name"><a href={entityHref(t.entity_id)}>{t.name}</a></td>
            <td className="r num">{usd(t.amount)}</td>
            <td className="r num muted">{pct(t.share)}</td>
            <td className="r num" style={{ color: t.share_of_entity > 0.9 ? 'var(--warn)' : undefined }}>{pct(Math.min(1, t.share_of_entity), 0)}</td>
          </tr>)}</tbody>
        </table>
      </Card>
      <Card title="Captive suppliers" tier="der" sub="Contractors (>$50M from this agency) whose federal contract obligations depend most on it: most exposed to changes in its contracting">
        <table className="t">
          <thead><tr><th>Contractor</th><th className="r">From agency</th><th>Reliance</th></tr></thead>
          <tbody>{d.captive.map((t: any) => <tr key={t.entity_id}>
            <td className="name"><a href={entityHref(t.entity_id)}>{t.name}</a></td>
            <td className="r num">{usd(t.amount)}</td>
            <td style={{ width: 140 }}><div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}><Bar v={t.share_of_entity} max={1} color="var(--warn)" /><span className="num">{pct(Math.min(1, t.share_of_entity), 0)}</span></div></td>
          </tr>)}</tbody>
        </table>
      </Card>
    </div>
    <Drilldown agency={agency} fy={fy} />
  </div>
}
