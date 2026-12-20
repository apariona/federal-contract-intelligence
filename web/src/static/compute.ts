/* Browser-side versions of the API's parameterized views (api/main.py), computed from the static export.
 * Pure functions, no imports: web/tests/parity.ts runs them in Node (tests/test_static_parity.py) and compares them with the Python API.
 * Keep each function in step with its Python counterpart named in the comment above it. */

type Row = Record<string, any>

const desc = (k: (r: any) => number) => (a: any, b: any) => k(b) - k(a)

/* ---------- /api/network (network + _nodes) ---------- */
export function network(nodesFile: Row, fyFile: Row, meta: Row, p: { top: number; min_edge: number; agency?: string; sector?: string; focus?: string }) {
  const fy: number = fyFile.fy
  const names: Record<string, string> = nodesFile.names
  const et: Record<string, number> = fyFile.entity_total
  const at: Record<string, number> = fyFile.agency_total
  const edgesAll: [string, string, number][] = fyFile.edges
  const ctx = { fy, communities: nodesFile.communities, community_window: meta.window, community_min_edge: 5e6 }

  const buildNodes = (ids: string[], edges: [string, string, number][]) => {
    const ags = [...new Set(edges.map(e => e[1]))].filter(a => a in at)
    const linked = new Set(edges.map(e => e[0]))
    const nodes: Row[] = ags.map(a => {
      const m = nodesFile.agency_metrics[a] ?? [null, null]
      return { id: 'A:' + a, kind: 'agency', label: a, value: at[a], community: m[0], pagerank: m[1] }
    })
    for (const id of ids) {
      if (!(id in et) || !linked.has(id)) continue
      const m = nodesFile.entity_metrics[id] ?? [null, null, null, null]
      nodes.push({ id: 'E:' + id, kind: 'entity', label: names[id], value: et[id], community: m[0], pagerank: m[1], betweenness: m[2], degree: m[3] })
    }
    return nodes
  }
  const links = (edges: [string, string, number][]) => edges.map(e => ({ source: 'E:' + e[0], target: 'A:' + e[1], value: e[2] }))

  if (p.focus?.startsWith('E:')) {
    const e = p.focus.slice(2)
    const own = edgesAll.filter(r => r[0] === e && r[2] > 0)
    const ags = new Set(own.map(r => r[1]))
    const co: [string, string, number][] = []
    for (const a of ags) co.push(...edgesAll.filter(r => r[1] === a && r[0] !== e).sort(desc(r => r[2])).slice(0, 8))
    const edges = [...own, ...co]
    const ids = [...new Set(edges.map(r => r[0]))].sort()
    return { ...ctx, focus: p.focus, nodes: buildNodes(ids, edges), links: links(edges) }
  }
  if (p.focus?.startsWith('A:')) {
    const a = p.focus.slice(2)
    const ids = edgesAll.filter(r => r[1] === a).sort(desc(r => r[2])).slice(0, 40).map(r => r[0])
    const idset = new Set(ids)
    const edges = edgesAll.filter(r => idset.has(r[0]) && (r[1] === a || r[2] >= p.min_edge))
    return { ...ctx, focus: p.focus, nodes: buildNodes(ids, edges), links: links(edges) }
  }
  let pool = Object.keys(et)
  if (p.agency) { const s = new Set(edgesAll.filter(r => r[1] === p.agency).map(r => r[0])); pool = pool.filter(id => s.has(id)) }
  if (p.sector) { const s = new Set((fyFile.sector_members as [string, string][]).filter(r => r[1] === p.sector).map(r => r[0])); pool = pool.filter(id => s.has(id)) }
  const ids = pool.sort(desc(id => et[id])).slice(0, p.top)
  const idset = new Set(ids)
  const edges = edgesAll.filter(r => idset.has(r[0]) && r[2] >= p.min_edge)
  return { ...ctx, focus: null, nodes: buildNodes(ids, edges), links: links(edges) }
}

/* ---------- /api/search ---------- */
export function search(idx: Row, q: string) {
  const Q = q.toUpperCase()
  const viaRecipient = new Set((idx.recipients as [string, string, string | null][])
    .filter(r => (r[1] ?? '').includes(Q) || r[2] === Q).map(r => r[0]))
  const ents = (idx.entities as [string, string, number][])
    .filter(e => (e[1] ?? '').toUpperCase().includes(Q) || viaRecipient.has(e[0]))
    .sort(desc(e => e[2])).slice(0, 12).map(e => ({ id: e[0], name: e[1], kind: 'entity', amount: e[2] }))
  const ags = (idx.agencies as [string, number][]).filter(a => a[0].toUpperCase().includes(Q))
    .sort(desc(a => a[1])).slice(0, 5).map(a => ({ id: a[0], name: a[0], kind: 'agency', amount: a[1] }))
  const secs = (idx.sectors as [string, string][]).filter(s => s[1].toUpperCase().includes(Q))
    .slice(0, 5).map(s => ({ id: s[0], name: s[1], kind: 'sector', amount: 0 }))
  return [...ags, ...secs, ...ents]
}

/* ---------- /api/emerging ---------- */
export function emerging(d: Row, p: { category?: string; min_recent: number; limit?: number }) {
  const limit = p.limit ?? 60
  const size = (r: Row) => Math.max(r.recent_avg ?? -Infinity, r.base_avg ?? -Infinity)
  const sized = (d.rows as Row[]).filter(r => size(r) >= p.min_recent)
  const rows = p.category ? sized.filter(r => r.category === p.category) : sized
  const byDelta = rows.filter(r => r.delta != null).sort(desc(r => r.delta))
  const gainers = byDelta.filter(r => r.delta > 0).slice(0, limit)
  const losers = byDelta.filter(r => r.delta < 0).sort((a, b) => a.delta - b.delta).slice(0, limit)
  const sparks: Record<string, any> = {}
  for (const r of [...gainers, ...losers]) if (d.sparks[r.entity_id]) sparks[r.entity_id] = d.sparks[r.entity_id]
  const cnt: Record<string, number> = {}
  for (const r of sized) cnt[r.category] = (cnt[r.category] ?? 0) + 1
  const counts = Object.entries(cnt).map(([category, n]) => ({ category, n }))
    .sort((a, b) => b.n - a.n || (a.category < b.category ? -1 : 1))  // ties by name, as the API orders them
  return { base_years: d.base_years, recent_years: d.recent_years, gainers, losers, sparks, sector_shift: d.sector_shift, counts }
}

/* ---------- /api/simulate ---------- */
export function simulate(d: Row, req: { shocks: { agency: string; pct: number }[]; mode?: string }) {
  const mode = req.mode ?? 'proportional'
  const fy: number = d.fy
  const el: Record<string, Row> = Object.fromEntries((d.elasticity as Row[]).map(r => [r.agency, r]))
  const g = el['__global__']
  const shocks = new Map<string, number>()
  for (const s of req.shocks) if (s.pct) shocks.set(s.agency, Math.max(-100, s.pct) / 100)
  if (!shocks.size) return { entities: [], sectors: [], agencies: [], total_delta: 0, attributed_delta: 0, decomposition: null }
  const beta = (a: string): [number, number, number] => {
    const r = el[a] ?? g
    return mode === 'proportional' ? [1, r.lo, r.hi] : [r.beta, r.lo, r.hi]
  }
  const factor = (s: number, b: number) => (1 + s > 0 ? Math.pow(1 + s, b) : 0)
  const bucketOf = (v: number) => (v < 1e8 ? '<$100M' : v < 1e9 ? '$100M-$1B' : '>$1B')
  const iv: Record<string, Row> = Object.fromEntries((d.intervals as Row[]).map(r => [r.bucket, r]))

  const agRows = [...shocks].map(([a, s]) => {
    const base = d.agency_total[a] ?? 0
    const [b, lo, hi] = beta(a)
    return { agency: a, shock: s, baseline: base, beta: b, beta_lo: lo, beta_hi: hi,
      beta_source: mode === 'proportional' ? 'assumption (beta = 1)' : a in el ? 'agency estimate, shrunk to pooled' : 'pooled estimate',
      delta: base * s }
  })
  const ents = new Map<string, Row>()
  let namedProp = 0
  for (const [eid, a, v, total, lower, name] of d.edges as [string, string, number, number, boolean, string][]) {
    if (!shocks.has(a)) continue
    const s = shocks.get(a)!
    const [b, lo, hi] = beta(a)
    const f = factor(s, b), flo = factor(s, lo), fhi = factor(s, hi)
    const it = iv[bucketOf(v)]
    let e = ents.get(eid)
    if (!e) {
      e = { entity_id: eid, name, baseline: total, lower_bound: lower, delta: 0, coef_lo: 0, coef_hi: 0, exposed: 0,
        pred_lo: 0, pred_mid: 0, pred_hi: 0, cf_lo: 0, cf_hi: 0, by_agency: {} as Record<string, number> }
      ents.set(eid, e)
    }
    e.delta += v * (f - 1)
    const [c1, c2] = [v * (flo - 1), v * (fhi - 1)].sort((x, y) => x - y)
    e.coef_lo += c1; e.coef_hi += c2
    e.exposed += v
    namedProp += v * s
    if (it && it.q10 != null) {
      e.pred_lo += v * f * it.q10; e.pred_mid += v * f * it.q50; e.pred_hi += v * f * it.q90
      e.cf_lo += v * it.q10; e.cf_hi += v * it.q90
    }
    e.by_agency[a] = v
  }
  const out = [...ents.values()].sort(desc(e => Math.abs(e.delta)))
  for (const e of out) {
    e.pct_of_obligations = e.baseline ? e.delta / e.baseline : null
    e.effect_within_churn = e.cf_hi ? e.cf_lo <= e.exposed + e.delta && e.exposed + e.delta <= e.cf_hi : null
    const half = (e.cf_hi - e.cf_lo) / 2
    e.churn_ratio = half > 0 ? Math.abs(e.delta) / half : null
  }
  const sec = new Map<string, Row>()
  for (const [s, a, amt] of d.sector_agency as [string, string, number][]) {
    if (!shocks.has(a) || !(s in d.sector_total)) continue
    const [b] = beta(a)
    let x = sec.get(s)
    if (!x) { x = { sector: s, sector_name: d.sector_names[s], baseline: d.sector_total[s], delta: 0 }; sec.set(s, x) }
    x.delta += Math.max(amt, 0) * (factor(shocks.get(a)!, b) - 1)
  }
  const sectorsOut = [...sec.values()].sort(desc(x => Math.abs(x.delta)))
  for (const x of sectorsOut) x.pct = x.baseline ? x.delta / x.baseline : null
  const total = agRows.reduce((t, r) => t + r.delta, 0)
  const attributed = out.reduce((t, e) => t + e.delta, 0)
  const within = out.filter(e => e.effect_within_churn != null)
  const ratios = out.filter(e => e.churn_ratio != null && e.exposed >= 1e7).map(e => e.churn_ratio).sort((x, y) => x - y)
  return {
    fy, mode, agencies: agRows, entities: out.slice(0, 150), n_entities: out.length, sectors: sectorsOut, global_beta: g, alpha: g.alpha ?? 0,
    total_delta: total, attributed_delta: attributed,
    decomposition: { total, named_proportional: namedProp, named_modeled: attributed, elasticity_gap: attributed - namedProp, outside_named: total - namedProp },
    share_within_churn: within.length ? within.filter(e => e.effect_within_churn).length / within.length : null,
    median_churn_ratio: ratios.length ? ratios[Math.floor(ratios.length / 2)] : null,
    intervals: d.intervals,
  }
}
