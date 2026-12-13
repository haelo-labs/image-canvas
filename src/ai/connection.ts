import { apiFailure, Failure, generateScene, layerReplyLimit, modelFor, normalize, payload } from '../../server/google.ts'
import { checkImages } from '../../server/images.ts'
import { imageModel, planner, type RequestData, type Result } from './protocol.ts'
import { measure } from '../metrics.ts'

const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/'
export const missingKey = 'Connect your Google API key to use AI. Local editing still works.'
const network = 'Couldn’t reach Google. Check your connection and API restrictions.'
const tooLarge = 'The result exceeds the editor’s memory limit. Try a smaller request.'

async function read(response: Response, max: number) {
  if (!response.body) throw new Failure(502, 'Google returned an empty response.')
  let size = 0
  const limited = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(bytes, controller) {
      size += bytes.byteLength
      if (size > max) throw new Failure(413, tooLarge)
      controller.enqueue(bytes)
    },
  }))
  return new Response(limited).json()
}

async function google(key: string, signal: AbortSignal, model: string, input?: RequestData, body?: string) {
  if (model !== planner && model !== imageModel) throw new Failure(400, 'Unsupported model.')
  signal.throwIfAborted()
  try {
    const res = await fetch(endpoint + model + (body ? ':generateContent' : ''), {
      method: body ? 'POST' : 'GET', body, signal, credentials: 'omit', cache: 'no-store',
      redirect: 'error', referrerPolicy: 'no-referrer',
      headers: { 'x-goog-api-key': key, ...(body && { 'Content-Type': 'application/json' }) },
    })
    if (!res.ok) {
      const problem = await read(res, 65536).catch(() => undefined)
      const error = problem?.error
      const reasons = Array.isArray(error?.details) ? error.details.map((d: {reason?: string}) => d?.reason) : []
      throw apiFailure(res.status, input?.task, [error?.message, ...reasons].filter(v => typeof v === 'string').join(' '))
    }
    const limit = !input ? 256 * 1024 : input.task === 'layers' ? layerReplyLimit :
      (input.task === 'upscale' ? 230 : 94) * 1024 * 1024
    const value = await read(res, limit)
    signal.throwIfAborted()
    return value
  } catch (error) {
    if (signal.aborted && signal.reason?.name === 'TimeoutError')
      throw new Failure(504, 'Google timed out. A submitted request may still be billed.')
    signal.throwIfAborted()
    if (error instanceof Failure) throw error
    if (error instanceof SyntaxError) throw new Failure(502, 'Google returned an incomplete response.')
    throw new Failure(502, network)
  }
}

function send(input: RequestData, key: string, signal: AbortSignal): Promise<Result> {
  // Build and validate synchronously before starting the optional scene depth call.
  const body = JSON.stringify(payload(input))
  if (new Blob([body]).size > 20_000_000) throw new Failure(413, 'The upload exceeds 20 MB.')
  return measure(`request.${input.task}`, signal, async () =>
    normalize(await google(key, signal, modelFor(input), input, body), input.task))
}

// One instance per page module. Never attach credentials to React state, URLs,
// documents or a shared server. Abort outstanding work on replace or pagehide.
export function createConnection() {
  let key = ''
  let lifetime = new AbortController()
  let busy = false
  let starts: number[] = []
  function disconnect() {
    key = ''
    lifetime.abort()
    lifetime = new AbortController()
    busy = false
  }
  async function connect(value: string) {
    disconnect()
    const candidate = value.trim()
    const current = lifetime
    const signal = AbortSignal.any([current.signal, AbortSignal.timeout(15_000)])
    await measure('validation', signal, async () => {
      if (!/^[\w.-]{20,256}$/.test(candidate)) throw new Failure(400, 'Enter a Gemini API key from Google AI Studio.')
      try {
        await Promise.all([planner, imageModel].map(async model => {
          const info = await google(candidate, signal, model)
          if ((info?.baseModelId !== model && info?.name !== 'models/' + model &&
              !(typeof info?.name === 'string' && info.name.startsWith('models/' + model + '-'))) ||
              (info.supportedGenerationMethods && !info.supportedGenerationMethods.includes('generateContent')))
            throw apiFailure(404)
        }))
        signal.throwIfAborted()
        key = candidate
      } catch (error) {
        if (current === lifetime && !signal.aborted) current.abort(error)
        throw error
      }
    })
  }
  async function run(input: RequestData, stop: AbortSignal) {
    if (!key) throw new Failure(401, missingKey)
    const current = lifetime
    const signal = AbortSignal.any([current.signal, stop, AbortSignal.timeout(600_000)])
    signal.throwIfAborted()
    starts = starts.filter(time => time > Date.now() - 60_000)
    if (busy || starts.length >= 30) throw new Failure(429, 'An AI request is in progress or the request limit was reached.')
    busy = true
    try {
      checkImages(input)
      starts.push(Date.now())
      const result = await (input.task === 'scene' ? generateScene(input, key, signal, send) : send(input, key, signal))
      signal.throwIfAborted()
      return result
    } finally {
      if (current === lifetime) busy = false
    }
  }
  // An accidental paste into a draft must not put a credential in recovery.
  // The key stays private to this closure.
  function redact(text: string) {
    const clean = key ? text.replaceAll(key, '[redacted]') : text
    return clean.replace(/AIza[\w-]{35}|AQ\.[\w.-]{20,}/g, '[redacted]')
  }
  return { connect, disconnect, connected: () => !!key, run, redact }
}
export const connection = createConnection()
