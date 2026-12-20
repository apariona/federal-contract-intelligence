import * as d3 from 'd3'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Card, Loading, PALETTE, Tier, agencyHref, api, entityHref, pct, short, usd, useApi } from '../lib'

type N = d3.SimulationNodeDatum & { id: string; kind: string; label: string; value: number; community: number | null; pagerank: number; betweenness?: number }
type L = d3.SimulationLinkDatum<N> & { value: number }
type Box = { x0: number; y0: number; x1: number; y1: number }
const overlap = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

export default function Network({ meta }: { meta: any }) {
  const [fy, setFy] = useState<number>(meta.latest)
  const [agency, setAgency] = useState('')
  const [sector, setSector] = useState('')
  const [top, setTop] = useState(120)
  const [minEdge, setMinEdge] = useState(25)
  const [color, setColor] = useState<'community' | 'kind'>('community')
  const [focus, setFocus] = useState<string>(() => {
    const f = sessionStorage.getItem('net-focus'); sessionStorage.removeItem('net-focus'); return f ?? ''
  })
  const [sel, setSel] = useState<N | null>(null)
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<any[]>([])
  const params = new URLSearchParams({ fy: String(fy), top: String(top), min_edge: String(minEdge * 1e6) })
  if (focus) params.set('focus', focus)
  else {
    if (agency) params.set('agency', agency)
    if (sector) params.set('sector', sector)
  }
  const data = useApi(`/network?${params}`)
  const svgRef = useRef<SVGSVGElement>(null)
  // Re-run the layout when the graph's box changes size (phone rotation, window resize), in 40px steps.
  const [boxW, setBoxW] = useState(0)
  useEffect(() => {
    const el = svgRef.current?.parentElement
    if (!el) return
    const ro = new ResizeObserver(([e]) => setBoxW(Math.round(e.contentRect.width / 40) * 40))
    ro.observe(el)
    return () => ro.disconnect()
  }, [!!data])  // the graph box only exists once data has loaded
  const tipRef = useRef<HTMLDivElement>(null)
  const selRef = useRef<string | null>(null)
  const commIndex = useMemo(() => {
    const m = new Map<number, number>()
    ;(data?.communities ?? []).forEach((c: any, i: number) => m.set(c.community, i))
    return m
  }, [data])
  const colorOf = (n: N) => color === 'kind' ? (n.kind === 'agency' ? '#3ccf91' : '#5aa9ff')
    : n.community == null ? '#4a5568' : PALETTE[(commIndex.get(n.community) ?? 0) % PALETTE.length]

  useEffect(() => {
    if (q.length < 2) { setHits([]); return }
    const t = setTimeout(() => api('/search?q=' + encodeURIComponent(q)).then((r: any[]) => setHits(r.filter(x => x.kind !== 'sector').slice(0, 8))), 160)
    return () => clearTimeout(t)
  }, [q])

  useEffect(() => {
    if (!data || !svgRef.current || !boxW) return
    const svg = d3.select(svgRef.current)
    svg.selectAll('*').remove()
    const W = svgRef.current.parentElement!.clientWidth, H = svgRef.current.parentElement!.clientHeight
    const cx = W / 2, cy = H / 2
    const nodes: N[] = data.nodes.map((n: any) => ({ ...n }))
    const links: L[] = data.links.map((l: any) => ({ ...l }))
    // Layout: agencies are fixed anchors. A dominant agency (or the focused one) is the hub at the centre; the others sit on a
    // ring ordered by ecosystem. Each contractor is pulled to a target: single-customer contractors cluster just outside their
    // agency (or around the hub), multi-agency contractors sit at the obligation-weighted centroid of their agencies.
    const ags = nodes.filter(n => n.kind === 'agency')
      .sort((a, b) => (commIndex.get(a.community ?? -1) ?? 99) - (commIndex.get(b.community ?? -1) ?? 99) || b.value - a.value)
    const egoEntity = focus.startsWith('E:') ? nodes.find(n => n.id === focus) : null
    const deg = new Map<string, number>()
    links.forEach(l => deg.set(l.target as any, (deg.get(l.target as any) ?? 0) + 1))
    const big = [...ags].sort((a, b) => (deg.get(b.id) ?? 0) - (deg.get(a.id) ?? 0))[0]
    const hub = focus.startsWith('A:') ? ags.find(a => a.id === focus)
      : !egoEntity && big && (deg.get(big.id) ?? 0) > 0.4 * nodes.filter(n => n.kind === 'entity').length ? big : undefined
    const ring = ags.filter(a => a !== hub)
    const k = ring.length <= 2 ? 0.24 : 0.34
    const rx = W * k, ry = H * k
    ring.forEach((a, i) => {
      const t = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(ring.length, 1)
      a.fx = cx + rx * Math.cos(t); a.fy = cy + ry * Math.sin(t)
    })
    if (hub) { hub.fx = cx; hub.fy = cy }
    if (egoEntity) { egoEntity.fx = cx; egoEntity.fy = cy }
    const pos = new Map(ags.map(a => [a.id, [a.fx!, a.fy!]]))
    const tgt = new Map<string, [number, number]>()
    nodes.filter(n => n.kind === 'entity' && n !== egoEntity).forEach(n => {
      const ls = links.filter(l => (l.source as any) === n.id)
      let x = cx, y = cy
      if (ls.length === 1) {
        const [ax, ay] = pos.get(ls[0].target as any) ?? [cx, cy]
        x = cx + (ax - cx) * 1.3; y = cy + (ay - cy) * 1.3
      } else if (ls.length > 1) {
        const tot = ls.reduce((s, l) => s + l.value, 0) || 1
        x = ls.reduce((s, l) => s + (pos.get(l.target as any)?.[0] ?? cx) * l.value, 0) / tot
        y = ls.reduce((s, l) => s + (pos.get(l.target as any)?.[1] ?? cy) * l.value, 0) / tot
      }
      tgt.set(n.id, [x, y])
      n.x = x + (Math.random() - 0.5) * 20; n.y = y + (Math.random() - 0.5) * 20
    })
    const maxV = d3.max(nodes, n => n.value) ?? 1
    const r = d3.scaleSqrt().domain([0, maxV]).range([W < 600 ? 1.8 : 2.5, Math.min(focus ? 34 : 38, W / 13)])
    const maxL = d3.max(links, l => l.value) ?? 1
    const lw = d3.scaleSqrt().domain([0, maxL]).range([0.3, 9])

    const sim = d3.forceSimulation<N>(nodes)
      .force('link', d3.forceLink<N, L>(links).id(d => d.id).strength(0))
      .force('charge', d3.forceManyBody<N>().strength(-6))
      .force('collide', d3.forceCollide<N>(d => r(d.value) + 2).iterations(2))
      .force('x', d3.forceX<N>(d => tgt.get(d.id)?.[0] ?? cx).strength(0.12))
      .force('y', d3.forceY<N>(d => tgt.get(d.id)?.[1] ?? cy).strength(0.12))
      .stop()
    for (let i = 0; i < 300; i++) sim.tick()
    nodes.forEach(n => { n.x = Math.max(8, Math.min(W - 8, n.x!)); n.y = Math.max(8, Math.min(H - 8, n.y!)) })

    const g = svg.append('g')
    svg.call(d3.zoom<SVGSVGElement, unknown>().scaleExtent([0.3, 6]).on('zoom', e => g.attr('transform', e.transform)) as any)
    const link = g.append('g').attr('stroke', '#5a6b88').selectAll('line').data(links).join('line')
      .attr('stroke-width', d => lw(d.value)).attr('stroke-opacity', 0.26)
    const node = g.append('g').selectAll<SVGGElement, N>('g').data(nodes).join('g').style('cursor', 'pointer')
    node.append('circle').attr('r', d => r(d.value))
      .attr('fill', d => colorOf(d)).attr('fill-opacity', d => d.kind === 'agency' ? 0.95 : 0.8)
      .attr('stroke', d => d.id === focus ? '#ffffff' : d.kind === 'agency' ? '#e6ebf2' : '#0b0f17')
      .attr('stroke-width', d => d.id === focus ? 3 : d.kind === 'agency' ? 2 : 0.8)

    // Label placement: agencies always (inside their disc); contractors greedily by size, trying above / below / right / left
    // and skipping any label that would collide with another label or a node.
    const boxes: Box[] = nodes.map(n => ({ x0: n.x! - r(n.value), y0: n.y! - r(n.value), x1: n.x! + r(n.value), y1: n.y! + r(n.value) }))
    const placed: Box[] = []
    const lab = new Map<string, { dx: number; dy: number; anchor: string }>()
    ags.forEach(a => {
      const w = short(a.label).length * 6.6, rr = r(a.value)
      const inside = w < rr * 2.1
      const p = inside ? { dx: 0, dy: 4, anchor: 'middle' } : { dx: 0, dy: -rr - 5, anchor: 'middle' }
      lab.set(a.id, p)
      placed.push({ x0: a.x! - w / 2, y0: a.y! + p.dy - 11, x1: a.x! + w / 2, y1: a.y! + p.dy + 2 })
    })
    const cands = nodes.filter(n => n.kind === 'entity').sort((a, b) => b.value - a.value).slice(0, focus ? 60 : 45)
    cands.forEach(n => {
      const text = n.label.length > 26 ? n.label.slice(0, 24) + '…' : n.label
      const w = text.length * 5.9, h = 12, rr = r(n.value)
      const opts = [
        { dx: 0, dy: -rr - 4, anchor: 'middle', b: { x0: -w / 2, y0: -rr - 4 - h + 2, x1: w / 2, y1: -rr - 2 } },
        { dx: 0, dy: rr + 11, anchor: 'middle', b: { x0: -w / 2, y0: rr + 1, x1: w / 2, y1: rr + 13 } },
        { dx: rr + 4, dy: 4, anchor: 'start', b: { x0: rr + 3, y0: -7, x1: rr + 4 + w, y1: 6 } },
        { dx: -rr - 4, dy: 4, anchor: 'end', b: { x0: -rr - 4 - w, y0: -7, x1: -rr - 3, y1: 6 } },
      ]
      for (const o of opts) {
        const b = { x0: n.x! + o.b.x0, y0: n.y! + o.b.y0, x1: n.x! + o.b.x1, y1: n.y! + o.b.y1 }
        if (b.x0 < 0 || b.x1 > W || b.y0 < 0 || b.y1 > H) continue
        if (placed.some(p => overlap(p, b)) || boxes.some((nb, i) => nodes[i] !== n && (nodes[i].kind === 'agency' || r(nodes[i].value) > 7) && overlap(nb, b))) continue
        placed.push(b); lab.set(n.id, o); break
      }
    })
    node.filter(d => lab.has(d.id)).append('text')
      .text(d => d.kind === 'agency' ? short(d.label) : d.label.length > 26 ? d.label.slice(0, 24) + '…' : d.label)
      .attr('text-anchor', d => lab.get(d.id)!.anchor).attr('dx', d => lab.get(d.id)!.dx).attr('dy', d => lab.get(d.id)!.dy)
      .attr('font-size', d => d.kind === 'agency' ? 11 : 10)
      .attr('font-weight', d => d.kind === 'agency' ? 700 : 500)
      .attr('fill', d => d.kind === 'agency' && lab.get(d.id)!.dy === 4 ? '#08101e' : d.kind === 'agency' ? '#e6ebf2' : '#c9d3e3')
      .attr('pointer-events', 'none')
      .attr('paint-order', 'stroke').attr('stroke', d => d.kind === 'agency' && lab.get(d.id)!.dy === 4 ? 'none' : '#0b0f17').attr('stroke-width', 3)

    const nbr = new Map<string, Set<string>>()
    links.forEach(l => {
      const s = (l.source as N).id, t = (l.target as N).id
      ;[[s, t], [t, s]].forEach(([a, b]) => { if (!nbr.has(a)) nbr.set(a, new Set()); nbr.get(a)!.add(b) })
    })
    const hl = (id: string | null) => {
      const ns = id ? nbr.get(id) ?? new Set() : null
      node.attr('opacity', d => !ns || d.id === id || ns.has(d.id) ? 1 : 0.12)
      link.attr('stroke-opacity', l => !id ? 0.26 : ((l.source as N).id === id || (l.target as N).id === id) ? 0.75 : 0.03)
        .attr('stroke', l => id && ((l.source as N).id === id || (l.target as N).id === id) ? '#9fc5ff' : '#5a6b88')
    }
    const draw = () => {
      link.attr('x1', d => (d.source as N).x!).attr('y1', d => (d.source as N).y!).attr('x2', d => (d.target as N).x!).attr('y2', d => (d.target as N).y!)
      node.attr('transform', d => `translate(${d.x},${d.y})`)
    }
    draw()
    node.on('mouseenter', (ev, d) => {
      hl(d.id)
      const tip = tipRef.current!
      const deg = nbr.get(d.id)?.size ?? 0
      tip.style.display = 'block'
      tip.innerHTML = `<b>${d.label}</b><br/><span style="color:#8b97ab">${d.kind === 'agency' ? 'Awarding agency' : 'Contractor family'}</span><br/>
        FY${data.fy} contract obligations (all agencies): <b>${usd(d.value)}</b><br/>${d.kind === 'agency' ? 'Contractors shown' : 'Agencies shown'}: ${deg}`
      const [x, y] = d3.pointer(ev, svgRef.current)
      tip.style.left = Math.min(x + 14, W - 300) + 'px'; tip.style.top = (y + 14) + 'px'
    }).on('mouseleave', () => { hl(selRef.current); tipRef.current!.style.display = 'none' })
      .on('click', (_, d) => { selRef.current = d.id; setSel(d); hl(d.id) })
      .on('dblclick', (ev, d) => { ev.stopPropagation(); setSel(null); selRef.current = null; setFocus(d.id) })
    svg.on('click', e => { if (e.target === svgRef.current) { selRef.current = null; setSel(null); hl(null) } })
    node.call(d3.drag<SVGGElement, N>()
      .on('drag', (e, d) => { d.x = e.x; d.y = e.y; draw() }) as any)
    return () => { sim.stop() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, color, boxW])

  const selEdges = useMemo(() => {
    if (!sel || !data) return []
    return data.links.filter((l: any) => l.source === sel.id || l.target === sel.id)
      .map((l: any) => ({ other: l.source === sel.id ? l.target : l.source, value: l.value }))
      .sort((a: any, b: any) => b.value - a.value)
  }, [sel, data])
  const label = (id: string) => data?.nodes.find((n: any) => n.id === id)?.label ?? id.slice(2)
  const focusLabel = focus ? (data?.nodes.find((n: any) => n.id === focus)?.label ?? focus.slice(2)) : ''
  const W0 = meta.window[0], W1 = meta.window.at(-1)

  return <div className="grid">
    <div className="row">
      <select value={fy} onChange={e => setFy(+e.target.value)} aria-label="Fiscal year">{[...meta.fiscal_years].reverse().map((y: number) => <option key={y} value={y}>FY{y}</option>)}</select>
      {focus ? <span className="pill" style={{ fontSize: 12 }}>Focused: <b>&nbsp;{focus.startsWith('A:') ? short(focusLabel) : focusLabel}</b>
        <a style={{ marginLeft: 8, cursor: 'pointer' }} onClick={() => setFocus('')}>✕ show all</a></span> : <>
        <select value={agency} onChange={e => setAgency(e.target.value)} aria-label="Agency filter">
          <option value="">All agencies</option>{meta.major_agencies.map((a: string) => <option key={a}>{a}</option>)}</select>
        <select value={sector} onChange={e => setSector(e.target.value)} aria-label="Industry filter">
          <option value="">All industries</option>{meta.sectors.map((s: any) => <option key={s.sector} value={s.sector}>{s.sector_name}</option>)}</select>
        <label className="muted">Contractors <select value={top} onChange={e => setTop(+e.target.value)}>{[60, 120, 200, 300].map(n => <option key={n}>{n}</option>)}</select></label>
        <label className="muted">Min. edge <select value={minEdge} onChange={e => setMinEdge(+e.target.value)}>{[5, 25, 100, 500].map(n => <option key={n} value={n}>${n}M</option>)}</select></label>
      </>}
      <div className="search" style={{ width: 240, position: 'relative' }}>
        <input value={q} placeholder="Focus on a contractor or agency…" onChange={e => setQ(e.target.value)} aria-label="Focus search" />
        {hits.length > 0 && <div className="results">{hits.map(h => <div key={h.kind + h.id}
          onMouseDown={() => { setFocus((h.kind === 'agency' ? 'A:' : 'E:') + h.id); setQ(''); setHits([]); setSel(null) }}>
          <span><span className="kind">{h.kind === 'entity' ? 'contractor' : h.kind}</span>&nbsp; {h.name}</span></div>)}</div>}
      </div>
      <span className="spacer" />
      <div className="tabs">
        <button className={color === 'community' ? 'on' : ''} onClick={() => setColor('community')}>Color: ecosystem</button>
        <button className={color === 'kind' ? 'on' : ''} onClick={() => setColor('kind')}>Color: node type</button>
      </div>
    </div>
    <div className="grid net-layout">
      <div className="netwrap">
        {!data && <Loading />}
        <svg ref={svgRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
        <div ref={tipRef} className="tooltip" style={{ display: 'none' }} />
        <div style={{ position: 'absolute', left: 12, bottom: 10, right: 12, fontSize: 11 }} className="faint">
          FY{data?.fy} · {focus ? (focus.startsWith('E:') ? 'all of this family’s agency edges, plus the 8 largest other contractors at each of those agencies'
            : 'the agency’s 40 largest contractors and their other agency edges ≥ the minimum') : `top ${top} families, edges ≥ $${minEdge}M`}.
          Agencies are anchored on the ring, grouped by ecosystem. Node size is the node's FY obligations, edge width the agency-to-contractor obligations.
          Click to pin, double-click to focus, scroll to zoom.
        </div>
      </div>
      <div className="grid" style={{ alignContent: 'start' }}>
        {sel ? <Card title={sel.label} tier="doc" sub={sel.kind === 'agency' ? 'Awarding agency' : 'Contractor family'}>
          <div className="num" style={{ fontSize: 22, fontWeight: 650 }}>{usd(sel.value)}</div>
          <div className="note" style={{ marginBottom: 10 }}>FY{data?.fy} contract obligations, all agencies</div>
          <div className="row"><a href={sel.kind === 'agency' ? agencyHref(sel.label) : entityHref(sel.id.slice(2))}>Open full profile →</a>
            {sel.id !== focus && <a style={{ cursor: 'pointer' }} onClick={() => { setFocus(sel.id); setSel(null); selRef.current = null }}>Focus network on it</a>}</div>
          <table className="t" style={{ marginTop: 10 }}><tbody>
            {selEdges.slice(0, 14).map((e: any) => <tr key={e.other}><td className="name">{sel.kind === 'agency' ? label(e.other) : short(label(e.other))}</td>
              <td className="r num">{usd(e.value)}</td><td className="r num muted">{pct(e.value / sel.value, 0)}</td></tr>)}
          </tbody></table>
        </Card> : <Card title="Reading the network" tier="der">
          <div className="note">Each edge is a documented agency-to-contractor obligation for FY{data?.fy ?? fy}. Colours mark <b>procurement ecosystems</b>, Louvain communities detected once
            on the combined FY{W0}–{String(W1).slice(2)} graph (edges ≥ $5M). Ecosystem colours therefore stay fixed when you change the year. They group contractors with the
            agencies they depend on, and they cut across official industry codes. Search above, or double-click a node, to focus on one contractor or agency.</div>
        </Card>}
        <Card title="Procurement ecosystems" tier="der" sub={`Louvain communities, FY${W0}–${String(W1).slice(2)} combined. Volume = 3-year contract obligations on edges ≥ $5M`}>
          <div style={{ maxHeight: 330, overflowY: 'auto' }}>
            {(data?.communities ?? []).slice(0, 15).map((c: any, i: number) => <div key={c.community} style={{ padding: '6px 0', borderBottom: '1px solid #1a2232', fontSize: 12.5 }}>
              <span className="dot" style={{ background: PALETTE[i % PALETTE.length] }} />
              <b>{c.lead_agency ? short(c.lead_agency) : 'Mixed'}</b> ecosystem <span className="muted">· {c.n_entities} contractors · {c.n_agencies} agenc{c.n_agencies === 1 ? 'y' : 'ies'}</span>
              <div className="faint" style={{ marginLeft: 15 }}>{usd(c.volume)} FY{W0}–{String(W1).slice(2)}{c.internal_volume != null ? ` · ${pct(c.internal_volume / c.volume, 0)} within the ecosystem` : ''}</div>
              <div className="faint" style={{ marginLeft: 15 }}>{c.agencies.split(';').slice(1, 4).map(short).join(', ')}{c.lead_entity ? ` · anchor: ${c.lead_entity}` : ''}</div>
            </div>)}
          </div>
        </Card>
        <div className="note"><Tier t="der" /> Coverage: edges come from each major agency's top-100 recipients per year (top-300 for DoD), so small vendors are under-represented.</div>
      </div>
    </div>
  </div>
}
