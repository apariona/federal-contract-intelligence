// Runs the browser-side computations (src/static/compute.ts) on the static export for the cases given on stdin,
// and prints the results as JSON. tests/test_static_parity.py compares them with the Python API.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import * as C from '../src/static/compute.ts'

const dir = new URL('../public/data/', import.meta.url)
const load = (rel: string) => JSON.parse(readFileSync(new URL(rel, dir), 'utf8'))
const meta = load('meta.json')
const cases = JSON.parse(readFileSync(0, 'utf8'))
const out = cases.map((c: any) => {
  switch (c.kind) {
    case 'network': {
      const fy = c.params.fy ?? meta.latest
      return C.network(load('network/nodes.json'), load(`network/${fy}.json`), meta, c.params)
    }
    case 'search': return C.search(load('search.json'), c.q)
    case 'emerging': return C.emerging(load('emerging.json'), c.params)
    case 'simulate': return C.simulate(load('simulate.json'), c.body)
    case 'bucket': return createHash('sha1').update(c.key).digest('hex').slice(0, 2)
  }
})
process.stdout.write(JSON.stringify(out))
