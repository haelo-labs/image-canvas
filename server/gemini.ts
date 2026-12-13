import { request } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { StringDecoder } from 'node:string_decoder'
import { Writable } from 'node:stream'
import { MAX_TOTAL_PIXELS } from '../src/document/manifest.ts'
import { maxSceneChars, sceneSchema } from '../src/spatial/observations.ts'
import { depthPrompt } from '../src/spatial/palette.ts'
import {
  imageModel,
  planner,
  planSchema,
  spatialPlanSchema,
  ratios,
  tasks,
  type Asset,
  type Photo,
  type RequestData,
  type Result,
} from '../src/ai/protocol.ts'

const MiB = 1024 * 1024
const badInput = 'Check the request, images and resolution.'
class Failure extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function validImage(image: Photo) {
  return (
    image &&
    ['image/png', 'image/jpeg', 'image/webp'].includes(image.mimeType) &&
    typeof image.data === 'string' &&
    image.data.length > 0 &&
    !/[^a-zA-Z0-9+/=]/.test(image.data)
  )
}

function schemaFor(task: RequestData['task']) {
  if (task === 'plan') return planSchema
  if (task === 'scene') return sceneSchema
  if (task === 'spatialPlan') return spatialPlanSchema
}

export function modelFor({ task }: RequestData) {
  return schemaFor(task) ? planner : imageModel
}

// Build a fresh request. The client cannot supply a model, endpoint, remote URI, tool or arbitrary configuration.
export function payload(input: RequestData) {
  const { task, images, prompt, size = '1K', ratio } = input ?? {}
  const upscale = task === 'upscale'
  const mask = task === 'mask'
  if (
    !tasks.includes(task) ||
    !Array.isArray(images) ||
    images.length > 14 ||
    !images.every(validImage) ||
    typeof prompt !== 'string' ||
    prompt.length > 32000 ||
    (!upscale && !prompt.trim()) ||
    (ratio !== undefined && !ratios.includes(ratio)) ||
    !['1K', '2K', '4K', '8K'].includes(size) ||
    (size === '8K' && !upscale) ||
    (task === 'scene' && (images.length !== 1 || ratio || input.size)) ||
    (task === 'spatialPlan' && (images.length !== 3 || ratio || input.size)) ||
    (task === 'reframe' && images.length === 0) ||
    (upscale && (images.length !== 1 || prompt || ratio || size === '1K')) ||
    (mask && (images.length < 2 || images[1].mimeType !== 'image/png' || ratio)) ||
    (['mask', 'layers', 'svg'].includes(task) && size === '4K')
  )
    throw new Failure(400, badInput)

  const parts: object[] = images.map(({ mimeType, data }, i) => ({
    inlineData: { mimeType, data },
    ...(mask && i < 2 && { imageMetadata: { referenceType: i ? 'MASK' : 'BASE_IMAGE' } }),
  }))
  if (!upscale) parts.push({ text: prompt })
  const schema = schemaFor(task)
  const generationConfig = schema
    ? {
        thinkingConfig: { thinkingLevel: task === 'scene' ? 'MEDIUM' : 'LOW' },
        responseMimeType: 'application/json',
        responseJsonSchema: schema,
      }
    : {
        responseModalities: upscale ? ['IMAGE'] : ['TEXT', 'IMAGE'],
        ...(!upscale && {
          thinkingConfig: { thinkingLevel: 'HIGH', includeThoughts: false },
        }),
        imageConfig: {
          ...(!mask && { imageSize: size }),
          ...(ratio && { aspectRatio: ratio }),
          ...(upscale && { task: 'UPSCALE' }),
          ...(task === 'svg' && { task: 'SVG_LAYERING' }),
          ...(task === 'transparent' && { background: 'TRANSPARENT' }),
          // Developer API uses the default encoder (JPEG or PNG for opaque
          // plates, PNG for transparency). Cloud's imageOutputOptions isn't
          // a field of the Developer API ImageConfig.
        },
      }
  return { contents: [{ role: 'user', parts }], generationConfig }
}

interface Reply {
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; totalTokenCount?: number }
  promptFeedback?: { blockReason?: string }
  candidates?: {
    finishReason?: string
    content?: { parts?: { thought?: boolean; text?: string; inlineData?: Asset }[] }
  }[]
}
export function normalize(data: Reply, task: RequestData['task']): Result {
  const c = data?.candidates?.[0]
  const reason = c?.finishReason ?? ''
  if (data?.promptFeedback?.blockReason || /SAFETY|PROHIBITED|RECITATION|BLOCKLIST|SPII|IMAGE_OTHER/.test(reason))
    throw new Failure(422, 'The AI service declined this request. Try a different image or instruction.')
  if (task === 'scene' && reason === 'MAX_TOKENS')
    throw new Failure(502, 'The scene analysis reached its output limit before finishing. Your picture is unchanged.')
  if (reason !== 'STOP' || !Array.isArray(c?.content?.parts))
    throw new Failure(502, 'The result was incomplete. Try a smaller request.')
  const assets: Asset[] = []
  let text = ''
  for (const part of c.content.parts) {
    if (part.thought) continue
    if (typeof part.text === 'string') text += part.text
    if (!part.inlineData) continue
    const { mimeType, data } = part.inlineData
    if (
      !['image/png', 'image/jpeg', 'image/svg+xml'].includes(mimeType) ||
      typeof data !== 'string' ||
      !data.length
    )
      throw new Failure(502, 'The result used an unsupported image format.')
    if ((task === 'svg') === (mimeType === 'image/svg+xml')) assets.push({ mimeType, data })
  }
  if (task === 'svg' && !assets.length)
    throw new Failure(422, 'No editable SVG was returned. Try a simpler layout with live text.')
  if (task === 'layers' && assets.length < 2)
    throw new Failure(422, 'Separate background and foreground images were missing. Try naming the objects.')
  const structured = schemaFor(task)
  if (structured ? !text.trim() || assets.length > 0 : task === 'layers' ? assets.length > 48 : assets.length !== 1)
    throw new Failure(502, 'Unexpected number of outputs. Try a single composition.')
  if (task === 'scene' && text.length > maxSceneChars)
    throw new Failure(502, 'The scene analysis was too large. Your picture is unchanged.')
  return { assets, text: task === 'scene' ? text : text.slice(0, 16000) }
}

export function apiFailure(status: number, task?: RequestData['task'], detail = '') {
  const scene = task === 'scene'
  if (status === 400) {
    if (/api[ _-]?key.{0,30}(invalid|expired|not valid|missing)|invalid api key/i.test(detail))
      return new Failure(status, 'The API key is invalid or expired. Check the key in .env.local.')
    if (/schema|too many states|constraint.*complex/i.test(detail))
      return new Failure(
        status,
        scene
          ? 'The 3D scene format was rejected. Your picture is unchanged.'
          : 'The AI service rejected the requested response format.',
      )
    if (/mime[ _-]?type|image format|decode.*image|image.*decode/i.test(detail))
      return new Failure(status, 'The image could not be decoded. Try a PNG or JPEG copy.')
    if (/image dimensions|aspect ratio|image size|resolution limit/i.test(detail))
      return new Failure(status, 'The image dimensions are unsupported for this edit.')
  }
  const messages: Record<number, string> = {
    400: scene
      ? 'The scene analysis request was rejected. Your picture is unchanged.'
      : 'The AI service rejected this request.',
    401: 'Authentication failed. Check the API key in .env.local.',
    403: 'Access denied. Check your API key and project permissions.',
    404: 'The requested AI model is unavailable for this project.',
    429: 'Request quota reached. Wait a little and try again.',
  }
  return new Failure(status, messages[status] ?? 'The AI service is unavailable. Try again later.')
}

// A stack of PNGs plus base64 and model metadata can exceed the old
// single-image ceiling. Preserve the independent 20 MB upstream input limit.
const layerReplyLimit = Math.ceil(MAX_TOTAL_PIXELS * 4 * 4 / 3) + 48 * MiB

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
    const prefix = schemaFor(task) ? 'CANVAS_NEON' : 'CANVAS_IMAGE'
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

// One editor job, two independent model requests. generate validates the
// scene input synchronously before the optional map can be requested.
export async function generateScene(input: RequestData, key: string, signal: AbortSignal, send = generate) {
  signal.throwIfAborted()
  const stop = new AbortController()
  const deadline = AbortSignal.timeout(90_000)
  const job = AbortSignal.any([signal, stop.signal, deadline])
  const mapSignal = AbortSignal.any([job, AbortSignal.timeout(60_000)])
  try {
    const began = performance.now()
    const timing = (stage: string) => {
      if (process.env.NODE_ENV === 'development') console.debug('[spatial ms]',stage,Math.round(performance.now()-began))
    }
    const layout = send(input, key, job).finally(() => timing('layout'))
    const depth = async () => {
      try {
        const result = await send({ task: 'image', prompt: depthPrompt, images: input.images, size: '1K' }, key, mapSignal)
        return result.assets
      } catch {
        // A missing depth image can still leave a complete editable scene.
        return []
      } finally { timing('depth') }
    }
    const [scene, assets] = await Promise.all([layout, depth()])
    job.throwIfAborted()
    return { text: scene.text, assets }
  } catch (error) {
    if (deadline.aborted) throw new Failure(504, 'Scene analysis timed out. Your picture is unchanged.')
    throw error
  } finally {
    stop.abort()
  }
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
      running = acquired = true
      const input: RequestData = await read(req, 20_000_000, 'The upload exceeds 20 MB. Remove a reference.')
      const result = input?.task === 'scene' ? await generateScene(input, key, signal) : await generate(input, key, signal)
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
