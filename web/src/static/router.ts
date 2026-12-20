/* Static data layer for the public build: answers the same paths as api/main.py from the JSON export
 * (pipeline/export_static.py) plus, for contract drill-down, live calls from the browser to the USAspending API. */
import * as C from './compute'

const BASE = import.meta.env.BASE_URL + 'data/'
const files = new Map<string, Promise<any>>()
function file(rel: string): Promise<any> {
  if (!files.has(rel)) {
    const p = fetch(BASE + rel).then(r => { if (!r.ok) throw new Error(`${r.status} ${rel}`); return r.json() })
    files.set(rel, p)
    p.catch(() => files.delete(rel))
  }
  return files.get(rel)!
}

/** Same shard key as export_static.bucket: first two hex digits of sha1(entity_id). */
async function bucket(key: string) {
  const h = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(key))
  return [...new Uint8Array(h)].slice(0, 1).map(b => b.toString(16).padStart(2, '0')).join('')
}
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

function notFound(what: string): never { throw new Error('404 ' + what) }

export async function staticApi(path: string, body?: any): Promise<any> {
  const [route, qs] = path.split('?')
  const p = new URLSearchParams(qs ?? '')
  const seg = route.split('/').filter(Boolean).map(decodeURIComponent)
  const meta = await file('meta.json')
  const fy = Number(p.get('fy') ?? meta.latest)
  const byFy = (d: any) => d[String(fy)] ?? notFound(`${route} FY${fy}`)

  switch (seg[0]) {
    case 'meta': return meta
    case 'overview': return byFy(await file('overview.json'))
    case 'validation': return file('validation.json')
    case 'elasticity': return file('elasticity.json')
    case 'sectors': return file('sectors.json')
    case 'sector': return byFy(await file(`sector/${seg[1]}.json`))
    case 'agency': return byFy(await file(`agency/${slug(seg[1])}.json`))
    case 'entity': {
      const d = (await file(`entity/${await bucket(seg[1])}.json`))[seg[1]]
      return d ?? notFound('entity ' + seg[1])
    }
    case 'search': return C.search(await file('search.json'), p.get('q') ?? '')
    case 'emerging':
      return C.emerging(await file('emerging.json'), { category: p.get('category') ?? undefined, min_recent: Number(p.get('min_recent') ?? 5e7) })
    case 'network': {
      const [nodes, year] = await Promise.all([file('network/nodes.json'), file(`network/${fy}.json`)])
      return C.network(nodes, year, meta, {
        top: Math.min(Number(p.get('top') ?? 120), 400), min_edge: Number(p.get('min_edge') ?? 2.5e7),
        agency: p.get('agency') ?? undefined, sector: p.get('sector') ?? undefined, focus: p.get('focus') ?? undefined,
      })
    }
    case 'simulate': return C.simulate(await file('simulate.json'), body)
    case 'awards': return awards(meta, fy, p)
  }
  notFound(route)
}

/* ---------- contract drill-down: same output as /api/awards ---------- */
const USAS = 'https://api.usaspending.gov/api/v2/'

async function awards(meta: any, fy: number, p: URLSearchParams) {
  const entity = p.get('entity'), agency = p.get('agency')
  const level = p.get('level') ?? 'transactions'
  const limit = Math.min(Number(p.get('limit') ?? 25), 100)
  let ueis: string[] = []
  if (entity) {
    ueis = (await staticApi('/entity/' + encodeURIComponent(entity))).ueis ?? []
    if (!ueis.length) return { source: null, rows: [], note: 'No UEIs on record for this family.' }
  }
  const local = agency && !entity && (meta.transactions_scope ?? []).some((s: any) => s.agency === agency && s.fy === fy)
  if (local) {
    const d = await file(`tx/${slug(agency!)}_${fy}.json`)
    return { ...d, rows: d.rows.slice(0, limit) }
  }
  const base: any = { time_period: [{ start_date: `${fy - 1}-10-01`, end_date: `${fy}-09-30` }], award_type_codes: ['A', 'B', 'C', 'D'] }
  if (agency) base.agencies = [{ type: 'awarding', tier: 'toptier', name: agency }]
  // USAspending times out on long recipient lists: query UEIs in chunks of 10, three at a time, and merge.
  const chunks: string[][] = []
  for (let i = 0; i < ueis.length; i += 10) chunks.push(ueis.slice(i, i + 10))
  if (!chunks.length) chunks.push([])
  const post = async (endpoint: string, b: any) => {
    const r = await fetch(USAS + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
    if (!r.ok) throw new Error(String(r.status))
    return r.json()
  }
  const run = async (chunk: string[]) => {
    const filters = { ...base, ...(chunk.length ? { recipient_search_text: chunk } : {}) }
    const url = (r: any) => `https://www.usaspending.gov/award/${r.generated_internal_id}`
    if (level === 'awards') {
      const d = await post('search/spending_by_award/', { filters, limit, sort: 'Award Amount', order: 'desc',
        fields: ['Award ID', 'Recipient Name', 'Award Amount', 'Description', 'Start Date', 'End Date', 'Awarding Agency',
          'Awarding Sub Agency', 'NAICS', 'PSC', 'generated_internal_id'] })
      return (d.results ?? []).map((r: any) => ({ award_id: r['Award ID'], recipient_name: r['Recipient Name'], amount: r['Award Amount'],
        description: r['Description'], start: r['Start Date'], end: r['End Date'], sub_agency: r['Awarding Sub Agency'],
        naics_code: r['NAICS']?.code, psc: r['PSC']?.code, url: url(r) }))
    }
    const d = await post('search/spending_by_transaction/', { filters, limit, sort: 'Transaction Amount', order: 'desc',
      fields: ['Award ID', 'Recipient Name', 'Action Date', 'Transaction Amount', 'Transaction Description', 'Mod',
        'Awarding Agency', 'Awarding Sub Agency', 'generated_internal_id'] })
    return (d.results ?? []).map((r: any) => ({ award_id: r['Award ID'], modification: r['Mod'], action_date: r['Action Date'],
      amount: r['Transaction Amount'], recipient_name: r['Recipient Name'], sub_agency: r['Awarding Sub Agency'],
      description: r['Transaction Description'], url: url(r) }))
  }
  const results: any[][] = []
  let failed = 0
  for (let i = 0; i < chunks.length; i += 3) {
    const got = await Promise.allSettled(chunks.slice(i, i + 3).map(run))
    for (const g of got) g.status === 'fulfilled' ? results.push(g.value) : failed++
  }
  if (failed === chunks.length) return { source: 'usaspending_live', rows: [], error: 'USAspending is not responding. Try again shortly.' }
  const rows = results.flat().sort((a, b) => (b.amount ?? 0) - (a.amount ?? 0)).slice(0, limit)
  return { source: 'usaspending_live', level, rows, partial: failed > 0,
    query: { filters: { ...base, recipient_uei_count: ueis.length } },
    note: level === 'awards' ? 'Award Amount is lifetime obligations on the award; transaction amounts are obligations in the fiscal year.'
      : 'Largest obligation actions in the fiscal year (A-D award types).' }
}
