import { validMetric } from '../src/metrics.ts'
import { dashboard, type Row } from './report.ts'

export interface Statement {
  bind(...values: (string | number)[]): Statement
  all(): Promise<{results: Row[]}>
}
export interface Database {
  prepare(sql: string): Statement
  batch(statements: Statement[]): Promise<unknown[]>
}
export type Env = { DB?: Database; DASHBOARD_OWNER_EMAIL?: string; METRICS?: string }

export function owner(request: Request, env: Env) {
  const identity = request.headers.get('oai-authenticated-user-id')
  const email = request.headers.get('oai-authenticated-user-email')
  return !!identity && !!email && !!env.DASHBOARD_OWNER_EMAIL &&
    env.DASHBOARD_OWNER_EMAIL.toLowerCase() === email.toLowerCase()
}

export const enabled = (url: URL, env: Env) =>
  url.origin === 'https://imagecanvas.app' && env.METRICS === 'on' && !!env.DB

export function privateResponse(body: string | null, status = 200) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow',
    },
  })
}

async function hash(value: string) {
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))))
}

// Only a minute of salted buckets in isolate memory. Never trust X-Forwarded-For.
// The DB enforces an independent cap and replay protection across isolates.
const rates = new Map<string, number>()
let minute = -1, salt = '', active = 0
async function withinLimit(request: Request, opening: boolean) {
  const now = Math.floor(Date.now() / 60_000)
  if (minute !== now) {
    rates.clear()
    salt = crypto.randomUUID()
    minute = now
  }
  if (rates.size > 4096) return false
  const key = await hash(salt + String(opening) + (request.headers.get('cf-connecting-ip') || 'unknown'))
  const n = (rates.get(key) ?? 0) + 1
  rates.set(key, n)
  return n <= (opening ? 12 : 100)
}

async function smallBody(request: Request) {
  const length = Number(request.headers.get('content-length'))
  if (length > 256 || !request.body) return
  const reader = request.body.getReader()
  const buffer = new Uint8Array(256)
  let size = 0
  for (;;) {
    const {value, done} = await reader.read()
    if (done) break
    if (size + value.length > buffer.length) {
      void reader.cancel()
      return
    }
    buffer.set(value, size)
    size += value.length
  }
  try { return JSON.parse(new TextDecoder().decode(buffer.subarray(0, size))) } catch { return }
}

export async function collect(request: Request, env: Env) {
  const url = new URL(request.url)
  const db = env.DB
  const opening = url.pathname === '/api/metrics/start'
  if (!db || !enabled(url, env) || (!opening && url.pathname !== '/api/metrics') || url.search ||
      request.method !== 'POST' || request.headers.get('origin') !== url.origin ||
      request.headers.get('content-type') !== 'application/json' || request.headers.has('content-encoding') ||
      (request.headers.has('sec-fetch-site') && request.headers.get('sec-fetch-site') !== 'same-origin') ||
      request.headers.get('sec-gpc') === '1' || request.headers.get('dnt') === '1' || owner(request, env))
    return privateResponse(null, 403)
  if (active >= 16) return privateResponse(null, 429)
  active++
  try {
    if (!await withinLimit(request, opening)) return privateResponse(null, 429)
    const input = await smallBody(request)
    if (!input || typeof input !== 'object' || Array.isArray(input)) return privateResponse(null, 400)
    const now = Date.now()
    if (opening) {
      if (Object.keys(input).length) return privateResponse(null, 400)
      const page = crypto.randomUUID()
      await db.batch([
        db.prepare('DELETE FROM write_guards WHERE expires <= ?').bind(now),
        db.prepare('INSERT INTO write_guards(digest, expires) VALUES(?, ?)').bind(await hash(page), now + 6 * 3600000),
      ])
      return privateResponse(page)
    }
    const { seq, metric } = input
    const token = request.headers.get('x-canvas-page') ?? ''
    if (!/^[\da-f-]{36}$/.test(token) || Object.keys(input).length !== 2 ||
        !Number.isInteger(seq) || seq < 1 || seq > 512 || !validMetric(metric)) return privateResponse(null, 400)
    const key = await hash(token)
    const [result, bucket] = 'result' in metric ? [metric.result, metric.bucket] : ['', -1]
    // D1 batches are transactional. A replay, expired grant or made-up token
    // contributes no rows. No client-supplied count, date or free text.
    await db.batch([
      db.prepare(`INSERT INTO daily_metrics(day, name, result, bucket)
        SELECT ?, ?, ?, ? FROM write_guards WHERE digest = ? AND expires > ? AND last_seq < ?
        ON CONFLICT(day, name, result, bucket) DO UPDATE SET total = total + 1`)
        .bind(new Date(now).toISOString().slice(0, 10), metric.name, result, bucket, key, now, seq),
      db.prepare('UPDATE write_guards SET last_seq = ? WHERE digest = ? AND expires > ? AND last_seq < ?')
        .bind(seq, key, now, seq),
    ])
    return privateResponse(null, 204)
  } finally { active-- }
}

export async function report(request: Request, env: Env) {
  if (request.method !== 'GET' || !owner(request, env))
    return privateResponse('<title>Private</title><a target="_top" href="/signin-with-chatgpt?return_to=%2Fadmin">Sign in as the site owner</a>', 403)
  if (!env.DB) return privateResponse('Analytics storage is unavailable.', 503)
  const range = new URL(request.url).searchParams.get('range') ?? '7'
  if (!['1', '7', '30', 'all'].includes(range)) return privateResponse(null, 400)
  const since = range === 'all' ? '' : new Date(Date.now() - (Number(range) - 1) * 86400000).toISOString().slice(0, 10)
  const db = env.DB
  const period = range === 'all' ? 7 : 10
  const [values, activity] = await Promise.all([
    db.prepare(`SELECT name, result, bucket, sum(total) AS total FROM daily_metrics WHERE day >= ?
      GROUP BY name, result, bucket`).bind(since).all(),
    db.prepare(`SELECT substr(day,1,?) AS day, name, sum(total) AS total FROM daily_metrics
      WHERE day >= ? AND name IN ('sample', 'import', 'export', 'first') GROUP BY 1, 2 ORDER BY 1`).bind(period, since).all(),
  ])
  return privateResponse(dashboard(values.results, activity.results, range, env.METRICS === 'on'))
}
