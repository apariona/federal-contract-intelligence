import { Bar as RBar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Bar, CatPill, Card, Delta, Drilldown, Kpi, Loading, PALETTE, Tier, agencyHref, axis, change, chartTip, entityHref, go, pct, sectorHref, short, usd, useApi } from '../lib'

const METHOD: Record<string, string> = {
  sam_parent: 'SAM.gov parent link', 'sam_parent + name merge': 'SAM.gov parent + name merge', rule: 'Override rule',
  standalone: 'Own record (no parent)', 'standalone (parent dissolved)': 'Parent dissolved by policy',
  'standalone (parent dissolved) + name merge': 'Parent dissolved + name merge',
}

export default function EntityPage({ id, meta }: { id: string; meta: any }) {
  const d = useApi(`/entity/${encodeURIComponent(id)}`)
  if (!d) return <Loading />
  const e = d.entity, trend = d.trend
  const last = trend[trend.length - 1], prev = trend[trend.length - 2]
  const latestFy = last?.fy
  const dep = d.dependence.find((x: any) => x.fy === latestFy) ?? d.dependence.at(-1)
  // stacked agency mix by year: top 6 agencies overall + other + unattributed
  const totals: Record<string, number> = {}
  d.agencies.forEach((a: any) => { totals[a.agency] = (totals[a.agency] ?? 0) + a.amount })
  const topAg = Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, 6).map(x => x[0])
  const mix = trend.map((t: any) => {
    const row: any = { fy: t.fy }
    let other = 0
    d.agencies.filter((a: any) => a.fy === t.fy).forEach((a: any) => { if (topAg.includes(a.agency)) row[a.agency] = a.amount; else other += a.amount })
    row['Other agencies'] = other
    row['Not attributed'] = Math.max(0, t.total - t.agency_attributed)
    return row
  })
  const secLatest = d.sectors.filter((s: any) => s.fy === latestFy)
  const secTot = secLatest.reduce((s: number, x: any) => s + x.amount, 0)
  const agLatest = d.agencies.filter((a: any) => a.fy === latestFy)
  const em = d.emerging
  const sens = agLatest[0] ? agLatest[0].amount * 0.1 : 0
  return <div className="grid">
    <div className="row" style={{ alignItems: 'flex-end' }}>
      <div>
        <div className="hero-title">{e.name}</div>
        <div className="muted">{e.is_parent ? `Parent family · ${e.n_children} reporting child entit${e.n_children === 1 ? 'y' : 'ies'} in dataset` : 'Stand-alone recipient (no parent linkage)'}
          {e.state ? ` · HQ state ${e.state}` : ''}{e.small_business ? ' · small business' : ''}</div>
      </div>
      <span className="spacer" />
      <button className="inp" style={{ cursor: 'pointer' }} onClick={() => { sessionStorage.setItem('net-focus', 'E:' + id); go('/network') }}>⬡ Network view</button>
      {em && <CatPill c={em.category} />}
    </div>
    {em?.story && <div className="callout info" style={{ fontSize: 13 }}><Tier t="der" />&nbsp; {em.story}{em.pro_forma_adjusted ? ' The history includes acquired companies on the current-ownership basis (see the as-owned comparison below).' : ''}</div>}
    <div className="grid g4">
      <Kpi label={`FY${latestFy} obligations`} tier={last?.lower_bound ? 'der' : 'doc'} value={usd(last?.total)}
        foot={<><Delta v={change(last?.total, prev?.total)} /> YoY{last?.lower_bound ? ' · lower bound' : ''}</>} />
      <Kpi label="Agency dependence" tier="der" value={pct(dep?.top_agency_share, 0)}
        foot={dep ? <>from {short(dep.top_agency)} · HHI {(dep.hhi * 10000).toFixed(0)}</> : '—'} />
      <Kpi label="Network influence" tier="der" value={d.network ? `#${d.network_rank.rank}` : '—'}
        foot={d.network ? <>PageRank of {d.network_rank.n} contractors · {d.network.degree} agencies (FY{meta.window[0]}–{String(meta.window[2]).slice(2)})</> : 'Not in network window'} />
      <Kpi label="Exposure to a 10% agency cut" tier="mod" value={usd(-sens)}
        foot={agLatest[0] ? <>if {short(agLatest[0].agency)} contract obligations fell 10% (proportional)</> : '—'} />
    </div>
    <div className="grid g-21">
      <Card title="Who obligates funds to this contractor" tier="doc" sub="Contract obligations by awarding agency and fiscal year. 'Not attributed': part of the government-wide total not captured in the major-agency slices.">
        <ResponsiveContainer width="100%" height={270}>
          <BarChart data={mix} margin={{ left: 0, right: 8, top: 6 }}>
            <CartesianGrid stroke="#1c2536" vertical={false} />
            <XAxis dataKey="fy" {...axis} tickFormatter={v => 'FY' + String(v).slice(2)} />
            <YAxis {...axis} tickFormatter={v => usd(v, 0)} width={56} />
            <Tooltip {...chartTip} formatter={(v: any) => usd(v)} labelFormatter={l => 'FY' + l} />
            <Legend formatter={(k: string) => <span style={{ fontSize: 11, color: '#8b97ab' }}>{short(k)}</span>} />
            {[...topAg, 'Other agencies', 'Not attributed'].map((k, i) => <RBar key={k} dataKey={k} stackId="a"
              fill={k === 'Not attributed' ? '#2c3850' : k === 'Other agencies' ? '#5c677b' : PALETTE[i % PALETTE.length]} />)}
          </BarChart>
        </ResponsiveContainer>
      </Card>
      <Card title="Dependence trajectory" tier="der" sub="Share from #1 agency, and agency-HHI (1.0 = single customer)">
        <ResponsiveContainer width="100%" height={270}>
          <LineChart data={d.dependence} margin={{ left: 0, right: 8, top: 6 }}>
            <CartesianGrid stroke="#1c2536" vertical={false} />
            <XAxis dataKey="fy" {...axis} tickFormatter={v => 'FY' + String(v).slice(2)} />
            <YAxis {...axis} domain={[0, 1]} tickFormatter={v => pct(v, 0)} width={44} />
            <Tooltip {...chartTip} formatter={(v: any) => pct(v)} labelFormatter={l => 'FY' + l} />
            <Line dataKey="top_agency_share" name="Top-agency share" stroke="#f5b74f" strokeWidth={2} />
            <Line dataKey="hhi" name="Agency HHI" stroke="#c77dff" strokeWidth={2} strokeDasharray="4 3" />
          </LineChart>
        </ResponsiveContainer>
      </Card>
    </div>
    <div className="grid g3">
      <Card title={`Customer agencies, FY${latestFy}`} tier="doc">
        <table className="t"><tbody>{agLatest.map((a: any) => <tr key={a.agency}>
          <td className="name" style={{ maxWidth: 190 }}><a href={agencyHref(a.agency)}>{a.agency}</a></td>
          <td style={{ width: 60 }}><Bar v={a.amount} max={agLatest[0].amount} color="#3ccf91" /></td>
          <td className="r num">{usd(a.amount)}</td><td className="r num muted">{pct(a.amount / last.total, 0)}</td></tr>)}</tbody></table>
      </Card>
      <Card title={`Industry footprint, FY${latestFy}`} tier="doc" sub="Obligations by NAICS sector of the award">
        <table className="t"><tbody>{secLatest.map((s: any) => <tr key={s.sector}>
          <td className="name" style={{ maxWidth: 190 }}><a href={sectorHref(s.sector)}>{s.sector_name}</a></td>
          <td style={{ width: 60 }}><Bar v={s.amount} max={secLatest[0].amount} color="#7c6cff" /></td>
          <td className="r num">{pct(s.amount / secTot, 0)}</td></tr>)}</tbody></table>
      </Card>
      <Card title="Closest competitors" tier="der" sub="Cosine similarity of agency-and-industry footprint (latest 3 FY)">
        <table className="t"><tbody>{d.peers.slice(0, 10).map((p: any) => <tr key={p.entity_id}>
          <td className="name" style={{ maxWidth: 190 }}><a href={entityHref(p.entity_id)}>{p.name}</a></td>
          <td className="r num">{p.similarity.toFixed(2)}</td><td className="r num muted">{usd(p.latest)}</td></tr>)}</tbody></table>
        {!d.peers.length && <div className="note">Too small to profile.</div>}
      </Card>
    </div>
    {d.network && <Card title="Position in the procurement network" tier="der">
      <div className="note">Member of the <b>{d.network.lead_agency ? short(d.network.lead_agency) : 'mixed'}</b> procurement ecosystem
        ({d.network.n_entities} contractors{d.network.lead_entity ? `, anchored by ${d.network.lead_entity}` : ''}).
        Betweenness {d.network.betweenness.toFixed(4)}: higher values mark contractors that bridge otherwise separate agency customer bases.</div>
    </Card>}
    {(d.ownership_history.length > 0 || d.trend_asowned.some((t: any) => Math.abs(t.total - (trend.find((x: any) => x.fy === t.fy)?.total ?? 0)) > 1e6)) &&
      <Card title="Current ownership vs. as-owned history" tier="der" sub="Current basis: today's corporate family applied to every year (pro forma). As-owned: only the companies this family owned in each fiscal year, per the dated override rules.">
        <div className="grid g-21">
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={trend.map((t: any) => ({ fy: t.fy, current: t.total, asowned: d.trend_asowned.find((x: any) => x.fy === t.fy)?.total ?? null }))} margin={{ left: 0, right: 8, top: 6 }}>
              <CartesianGrid stroke="#1c2536" vertical={false} />
              <XAxis dataKey="fy" {...axis} tickFormatter={v => 'FY' + String(v).slice(2)} />
              <YAxis {...axis} tickFormatter={v => usd(v, 0)} width={56} />
              <Tooltip {...chartTip} formatter={(v: any, k: any) => [usd(v), k === 'current' ? 'Current ownership' : 'As owned']} labelFormatter={l => 'FY' + l} />
              <Legend formatter={(k: string) => <span style={{ fontSize: 11, color: '#8b97ab' }}>{k === 'current' ? 'Current ownership (pro forma)' : 'As owned that year'}</span>} />
              <Line dataKey="current" stroke="#5aa9ff" strokeWidth={2} dot={false} />
              <Line dataKey="asowned" stroke="#f5b74f" strokeWidth={2} strokeDasharray="4 3" dot={false} />
            </LineChart>
          </ResponsiveContainer>
          <table className="t"><thead><tr><th>FY</th><th>Then owned by</th><th className="r">Obligations</th></tr></thead>
            <tbody>{d.ownership_history.map((h: any, i: number) => <tr key={i}><td className="num">{h.fy}</td><td className="name">{h.owner_name}</td><td className="r num">{usd(h.total)}</td></tr>)}</tbody></table>
        </div>
      </Card>}
    <Card title="How this family was assembled" tier="der" sub="Each reporting entity (UEI), the method that placed it in this family, and the override rule if one applied">
      <div className="row" style={{ marginBottom: 8 }}>{d.methods.map((m: any, i: number) => <span key={i} className="pill">{METHOD[m.method] ?? m.method}{m.rule_id ? ` ${m.rule_id}` : ''}: {m.n}</span>)}</div>
      <table className="t">
        <thead><tr><th>Recipient</th><th>UEI</th><th>SAM.gov parent</th><th>Method</th><th className="r">FY{meta.latest} gov-wide</th></tr></thead>
        <tbody>{d.children.map((c: any) => <tr key={c.recipient_id}><td className="name">{c.recipient_name}</td><td className="num muted">{c.uei ?? '—'}</td>
          <td className="name muted" style={{ maxWidth: 220 }}>{c.sam_parent_name ?? '—'}</td>
          <td style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{METHOD[c.method] ?? c.method}{c.rule_id ? <span className="num faint"> {c.rule_id}</span> : ''}</td>
          <td className="r num">{c.latest ? usd(c.latest) : <span className="faint">below top-1000</span>}</td></tr>)}</tbody>
      </table>
      {d.rules.length > 0 && <table className="t" style={{ marginTop: 10 }}>
        <thead><tr><th>Rule</th><th>Pattern</th><th>Years</th><th>Source</th></tr></thead>
        <tbody>{d.rules.map((r: any) => <tr key={r.rule_id}><td className="num">{r.rule_id} <span className="faint">{r.action}</span></td>
          <td className="num muted" style={{ fontSize: 11 }}>{r.match_field}: {r.pattern}</td>
          <td className="num muted">{r.from_fy ?? '…'}–{r.to_fy ?? '…'}</td><td className="story">{r.source}{r.note ? ` · ${r.note}` : ''}</td></tr>)}</tbody>
      </table>}
    </Card>
    <Drilldown entity={id} fy={meta.latest} />
    <div className="note"><Tier t="doc" /> Obligations are commitments of federal funds, not contractor revenue. Families follow today's SAM.gov hierarchy, corrected by the
      dated override rules in <span className="num">pipeline/reference/corporate_families.csv</span>.</div>
  </div>
}
