import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { checkSize } from '../src/document/manifest.ts'
import { dimensions } from '../src/document/raster.ts'
import { localOrigin } from './gemini.ts'
import { Failure } from './google.ts'
import { buildWalk, complete, remaining, type WalkConfig } from './photo360Build.ts'

const prefix = '/api/photo360/'
const assets: Record<string, string> = {
  'scene.glb': 'model/gltf-binary', 'scene.json': 'application/json', 'input-preview.png': 'image/png',
}
const limit = 32 * 1024 * 1024

async function photo(req: IncomingMessage, id: string) {
  if (req.headers['content-type'] !== 'image/jpeg') throw new Failure(415, 'Expected a JPEG from the canvas.')
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > limit) throw new Failure(413, 'The photo is too large. Try a smaller copy.')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  if (createHash('sha256').update(bytes).digest('hex') !== id)
    throw new Failure(409, 'The photo changed. Reopen the walkthrough.')
  try {
    if (bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255) throw Error()
    const { width, height } = dimensions(bytes)
    checkSize(width, height)
    if (Math.min(width, height) < 32 || Math.max(width, height) > 8 * Math.min(width, height)) throw Error()
  } catch { throw new Failure(400, 'Choose a JPEG up to 25 MP with a supported aspect ratio.') }
  return bytes
}

// The cache is outside the served tree. Issue short-lived, unpredictable paths
// for just the files the viewer needs. Never accept a path from the browser.
export function photo360Api(config: WalkConfig) {
  const tickets = new Map<string, { folder: string; expires: number }>()
  function open(folder: string) {
    for (const [id, value] of tickets) if (value.expires < Date.now()) tickets.delete(id)
    const token = randomUUID()
    tickets.set(token, { folder, expires: Date.now() + 24 * 3600_000 })
    return prefix + 'view/' + token + '/index.html'
  }

  async function asset(req: IncomingMessage, res: ServerResponse, route: string) {
    const { host, origin } = req.headers
    // Same-origin subresource GETs generally omit Origin.
    if (req.method !== 'GET' || req.headers['sec-fetch-site'] !== 'same-origin' ||
        !localOrigin({ headers: { host, origin: origin ?? 'http://' + host }, socket: req.socket }))
      throw new Failure(403, 'Use the local editor to open a walkthrough.')
    const match = /^view\/([\da-f-]{36})\/([a-z.\-]+)$/.exec(route)
    const ticket = match && tickets.get(match[1])
    if (!match || !ticket || ticket.expires <= Date.now()) throw new Failure(404, 'Reopen this scene from the canvas.')
    const name = match[2]
    if (name === 'index.html') {
      const template = await readFile(join(config.root, 'scripts/photo360/viewer/template.html'), 'utf8')
      res.setHeader('Content-Type', 'text/html;charset=utf-8')
      res.setHeader('X-Frame-Options', 'SAMEORIGIN')
      res.setHeader('Referrer-Policy', 'no-referrer')
      const html = template.replace("script-src 'unsafe-inline'", "script-src 'self'")
        .replace('connect-src data:', "connect-src 'self' data:").replace('img-src data:', "img-src 'self' data:")
      res.end(html + '<script type="module" src="/scripts/photo360/viewer/viewer.js"></script></body></html>')
      return
    }
    if (!Object.hasOwn(assets, name)) throw new Failure(404, 'This file is unavailable.')
    const path = join(ticket.folder, 'scene', name)
    const info = await stat(path)
    res.setHeader('Content-Type', assets[name])
    res.setHeader('Content-Length', info.size)
    await pipeline(createReadStream(path), res)
  }

  let busy = false
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (!req.url?.startsWith(prefix)) return next()
    const route = req.url.slice(prefix.length)
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Type', 'application/json')
    const abort = new AbortController()
    res.on('close', () => abort.abort())
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(35 * 60_000)])
    let acquired = false
    try {
      if (route.startsWith('view/')) return await asset(req, res, route)
      if (req.method !== 'POST' || !localOrigin(req)) throw new Failure(403, 'Open 3D walk on the local server.')
      if (route !== 'check' && route !== 'build') throw new Failure(404, 'Unknown operation.')
      const id = req.headers['x-photo360-id']
      if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Failure(400, 'Invalid photo identifier.')
      const folder = join(config.cache, id)
      const missing = remaining(folder)
      if (route === 'check') {
        res.end(JSON.stringify({ missing, configured: !!config.key, viewer: complete(folder) ? open(folder) : undefined }))
        return
      }
      // A stale quote, a missing cached file or the local-only button can
      // never silently authorize a different set of paid calls.
      if (req.headers['x-photo360-approve'] !== (missing.join(',') || 'local'))
        throw new Failure(409, 'The required steps changed. Review the walkthrough again.')
      if (missing.length && !config.key) throw new Failure(503, 'Set GEMINI_API_KEY in .env.local and restart the local app.')
      if (busy) throw new Failure(429, 'Another walkthrough is already being built.')
      busy = acquired = true
      const jpeg = await photo(req, id)
      signal.throwIfAborted()
      res.setHeader('Content-Type', 'application/x-ndjson')
      const report = (progress: string) => {
        if (!signal.aborted) res.write(JSON.stringify({ progress }) + '\n')
      }
      await buildWalk(config, folder, jpeg, missing, signal, report)
      signal.throwIfAborted()
      res.end(JSON.stringify({ viewer: open(folder) }) + '\n')
    } catch (error) {
      if (abort.signal.aborted) return
      const failure = signal.aborted ? new Failure(504, 'Walkthrough timed out. Reopen to check saved steps.')
        : error instanceof Failure ? error : new Failure(500, 'Couldn’t load the local scene. Check the native setup and free disk space.')
      if (!res.headersSent) res.statusCode = failure.status
      res.end(JSON.stringify({ error: failure.message }) + '\n')
    } finally {
      if (acquired) busy = false
    }
  }
}
