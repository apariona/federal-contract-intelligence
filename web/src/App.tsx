import { useEffect, useRef, useState } from 'react'
import { api, go, usd, useApi, entityHref, agencyHref, sectorHref } from './lib'
import Overview from './views/Overview'
import Network from './views/Network'
import Emerging from './views/Emerging'
import Industries from './views/Industries'
import Simulator from './views/Simulator'
import EntityPage from './views/EntityPage'
import AgencyPage from './views/AgencyPage'
import SectorPage from './views/SectorPage'
import Methodology from './views/Methodology'
import Validation from './views/Validation'
import Briefing from './views/Briefing'

const NAV = [
  ['briefing', '★', 'Briefing'],
  ['overview', '◈', 'Overview'],
  ['network', '⬡', 'Relationship Network'],
  ['emerging', '↗', 'Emerging Beneficiaries'],
  ['industries', '▦', 'Industries & Competition'],
  ['simulator', '⚡', 'Spending Shock Simulator'],
  ['validation', '✓', 'Model Validation'],
  ['methodology', '§', 'Data & Methodology'],
] as const

function useRoute() {
  const parse = () => window.location.hash.replace(/^#\/?/, '').split('/').map(decodeURIComponent)
  const [r, setR] = useState(parse)
  useEffect(() => {
    const f = () => { setR(parse()); window.scrollTo(0, 0) }
    window.addEventListener('hashchange', f)
    return () => window.removeEventListener('hashchange', f)
  }, [])
  return r
}

function Search() {
  const [q, setQ] = useState('')
  const [res, setRes] = useState<any[]>([])
  const [sel, setSel] = useState(0)
  const t = useRef<number>(0)
  useEffect(() => {
    clearTimeout(t.current)
    if (q.length < 2) { setRes([]); return }
    t.current = window.setTimeout(() => api('/search?q=' + encodeURIComponent(q)).then(setRes), 160)
  }, [q])
  const open = (r: any) => {
    setQ(''); setRes([])
    go(r.kind === 'entity' ? entityHref(r.id) : r.kind === 'agency' ? agencyHref(r.id) : sectorHref(r.id))
  }
  return <div className="search">
    <input value={q} placeholder="Search contractors, parents, UEIs, agencies, industries…"
      onChange={e => { setQ(e.target.value); setSel(0) }}
      onBlur={() => setTimeout(() => setRes([]), 150)}
      onFocus={() => q.length >= 2 && api('/search?q=' + encodeURIComponent(q)).then(setRes)}
      onKeyDown={e => {
        if (e.key === 'ArrowDown') setSel(s => Math.min(s + 1, res.length - 1))
        if (e.key === 'ArrowUp') setSel(s => Math.max(s - 1, 0))
        if (e.key === 'Enter' && res[sel]) open(res[sel])
        if (e.key === 'Escape') setRes([])
      }} />
    {res.length > 0 && <div className="results">
      {res.map((r, i) => <div key={r.kind + r.id} className={i === sel ? 'sel' : ''} onMouseDown={() => open(r)}>
        <span><span className="kind">{r.kind === 'entity' ? 'contractor' : r.kind}</span>&nbsp; {r.name}</span>
        {r.amount > 0 && <span className="num muted">{usd(r.amount)}</span>}
      </div>)}
    </div>}
  </div>
}

export default function App() {
  const [view, arg] = useRoute()
  const meta = useApi('/meta')
  const v = view || 'briefing'
  const title = NAV.find(n => n[0] === v)?.[2] ?? ({ entity: 'Contractor Profile', agency: 'Agency Profile', sector: 'Industry Profile' } as any)[v]
  let page
  if (!meta) page = <div className="loading">Loading data…</div>
  else switch (v) {
    case 'network': page = <Network meta={meta} />; break
    case 'emerging': page = <Emerging />; break
    case 'industries': page = <Industries />; break
    case 'simulator': page = <Simulator meta={meta} />; break
    case 'validation': page = <Validation />; break
    case 'methodology': page = <Methodology meta={meta} />; break
    case 'entity': page = <EntityPage id={arg} meta={meta} />; break
    case 'agency': page = <AgencyPage agency={arg} meta={meta} />; break
    case 'sector': page = <SectorPage sector={arg} meta={meta} />; break
    case 'overview': page = <Overview meta={meta} />; break
    default: page = <Briefing meta={meta} />
  }
  return <div className="shell">
    <aside className="side">
      <div className="brand"><div className="brand-mark">FCI</div>
        <div><div className="brand-name">Federal Contract <br />Intelligence</div></div></div>
      <nav className="nav">
        {NAV.map(([k, ico, label]) => <button key={k} className={v === k ? 'on' : ''} onClick={() => go('/' + k)}>
          <span className="ico">{ico}</span>{label}</button>)}
      </nav>
      <div className="side-foot">
        Source: USAspending.gov API · snapshot {meta?.provenance?.snapshot ?? meta?.provenance?.fetched_to}<br />
        Prime contract obligations (awards + IDVs), FY{meta?.fiscal_years?.[0]}–FY{meta?.latest}<br />
        <span style={{ display: 'inline-flex', gap: 4, marginTop: 6 }}>
          <span className="badge doc">Doc</span><span className="badge der">Derived</span><span className="badge mod">Modeled</span></span>
      </div>
    </aside>
    <main className="main">
      <header className="top"><h1>{title}</h1><Search /></header>
      <div className="page">{page}</div>
    </main>
  </div>
}
