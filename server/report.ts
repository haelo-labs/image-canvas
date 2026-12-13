import { jobs, seconds } from '../src/metrics.ts'

export type Row = { day?: string; name: string; result: string; bucket: number; total: number }
const sum = (rows: Row[]) => rows.reduce((n, r) => n + r.total, 0)
const rate = (n: number, d: number) => d ? (100 * n / d).toFixed(1) + '%' : '—'
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

function percentile(rows: Row[], quantile: number) {
  const durations = rows.filter(r => r.result === 'success').sort((a, b) => a.bucket - b.bucket)
  let rank = Math.ceil(quantile * sum(durations))
  for (const row of durations) {
    rank -= row.total
    if (rank <= 0) return seconds[row.bucket] ? '≤' + seconds[row.bucket] + 's' : '>900s'
  }
  return '—'
}
function totals(rows: Row[]) {
  const total = sum(rows)
  const success = sum(rows.filter(r => r.result === 'success'))
  const cancelled = sum(rows.filter(r => r.result === 'cancelled'))
  const timeout = sum(rows.filter(r => r.result === 'timeout'))
  const failed = total - success - cancelled
  return { total, success, failed, cancelled, timeout, ok: rate(success, total), bad: rate(failed, total),
    median: percentile(rows, .5), p95: percentile(rows, .95) }
}

export function dashboard(rows: Row[], activity: Row[], range: string, live: boolean) {
  const n = (name: string, result?: string) => sum(rows.filter(r => r.name === name && (!result || r.result === result)))
  const work = rows.filter(r => jobs.some(j => j === r.name))
  const requests = rows.filter(r => r.name.startsWith('request.'))
  const overall = totals(work)
  const group = (name: string, values: Row[]) => {
    const stats = totals(values)
    return '<tr><th>' + escape(name) + '</th>' + Object.values(stats).map(x => '<td>' + x + '</td>').join('') + '</tr>'
  }
  const numbers = (pairs: [string, string | number][]) => '<section>' + pairs.map(([label, number]) =>
    '<div>' + escape(label) + '<strong>' + number + '</strong></div>').join('') + '</section>'
  const labels = ['Scene', 'Spatial render', 'Decomposition', 'Generate', 'Edit', 'Relight', 'Upscale']
  const problemRows = [...work, ...rows.filter(r => r.name === 'validation')].filter(r => r.result !== 'success')
  const failures = [...new Set(problemRows.map(row => row.result))].map((reason): [string, number] =>
    [reason, sum(problemRows.filter(r => r.result === reason))]).sort((a,b) => b[1] - a[1])
  const dates = range === 'all' ? [...new Set(activity.map(r => r.day!))] :
    Array.from({length: Number(range)}, (_, i) =>
      new Date(Date.now() - (Number(range)-1-i) * 86400000).toISOString().slice(0, 10))
  const high = Math.max(1, ...activity.map(r => r.total))
  const chart = dates.map(date => {
    const values = ['sample', 'import', 'first', 'export'].map(name =>
      sum(activity.filter(r => r.day === date && r.name === name)))
    return '<div><span>' + escape(date) + '</span>' + values.map(value =>
      '<span><i style="width:' + 75*value/high + '%"></i>' + value + '</span>').join('') + '</div>'
  }).join('')
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Image Canvas · Analytics</title>
<style>
*{box-sizing:border-box}body{background:#101012;color:#f7f7fa;font:1rem/1.5 system-ui;margin:0 auto;padding:4vw;max-width:1180px}
h1,h2,strong{letter-spacing:-.03em;font-weight:550}h2{font-size:1.2rem;margin:2.2rem 0 .8rem}
a{color:#cec6ff;text-underline-offset:3px}nav{display:flex;flex-wrap:wrap;gap:.45rem}
nav a{border:1px solid #ffffff20;border-radius:22px;text-decoration:none;padding:.35rem 1rem}
[aria-current]{background:#cec6ff;color:#17151e}p,section,thead{color:#b4b4bf;font-size:.9rem}
section{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:1px;background:#ffffff0d;overflow:hidden;border-radius:15px}
section div{background:#1b1b20;padding:.9rem}strong{display:block;color:white;font-size:1.5rem}
article{overflow:auto}table{width:100%;border-collapse:collapse;font-size:.88rem;text-align:right;white-space:nowrap}th,td{font-weight:400;padding:.6rem;border-bottom:1px solid #ffffff14}
th:first-child{text-align:left}.chart{max-height:23rem}.chart div{display:grid;grid-template-columns:110px repeat(4,1fr);gap:8px;min-width:540px;align-items:center;font-size:.875rem;padding:.28rem}
.chart i{display:inline-block;height:.65rem;background:#b9aff7;border-radius:2px;margin-right:.45rem}.chart span:nth-child(3) i{background:#90c7dc}.chart span:nth-child(4) i{background:#a6d9ba}.chart span:nth-child(5) i{background:#f6c797}
</style><main><h1>Image Canvas · Analytics</h1>
<nav>${[['1','Today'],['7','Last 7 days'],['30','Last 30 days'],['all','All time']].map(([key,title]) =>
    '<a href="?range=' + key + '"' + (key===range ? ' aria-current="page"' : '') + '>' + title + '</a>').join('')}</nav>
<p>${live ? 'Production events only.' : 'Product metrics are off. Private previews do not write events.'} Dates are UTC.
For unique visitors and page views, open <a href="https://chatgpt.com/sites" target="_blank" rel="noreferrer">Sites</a> and choose Image Canvas → More actions → Analytics.</p>
${numbers([['Sample opened', n('sample')], ['Imported', n('import')], ['3D editor', n('spatial')], ['Expanded', n('expanded')],
    ['Exported', n('export')], ['AI completed', overall.success], ['AI failed', overall.failed], ['Success rate', overall.ok],
    ['Scene requests',n('sceneRequested')], ['Scenes built',n('scene','success')], ['Layer requests',n('layersRequested')], ['Decomposed',n('layers','success')]])}
<h2>Activity over time</h2><article class="chart"><div><span>${range==='all'?'Month':'Day'}</span><span>Sample</span><span>Import</span><span>First AI</span><span>Export</span></div>${chart || '<p>No recorded activity yet.</p>'}</article>
<h2>Acquisition</h2>${numbers([['X', n('source.x')], ['GitHub', n('source.github')], ['Direct / unknown', n('source.direct')], ['Other referrals', n('source.other')]])}
<p>Source events use the referring host or allowlisted utm_source. Missing referrers appear as direct. Counts represent measured page loads.</p>
<h2>Google AI connection</h2>${numbers([['Settings opened',n('settings')], ['Attempted',n('connect')], ['Connected',n('validation','success')],
    ['Validation failures',totals(rows.filter(r => r.name === 'validation')).failed], ['First AI per page',n('first')],
    ['Attempts / opens',rate(n('connect'),n('settings'))], ['Connected / attempts',rate(n('validation','success'), n('connect'))]])}
<p>Ratios compare event totals. A visitor can contribute several events. First AI counts one successful operation per editor page lifetime.</p>
<h2>AI reliability</h2><article><table><thead><tr><th>Operation</th><th>Total</th><th>Success</th><th>Failed</th><th>Cancelled</th><th>Timeouts</th><th>Success %</th><th>Failure %</th><th>Median</th><th>P95</th></tr></thead>
<tbody>${group('All operations',work)}${jobs.map((j,i) => group(labels[i],work.filter(r => r.name===j))).join('')}${group('Google requests',requests)}</tbody></table></article>
<p>Browser-reported outcomes. One operation can use several Google requests. Rates include cancellations in the denominator. Failures include timeouts. Durations show upper bounds of successful time buckets.</p>
<h2>Operation and validation problems</h2>${failures.length ? numbers(failures) : '<p>No failures recorded.</p>'}
<p>Metrics are best effort. Closing the page, network errors, opt-outs or abuse limits can leave gaps. These are not verified Google billing records.</p></main></html>`
}
