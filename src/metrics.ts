import { tasks } from './ai/protocol.ts'

export const counts = [
  'sample', 'import', 'settings', 'connect', 'first', 'export', 'spatial', 'expanded',
  'sceneRequested', 'layersRequested', 'source.direct', 'source.x', 'source.github', 'source.other',
] as const
export const jobs = ['scene', 'render', 'layers', 'generate', 'edit', 'relight', 'upscale'] as const
export const outcomes = [
  'success', 'cancelled', 'timeout', 'credential', 'quota', 'billing', 'permission', 'model',
  'declined', 'input', 'network', 'provider', 'processing',
] as const
export const seconds = [1, 2, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300, 450, 600, 900]
type Count = typeof counts[number]
export type Job = typeof jobs[number]
type Timing = Job | 'validation' | `request.${typeof tasks[number]}`
export type Outcome = typeof outcomes[number]
export type Metric = { name: Count } | { name: Timing; result: Outcome; bucket: number }

const timed = new Set<string>([...jobs, 'validation', ...tasks.map(task => 'request.' + task)])
export function validMetric(value: unknown): value is Metric {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const {name, result, bucket} = value as Record<string, unknown>
  const size = Object.keys(value).length
  if (typeof name !== 'string') return false
  if (size === 1) return counts.some(known => known === name)
  return size === 3 && timed.has(name) && outcomes.some(known => known === result) &&
    typeof bucket === 'number' && Number.isInteger(bucket) && bucket >= 0 && bucket <= seconds.length
}

export function failureCategory(error: unknown, signal?: AbortSignal): Outcome {
  const err = signal?.aborted ? signal.reason : error
  const message = err instanceof Error ? err.message : ''
  if (err?.name === 'TimeoutError' || /timed out/i.test(message)) return 'timeout'
  if (err?.name === 'AbortError') return 'cancelled'
  if (/billing/i.test(message)) return 'billing'
  if (/permissions/i.test(message)) return 'permission'
  if (/API key|authentication/i.test(message)) return 'credential'
  if (/quota/i.test(message)) return 'quota'
  if (/model is unavailable/i.test(message)) return 'model'
  if (/declined/i.test(message)) return 'declined'
  if (/reach|network|connection/i.test(message)) return 'network'
  if (err?.status === 400 || err?.status === 413) return 'input'
  return err?.status ? 'provider' : 'processing'
}

export function source(referrer: string, search: string): Count {
  const campaign = new URLSearchParams(search).get('utm_source')?.toLowerCase()
  if (campaign === 'github') return 'source.github'
  if (campaign === 'twitter' || campaign === 'x') return 'source.x'
  if (!referrer) return 'source.direct'
  try {
    const host = new URL(referrer).hostname
    if (/(^|\.)github\.com$/.test(host)) return 'source.github'
    if (/(^|\.)(x\.com|twitter\.com|t\.co)$/.test(host)) return 'source.x'
  } catch { /* Unknown or unavailable. */ }
  return 'source.other'
}

// The host issues a short-lived, page-only write capability on production loads.
// There is no queue on disk, retry or dependency from the editor on analytics.
let ticket = ''
let enabled = false
let sequence = 0
let sentFirst = false
let pending = Promise.resolve()
const request = (path: string, body: string, page?: string) => fetch(path, {
  method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
  headers: { 'Content-Type': 'application/json', ...(page && { 'X-Canvas-Page': page }) },
  body, keepalive: true, signal: AbortSignal.timeout(4000),
})
export function startMetrics() {
  if (typeof document === 'undefined' || location.origin !== 'https://imagecanvas.app' ||
      !document.querySelector('meta[name=canvas-metrics]') || navigator.doNotTrack === '1' ||
      (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl) return
  enabled = true
  pending = Promise.resolve().then(async () => {
    const response = await request('/api/metrics/start', '{}')
    if (response.ok && enabled) ticket = await response.text()
  }).catch(() => {})
  count(source(document.referrer, location.search))
}
export function stopMetrics() { enabled = false; ticket = '' }
export function measuring() { return enabled }

function record(metric: Metric) {
  if (!enabled) return
  const seq = ++sequence
  pending = pending.then(async () => {
    if (enabled && ticket) await request('/api/metrics', JSON.stringify({ seq, metric }), ticket)
  }).catch(() => {})
}
export function count(name: Count) { record({name}) }

export async function measure<T>(
  kind: Timing, signal: AbortSignal, work: (categorize: (name: Job) => void) => Promise<T>,
): Promise<T> {
  const start = performance.now()
  let result: Outcome = 'success'
  try {
    const value = await work(name => { kind = name })
    if (!sentFirst && jobs.some(job => job === kind)) {
      sentFirst = true
      count('first')
    }
    return value
  } catch (error) {
    result = failureCategory(error, signal)
    throw error
  } finally {
    const duration = (performance.now() - start) / 1000
    const bucket = seconds.findIndex(max => duration <= max)
    record({name: kind, result, bucket: bucket < 0 ? seconds.length : bucket})
  }
}
