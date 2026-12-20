import { useEffect, useState, type ReactNode } from 'react'

/* ---------- data access ---------- */
const cache = new Map<string, Promise<any>>()
/** Public build (vite --mode pages): no server; data comes from the static export and the browser. */
export const STATIC = import.meta.env.MODE === 'pages'
export function api<T = any>(path: string, body?: unknown): Promise<T> {
  const key = path + (body ? JSON.stringify(body) : '')
  if (!body && cache.has(key)) return cache.get(key)!
  const p = STATIC ? import('./static/router').then(m => m.staticApi(path, body)) : fetch('/api' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined)
    .then(r => { if (!r.ok) throw new Error(`${r.status} ${path}`); return r.json() })
  if (!body) { cache.set(key, p); p.catch(() => cache.delete(key)) }
  return p
}
export function useApi<T = any>(path: string | null): T | null {
  const [d, setD] = useState<T | null>(null)
  useEffect(() => {
    let live = true
    setD(null)
    if (path) api<T>(path).then(x => live && setD(x)).catch(e => console.error(e))
    return () => { live = false }
  }, [path])
  return d
}

/* ---------- routing (hash) ---------- */
export function go(route: string) { window.location.hash = route }
export const entityHref = (id: string) => `#/entity/${encodeURIComponent(id)}`
export const agencyHref = (a: string) => `#/agency/${encodeURIComponent(a)}`
export const sectorHref = (s: string) => `#/sector/${encodeURIComponent(s)}`

/* ---------- formatting ---------- */
export function usd(v: number | null | undefined, digits = 1): string {
  if (v == null || !isFinite(v)) return '—'
  const a = Math.abs(v), s = v < 0 ? '−' : ''
  if (a >= 1e12) return `${s}$${(a / 1e12).toFixed(digits + 1)}T`
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(digits)}B`
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(a >= 1e8 ? 0 : digits)}M`
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(0)}K`
  return `${s}$${a.toFixed(0)}`
}
export const pct = (v: number | null | undefined, d = 1) => v == null || !isFinite(v) ? '—' : `${(v * 100).toFixed(d)}%`
export const signedPct = (v: number | null | undefined, d = 1) => v == null || !isFinite(v) ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v * 100).toFixed(d)}%`
export const signedUsd = (v: number | null | undefined) => v == null ? '—' : (v > 0 ? '+' : '') + usd(v)
export const cls = (v: number | null | undefined) => v == null ? '' : v > 0 ? 'pos' : v < 0 ? 'neg' : ''
export const change = (a?: number | null, b?: number | null) => a != null && b ? a / b - 1 : null
export const AGENCY_SHORT: Record<string, string> = {
  'Department of Defense': 'DoD', 'Department of Veterans Affairs': 'VA', 'Department of Energy': 'DOE',
  'Department of Health and Human Services': 'HHS', 'General Services Administration': 'GSA',
  'National Aeronautics and Space Administration': 'NASA', 'Department of Homeland Security': 'DHS',
  'Department of State': 'State', 'Department of Justice': 'DOJ', 'Department of the Treasury': 'Treasury',
  'Department of Agriculture': 'USDA', 'Department of Transportation': 'DOT', 'Department of Commerce': 'Commerce',
  'Department of the Interior': 'Interior', 'Department of Education': 'ED', 'Social Security Administration': 'SSA',
  'Department of Labor': 'DOL', 'Agency for International Development': 'USAID', 'Environmental Protection Agency': 'EPA',
  'Department of Housing and Urban Development': 'HUD', 'Office of Personnel Management': 'OPM',
  'Small Business Administration': 'SBA', 'Nuclear Regulatory Commission': 'NRC', 'National Science Foundation': 'NSF',
  'Securities and Exchange Commission': 'SEC', 'Smithsonian Institution': 'Smithsonian', 'Corps of Engineers - Civil Works': 'USACE Civil',
'Executive Office of the President': 'EOP', 'Railroad Retirement Board': 'RRB',
}
export const short = (a: string) => AGENCY_SHORT[a] ?? a.replace(/^Department of (the )?/, '')

export const PALETTE = ['#5aa9ff', '#3ccf91', '#f5b74f', '#c77dff', '#ff7a90', '#4fd1d9', '#ffa45c', '#9bb0ff',
  '#7ee081', '#e3d36a', '#ff9fd2', '#8fd3ff', '#b6a2ff', '#6ee7c8', '#f08a5d']

/* ---------- primitives ---------- */
const TIER: Record<string, [string, string]> = {
  doc: ['Documented', 'Obligations exactly as reported to USAspending.gov (FPDS). No estimation.'],
  der: ['Derived', 'Deterministic computation on documented data (rollups, shares, growth, network metrics). Inherits the coverage limits of the source slices.'],
  mod: ['Modeled', 'Statistical estimate or scenario output. Depends on stated assumptions; treat as indicative.'],
}
export function Tier({ t }: { t: 'doc' | 'der' | 'mod' }) {
  return <span className={`badge ${t}`} title={TIER[t][1]}>{TIER[t][0]}</span>
}
export function Card({ title, sub, tier, right, children, style }: {
  title?: ReactNode; sub?: ReactNode; tier?: 'doc' | 'der' | 'mod'; right?: ReactNode; children: ReactNode; style?: React.CSSProperties
}) {
  return <div className="card" style={style}>
    {title && <div className="row" style={{ marginBottom: sub ? 0 : 10 }}><h3>{title}{tier && <Tier t={tier} />}</h3><span className="spacer" />{right}</div>}
    {sub && <div className="sub">{sub}</div>}
    {children}
  </div>
}
export function Kpi({ label, value, foot, tier }: { label: string; value: ReactNode; foot?: ReactNode; tier?: 'doc' | 'der' | 'mod' }) {
  return <div className="card kpi"><div className="label">{label}{tier && <Tier t={tier} />}</div><div className="value">{value}</div>{foot && <div className="foot">{foot}</div>}</div>
}
export function Bar({ v, max, color }: { v: number; max: number; color?: string }) {
  return <div className="bar"><i style={{ width: `${Math.max(0, Math.min(100, (v / (max || 1)) * 100))}%`, background: color }} /></div>
}
export function Spark({ pts, w = 90, h = 24, color }: { pts: [number, number][]; w?: number; h?: number; color?: string }) {
  if (!pts?.length) return null
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1])
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y1 = Math.max(...ys) || 1
  const X = (x: number) => x1 === x0 ? w / 2 : ((x - x0) / (x1 - x0)) * (w - 4) + 2
  const Y = (y: number) => h - 2 - (y / y1) * (h - 4)
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('')
  const up = ys[ys.length - 1] >= ys[0]
  return <svg width={w} height={h}><path d={d} fill="none" stroke={color ?? (up ? 'var(--pos)' : 'var(--neg)')} strokeWidth={1.6} />
    <circle cx={X(xs[xs.length - 1])} cy={Y(ys[ys.length - 1])} r={2} fill={color ?? (up ? 'var(--pos)' : 'var(--neg)')} /></svg>
}
export function Delta({ v }: { v: number | null | undefined }) {
  return <span className={`num ${cls(v)}`}>{signedPct(v)}</span>
}
export const Loading = () => <div className="loading">Loading…</div>
export const chartTip = {
  contentStyle: { background: '#161e2d', border: '1px solid #2c3850', borderRadius: 7, fontSize: 12 },
  labelStyle: { color: '#8b97ab' }, itemStyle: { padding: 0 },
}
export const axis = { stroke: '#5c677b', fontSize: 11, tickLine: false, axisLine: false }

/* ---------- growth stories ---------- */
export const CATEGORY: Record<string, [string, string]> = {
  sustained_growth: ['Sustained growth', 'pos'], recent_surge: ['Recent surge', 'warn'], new_entrant: ['New to top tier', 'pos'],
  rising: ['Rising', 'pos'], rebound: ['Rebound', 'pos'], stable: ['Stable', ''], volatile: ['Lumpy / volatile', 'warn'],
  declining: ['Declining', 'neg'], recent_drop: ['Recent drop', 'neg'], sustained_decline: ['Sustained decline', 'neg'],
  exited: ['Left top tier', 'neg'],
}
export function CatPill({ c }: { c?: string | null }) {
  if (!c) return null
  const [label, tone] = CATEGORY[c] ?? [c, '']
  return <span className={`pill cat-${tone || 'none'}`}>{label}</span>
}

/* ---------- contract drill-down (documented source records) ---------- */
export function Drilldown({ entity, agency, fy }: { entity?: string; agency?: string; fy: number }) {
  const [level, setLevel] = useState<'transactions' | 'awards'>('transactions')
  const p = new URLSearchParams({ fy: String(fy), level })
  if (entity) p.set('entity', entity)
  if (agency) p.set('agency', agency)
  const d = useApi(`/awards?${p}`)
  return <Card title="Contract records" tier="doc"
    sub={d?.source === 'bulk_archive' ? <>Transactions from the USAspending bulk archive <span className="num">{d.file}</span> (sha256 {String(d.sha256).slice(0, 12)}…), loaded locally</>
      : <>Live from the USAspending search API{STATIC ? '' : ' (cached)'}. {d?.note}</>}
    right={d?.source !== 'bulk_archive' && <div className="tabs">
      <button className={level === 'transactions' ? 'on' : ''} onClick={() => setLevel('transactions')}>FY{fy} obligation actions</button>
      <button className={level === 'awards' ? 'on' : ''} onClick={() => setLevel('awards')}>Largest awards</button></div>}>
    {!d ? <Loading /> : d.error ? <div className="note">{d.error}</div> : !d.rows.length ? <div className="note">No records returned.</div> :
      <table className="t">
        <thead><tr><th>Award</th>{level === 'transactions' && <th>Mod</th>}<th>{level === 'awards' ? 'Period' : 'Action date'}</th>
          <th>Recipient</th><th>Description</th><th className="r">{level === 'awards' ? 'Lifetime obligations' : 'Obligation'}</th><th></th></tr></thead>
        <tbody>{d.rows.map((r: any, i: number) => <tr key={i}>
          <td className="num" style={{ fontSize: 12 }}>{r.award_id}</td>
          {level === 'transactions' && <td className="num faint">{r.modification ?? '—'}</td>}
          <td className="num muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{level === 'awards' ? `${r.start ?? ''} → ${r.end ?? ''}` : r.action_date}</td>
          <td className="name" style={{ maxWidth: 170 }}>{r.recipient_name}</td>
          <td className="name" style={{ maxWidth: 360 }} title={r.description}>{r.description}</td>
          <td className={`r num ${r.amount < 0 ? 'neg' : ''}`}>{usd(r.amount)}</td>
          <td><a href={r.url} target="_blank" rel="noreferrer">source ↗</a></td>
        </tr>)}</tbody>
      </table>}
  </Card>
}
