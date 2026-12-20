import { useState } from 'react'
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Bar, Card, Delta, Kpi, Loading, PALETTE, agencyHref, axis, change, chartTip, entityHref, pct, short, usd, useApi } from '../lib'
import { hhiClass } from './Industries'

export default function SectorPage({ sector, meta }: { sector: string; meta: any }) {
  const [fy, setFy] = useState<number>(meta.latest)
  const d = useApi(`/sector/${encodeURIComponent(sector)}?fy=${fy}`)
  if (!d) return <Loading />
  const comp = d.competition, cur = comp.find((c: any) => c.fy === fy), prev = comp.find((c: any) => c.fy === fy - 1)
  const names: Record<string, string> = {}
  const byFy: Record<number, any> = {}
  d.share_trend.forEach((r: any) => { names[r.entity_id] = r.name; (byFy[r.fy] ??= { fy: r.fy })[r.entity_id] = r.share })
  const shareData = Object.values(byFy)
  const ids = Object.keys(names)
  return <div className="grid">
    <div className="row">
      <div><div className="hero-title">{d.sector_name}</div><div className="muted">NAICS sector {sector}</div></div>
      <span className="spacer" />
      <select value={fy} onChange={e => setFy(+e.target.value)}>{[...meta.fiscal_years].reverse().map((y: number) => <option key={y} value={y}>FY{y}</option>)}</select>
    </div>
    {cur?.immaterial && <div className="callout">FY{fy} obligations in this sector total {usd(cur.total)}, below the $250M materiality floor. Concentration ratios at this size swing on single awards and are shown for completeness only.</div>}
    {cur?.denominator_adjusted && <div className="callout info">De-obligations pushed this sector's FY{fy} net total ({usd(cur.net_total)}) below the sum of positive obligations to ranked families. Shares use positive obligations ({usd(cur.denominator)}) as the denominator so they stay within 0–100%.</div>}
    <div className="grid g4">
      <Kpi label={`FY${fy} obligations`} tier="doc" value={usd(cur?.total)} foot={<><Delta v={change(cur?.total, prev?.total)} /> YoY</>} />
      <Kpi label="Federal top-4 share (CR4)" tier="der" value={pct(cur?.cr4, 0)} foot={prev ? <>{((cur.cr4 - prev.cr4) * 100).toFixed(1)}pp vs FY{fy - 1}</> : null} />
      <Kpi label="HHI (lower bound)" tier="der" value={Math.round(cur?.hhi_lower_bound ?? 0).toLocaleString()} foot={<span style={{ color: hhiClass(cur?.hhi_lower_bound ?? 0)[1] }}>{hhiClass(cur?.hhi_lower_bound ?? 0)[0]} (2023 guidelines: &gt;1,800 high)</span>} />
      <Kpi label="Largest buyer" tier="doc" value={short(d.agencies[0]?.agency ?? '—')} foot={`${pct(d.agencies[0]?.amount / cur?.total, 0)} of sector obligations`} />
    </div>
    <div className="grid g2">
      <Card title="Share of federal sector obligations, current leaders" tier="der" sub="Top 8 contractor families in the selected FY. Share of positive sector contract obligations, not commercial market share">
        <ResponsiveContainer width="100%" height={280}>
          <LineChart data={shareData} margin={{ left: 0, right: 10, top: 6 }}>
            <CartesianGrid stroke="#1c2536" vertical={false} />
            <XAxis dataKey="fy" {...axis} tickFormatter={v => 'FY' + String(v).slice(2)} />
            <YAxis {...axis} tickFormatter={v => pct(v, 0)} width={44} />
            <Tooltip {...chartTip} formatter={(v: any, k: any) => [pct(v), names[k]]} labelFormatter={l => 'FY' + l} />
            <Legend formatter={(k: string) => <span style={{ fontSize: 11, color: '#8b97ab' }}>{names[k]?.slice(0, 22)}</span>} />
            {ids.map((id, i) => <Line key={id} dataKey={id} stroke={PALETTE[i % PALETTE.length]} strokeWidth={2} dot={false} connectNulls={false} />)}
          </LineChart>
        </ResponsiveContainer>
      </Card>
      <Card title="Concentration over time" tier="der" sub="CR4 and HHI lower bound by fiscal year">
        <ResponsiveContainer width="100%" height={280}>
          <LineChart data={comp} margin={{ left: 0, right: 10, top: 6 }}>
            <CartesianGrid stroke="#1c2536" vertical={false} />
            <XAxis dataKey="fy" {...axis} tickFormatter={v => 'FY' + String(v).slice(2)} />
            <YAxis yAxisId="a" {...axis} tickFormatter={v => pct(v, 0)} width={44} />
            <YAxis yAxisId="b" orientation="right" {...axis} width={44} />
            <Tooltip {...chartTip} formatter={(v: any, k: any) => k === 'cr4' ? pct(v) : Math.round(v)} />
            <Line yAxisId="a" dataKey="cr4" name="cr4" stroke="#c77dff" strokeWidth={2} />
            <Line yAxisId="b" dataKey="hhi_lower_bound" name="HHI" stroke="#f5b74f" strokeWidth={2} strokeDasharray="4 3" />
          </LineChart>
        </ResponsiveContainer>
      </Card>
    </div>
    <div className="grid g-21">
      <Card title="Federal competitor landscape" tier="der" sub={`FY${fy} sector contract obligations by contractor family; share-point change vs FY${fy - 1}`}>
        <table className="t">
          <thead><tr><th>#</th><th>Contractor</th><th className="r">FY{fy}</th><th className="r">Share</th><th className="r">Δ share</th><th className="r">YoY</th></tr></thead>
          <tbody>{d.leaders.map((l: any, i: number) => <tr key={l.entity_id}>
            <td className="faint num">{i + 1}</td>
            <td className="name"><a href={entityHref(l.entity_id)}>{l.name}</a></td>
            <td className="r num">{usd(l.amount)}</td>
            <td className="r num">{pct(l.share)}</td>
            <td className={`r num ${l.prev_share == null ? '' : l.share > l.prev_share ? 'pos' : 'neg'}`}>{l.prev_share == null ? 'new' : `${((l.share - l.prev_share) * 100).toFixed(2)}pp`}</td>
            <td className="r"><Delta v={change(l.amount, l.prev)} /></td>
          </tr>)}</tbody>
        </table>
      </Card>
      <div className="grid" style={{ alignContent: 'start' }}>
        <Card title="Who buys" tier="doc" sub={`FY${fy} sector obligations by agency`}>
          <table className="t"><tbody>{d.agencies.map((a: any) => <tr key={a.agency}>
            <td className="name" style={{ maxWidth: 180 }}><a href={agencyHref(a.agency)}>{a.agency}</a></td>
            <td style={{ width: 70 }}><Bar v={a.amount} max={d.agencies[0].amount} color="#3ccf91" /></td>
            <td className="r num">{usd(a.amount)}</td></tr>)}</tbody></table>
        </Card>
        <Card title="Largest 6-digit industries" tier="doc">
          <table className="t"><tbody>{d.naics.map((n: any) => <tr key={n.code}>
            <td className="num faint">{n.code}</td><td className="name" style={{ maxWidth: 200 }}>{n.name}</td><td className="r num">{usd(n.amount)}</td></tr>)}</tbody></table>
        </Card>
      </div>
    </div>
  </div>
}
