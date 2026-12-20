import { Card, Delta, Loading, Spark, change, pct, sectorHref, usd, useApi } from '../lib'

// 2023 DOJ/FTC Merger Guidelines: HHI > 1,800 = highly concentrated. 1,000-1,800 is the 2010 'moderately concentrated' band, kept as a reference.
export const hhiClass = (h: number) => h > 1800 ? ['High federal concentration', 'var(--neg)'] : h >= 1000 ? ['Moderate (2010 band)', 'var(--warn)'] : ['Unconcentrated', 'var(--pos)']

export default function Industries() {
  const d = useApi<any[]>('/sectors')
  if (!d) return <Loading />
  const by: Record<string, any[]> = {}
  d.forEach(r => (by[r.sector] ??= []).push(r))
  const rows = Object.values(by).map(rs => {
    const last = rs[rs.length - 1], first = rs[0], prev = rs[rs.length - 2]
    return { ...last, first, prev, spark: rs.map(r => [r.fy, r.total]), crSpark: rs.map(r => [r.fy, r.cr4]) }
  }).sort((a, b) => b.total - a.total)
  return <div className="grid">
    <div className="callout info">
      This is <b>federal procurement concentration</b>: how concentrated the government's contract obligations are among contractor families within each NAICS sector.
      It is <b>not</b> commercial market concentration. A firm can dominate federal buying in a sector that is competitive overall, and the reverse.{' '}
      <b>CR4</b> is the four largest families' share of the sector's positive obligations. HHI comes from the top-100 families, so it is a <b>lower bound</b>.
      For reference, the 2023 DOJ/FTC Merger Guidelines call markets with HHI above 1,800 highly concentrated. Sector-years below $250M are flagged as immaterial.
    </div>
    <Card title="Federal procurement concentration by industry" tier="der" sub="Click an industry for its competitor landscape, buying agencies and share shifts.">
      <table className="t">
        <thead><tr><th>Industry (NAICS sector)</th><th className="r">FY{rows[0].fy}</th><th className="r">YoY</th><th className="r">Since FY{rows[0].first.fy}</th><th>Trend</th>
          <th className="r">CR4</th><th>CR4 trend</th><th className="r">HHI ≥</th><th>Structure</th><th className="r">Firms</th><th></th></tr></thead>
        <tbody>{rows.map(r => {
          const [lab, col] = hhiClass(r.hhi_lower_bound)
          return <tr key={r.sector}>
            <td className="name"><a href={sectorHref(r.sector)}>{r.sector_name}</a> <span className="faint">{r.sector}</span></td>
            <td className="r num">{usd(r.total)}</td>
            <td className="r"><Delta v={change(r.total, r.prev?.total)} /></td>
            <td className="r"><Delta v={change(r.total, r.first.total)} /></td>
            <td><Spark pts={r.spark} /></td>
            <td className="r num" style={{ opacity: r.immaterial ? 0.45 : 1 }}>{pct(r.cr4, 0)}</td>
            <td><Spark pts={r.crSpark} color="#c77dff" /></td>
            <td className="r num">{Math.round(r.hhi_lower_bound).toLocaleString()}</td>
            <td style={{ color: col, fontSize: 12 }}>{lab}</td>
            <td className="r num muted">{r.n_competitors}{r.n_competitors >= 100 ? '+' : ''}</td>
            <td className="faint" style={{ fontSize: 11 }}>{r.immaterial ? <span title="Below the $250M materiality floor: ratios are unstable">immaterial</span> : r.denominator_adjusted ? <span title="De-obligations made the net total smaller than captured positives; denominator set to positive obligations">adj. denom.</span> : ''}</td>
          </tr>
        })}</tbody>
      </table>
    </Card>
  </div>
}
