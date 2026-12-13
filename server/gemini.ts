import { request } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { StringDecoder } from 'node:string_decoder'
import { Writable } from 'node:stream'
import type { RequestData, Result } from '../src/ai/protocol.ts'
import { Failure, apiFailure, generateScene, layerReplyLimit, modelFor, normalize, payload } from './google.ts'
import { checkImages } from './images.ts'
export { apiFailure, generateScene, modelFor, normalize, payload } from './google.ts'

const MiB = 1024 * 1024
async function read(stream: AsyncIterable<Buffer>, limit: number, tooLarge: string) {
  let total = 0
  let text = ''
  const decoder = new StringDecoder('utf8')
  for await (const chunk of stream) {
    total += chunk.length
    if (total > limit) throw new Failure(413, tooLarge)
    text += decoder.write(chunk)
  }
  try {
    return JSON.parse(text + decoder.end())
  } catch {
    throw new Failure(400, 'Could not read the request or model response.')
  }
}

export async function readReply(stream: AsyncIterable<Buffer>, task: RequestData['task']) {
  const layers = task === 'layers'
  const limit = layers ? layerReplyLimit : (task === 'upscale' ? 230 : 94) * MiB
  const reason = layers
    ? 'The returned layers are too large to load. Try isolating one subject.'
    : 'The returned image is too large for this editor.'
  const response = await read(stream, limit, reason)
  if (process.env.NODE_ENV === 'development' && response?.usageMetadata) {
    const { promptTokenCount, candidatesTokenCount, thoughtsTokenCount, totalTokenCount } = response.usageMetadata
    const count = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0 ? Number(n) : undefined
    const input = count(promptTokenCount), output = count(candidatesTokenCount), thinking = count(thoughtsTokenCount)
    const prefix = ['plan', 'scene', 'spatialPlan', 'layoutReview', 'renderReview'].includes(task) ? 'CANVAS_NEON' : 'CANVAS_IMAGE'
    const rates = ['_INPUT_PER_M', '_OUTPUT_PER_M'].map(suffix => Number(process.env[prefix + suffix]))
    const estimate = input !== undefined && output !== undefined && rates.every(n => Number.isFinite(n) && n >= 0)
      ? (rates[0]*input + rates[1]*(output + (thinking ?? 0))) / 1e6 : undefined
    console.debug('[canvas usage]', {task,input,output,thinking,total:count(totalTokenCount),estimate})
  }
  return normalize(response, task)
}

// Only classify a small error body. Never pass upstream text, identifiers,
// request data or credentials through to the browser.
export async function rejectedInput(stream: AsyncIterable<Buffer>, task: RequestData['task']) {
  const body = await read(stream, 64 * 1024, 'Error body too large').catch(() => null)
  const detail = body?.error
  const reasons = Array.isArray(detail?.details)
    ? detail.details.map((item: { reason?: string }) => item?.reason).filter((value: unknown) => typeof value === 'string')
    : []
  if (typeof detail?.message === 'string') reasons.push(detail.message)
  return apiFailure(400, task, reasons.join(' '))
}

// Use native binary files on the loopback connection. Avoid stringifying the
// entire stack again and making the browser parse and decode a huge JSON copy.
export function layerResponse(result: Result) {
  const form = new FormData()
  form.set('text', result.text)
  for (const { data, mimeType } of result.assets) {
    form.append('layer', new Blob([Buffer.from(data, 'base64')], { type: mimeType }), 'layer')
  }
  return new Response(form)
}

function generate(input: RequestData, key: string, signal: AbortSignal) {
  const body = JSON.stringify(payload(input))
  if (Buffer.byteLength(body) > 20_000_000)
    throw new Failure(413, 'The upload exceeds 20 MB. Use smaller images or fewer references.')
  const model = modelFor(input)
  return new Promise<Result>((resolve, reject) => {
    const req = request(
      {
        hostname: 'generativelanguage.googleapis.com',
        path: '/v1beta/models/' + model + ':generateContent',
        method: 'POST',
        headers: {
          'x-goog-api-key': key,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        },
        signal,
      },
      (response) => {
        if (response.statusCode === 400) {
          void rejectedInput(response, input.task).then(reject, reject)
          return
        }
        if (response.statusCode !== 200) {
          response.destroy()
          return reject(apiFailure(response.statusCode || 502, input.task))
        }
        readReply(response, input.task).then(resolve, reject)
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

export function localOrigin(req: Pick<IncomingMessage, 'headers' | 'socket'>) {
  const { host, origin } = req.headers
  return (
    !!host &&
    /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host) &&
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') &&
    origin === 'http://' + host
  )
}

export function api(key?: string) {
  let running = false
  let nextWindow = 0, count = 0
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if (req.url !== '/api/canvas') return next()
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'application/json')
    const abort = new AbortController()
    res.on('close', () => abort.abort())
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(600_000)])
    let acquired = false
    try {
      if (req.method !== 'POST' || !localOrigin(req) || req.headers['content-type'] !== 'application/json')
        throw new Failure(403, 'AI is available only on the local server.')
      if (req.headers['x-canvas-status'] === '1') return res.end(JSON.stringify({ configured: !!key }))
      if (!key) throw new Failure(503, 'Add your API key to .env.local and restart the local server.')
      if (running) throw new Failure(429, 'An image request is already in progress.')
      if (Date.now() >= nextWindow) { nextWindow = Date.now() + 60_000; count = 0 }
      if (++count > 30) throw new Failure(429, 'Too many requests. Wait a minute.')
      running = acquired = true
      const input: RequestData = await read(req, 20_000_000, 'The upload exceeds 20 MB. Remove a reference.')
      checkImages(input)
      const result = input?.task === 'scene' ? await generateScene(input, key, signal, generate) : await generate(input, key, signal)
      if (input.task === 'layers') {
        const reply = layerResponse(result)
        res.setHeader('Content-Type', reply.headers.get('Content-Type')!)
        await reply.body!.pipeTo(Writable.toWeb(res), { signal })
      } else if (input.task === 'upscale') {
        const { mimeType, data } = result.assets[0]
        const file = Buffer.from(data, 'base64')
        if (
          file.length < 33 ||
          (mimeType === 'image/png'
            ? file.readUInt32BE() !== 0x89504e47 ||
              file.toString('ascii', 12, 16) !== 'IHDR' ||
              file.readUInt32BE(file.length - 8) !== 0x49454e44
            : file.readUInt16BE() !== 0xffd8 || file.readUInt16BE(file.length - 2) !== 0xffd9)
        )
          throw new Failure(502, 'Incomplete upscaled image.')
        res.setHeader('Content-Type', mimeType)
        res.end(file)
      } else res.end(JSON.stringify(result))
    } catch (e) {
      if (abort.signal.aborted || res.headersSent) return
      res.statusCode = e instanceof Failure ? e.status : 502
      res.end(
        JSON.stringify({
          error: signal.aborted
            ? 'The request timed out. Try a smaller edit.'
            : e instanceof Failure
              ? e.message
              : 'Couldn’t reach the AI service. Check your connection.',
        }),
      )
    } finally {
      if (acquired) running = false
    }
  }
}
