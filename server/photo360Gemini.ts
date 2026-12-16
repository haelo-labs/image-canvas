import { imageModel, ratios, type Photo } from '../src/ai/protocol.ts'
import { Failure, apiFailure } from './google.ts'
import { checkImages } from './images.ts'

export type Stage = 'instances' | 'normals' | 'world' | 'views'
export type Prediction = { stage: Stage; source: Buffer; guide?: Buffer; prompt: string; aspect: string }

const endpoint = 'https://generativelanguage.googleapis.com/v1beta/interactions'
const size = { instances: '2K', normals: '2K', world: '4K', views: '4K' } as const
// A 4K response can include processing steps and reasoning as well as the final PNG.
const replyLimit = 192 * 1024 * 1024

export function closestAspect(width: number, height: number): string {
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0))
    throw new Failure(400, 'Invalid image dimensions.')
  const difference = (ratio: string) => {
    const [x, y] = ratio.split(':').map(Number)
    return Math.abs(Math.log((width / height) * (y / x)))
  }
  return ratios.reduce((best, ratio) => difference(ratio) < difference(best) ? ratio : best)
}

function payload({ stage, source, guide, prompt, aspect }: Prediction) {
  if (!Object.hasOwn(size, stage) || !ratios.some(r => r === aspect) ||
      (stage === 'views') !== !!guide || !prompt.trim() || prompt.length > 32_000)
    throw new Failure(400, 'Check the reconstruction step and image settings.')
  if (source.length + (guide?.length ?? 0) > 15_000_000)
    throw new Failure(413, 'Use a smaller photo for 360° reconstruction.')

  const images: Photo[] = [{ mimeType: 'image/jpeg', data: source.toString('base64') }]
  if (guide) images.push({ mimeType: 'image/png', data: guide.toString('base64') })
  checkImages({ task: 'image', prompt, images })
  const body = JSON.stringify({
    model: imageModel,
    store: false,
    input: [
      ...images.map(({ mimeType, data }) => ({ type: 'image', mime_type: mimeType, data })),
      { type: 'text', text: prompt },
    ],
    generation_config: { thinking_level: 'high' },
    response_format: { type: 'image', mime_type: 'image/png', image_size: size[stage], aspect_ratio: aspect },
  })
  if (Buffer.byteLength(body) > 20_000_000)
    throw new Failure(413, 'Use a smaller photo for 360° reconstruction.')
  return body
}

async function predictionImage(response: Response) {
  const oversized = () => new Failure(502, 'The image response is too large for reconstruction.')
  const missing = () => new Failure(502, 'Gemini did not return a complete reconstruction image.')
  if (!response.body) throw missing()
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let length = 0, text = ''
  try {
    if (Number(response.headers.get('content-length')) > replyLimit) throw oversized()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > replyLimit) throw oversized()
      text += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  let result
  try { result = JSON.parse(text + decoder.decode()) } catch { throw missing() }
  if (result?.status !== 'completed' || !Array.isArray(result.steps)) throw missing()
  for (const step of result.steps) {
    if (step?.type !== 'model_output' || !Array.isArray(step.content)) continue
    for (const item of step.content) {
      if (item?.type !== 'image' || item.mime_type !== 'image/png' || typeof item.data !== 'string') continue
      const png = Buffer.from(item.data, 'base64')
      if (png.length < 45 || png.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
          png.toString('hex', png.length - 12) !== '0000000049454e44ae426082') throw missing()
      const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
      if (!width || !height || width * height > 25_000_000 || Math.max(width, height) > 16_384) throw missing()
      return png
    }
  }
  throw missing()
}

// Each stage owns one billable attempt. No retries, redirects or user-provided destinations.
export async function generatePrediction(input: Prediction, key: string, signal: AbortSignal): Promise<Buffer> {
  if (!key.trim()) throw new Failure(503, 'Configure Gemini on the local server.')
  const body = payload(input)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(420_000)])
  try {
    deadline.throwIfAborted()
    const response = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: deadline,
      headers: { 'Content-Type': 'application/json', 'Api-Revision': '2026-05-20', 'x-goog-api-key': key },
      body,
    })
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {})
      throw apiFailure(response.status)
    }
    return await predictionImage(response)
  } catch (error) {
    if (deadline.aborted) throw new Failure(signal.aborted ? 499 : 504,
      signal.aborted ? 'Reconstruction canceled.' : 'The Gemini image request timed out.')
    if (error instanceof Failure) throw error
    throw new Failure(502, 'Couldn’t reach the AI service. Check your connection.')
  }
}
