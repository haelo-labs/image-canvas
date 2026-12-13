import { MAX_TOTAL_PIXELS } from '../src/document/manifest.ts'
import { maxSceneChars, sceneSchema } from '../src/spatial/observations.ts'
import { depthPrompt } from '../src/spatial/palette.ts'
import { dimensions } from '../src/document/raster.ts'
import {
  imageModel,
  planner,
  planSchema,
  layoutReviewSchema,
  renderReviewSchema,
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
export class Failure extends Error {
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
  if (task === 'layoutReview') return layoutReviewSchema
  if (task === 'renderReview') return renderReviewSchema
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
    (input.highReasoning !== undefined && (typeof input.highReasoning !== 'boolean' || !['scene', 'spatialPlan'].includes(task))) ||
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
    (task === 'layoutReview' && (images.length < 2 || images.length > 6 || ratio || input.size)) ||
    (task === 'renderReview' && (images.length < 3 || images.length > 7 || ratio || input.size)) ||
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
        thinkingConfig: { thinkingLevel: input.highReasoning || task === 'layoutReview' ? 'HIGH'
          : task === 'scene' || task === 'renderReview' ? 'MEDIUM' : 'LOW' },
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
  if (/billing|payment required|paid tier/i.test(detail))
    return new Failure(status, 'Check billing on your Google project.')
  const scene = task === 'scene'
  if (status === 400) {
    if (/api[ _-]?key.{0,30}(invalid|expired|not valid|missing)|invalid api key/i.test(detail))
      return new Failure(status, 'The API key is invalid or expired. Use the key icon to replace it.')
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
    401: 'Authentication failed. Use the key icon to check your API key.',
    403: 'Access denied. Check your API key and project permissions.',
    404: 'The requested AI model is unavailable for this project.',
    429: 'Request quota reached. Wait a little and try again.',
  }
  return new Failure(status, messages[status] ?? 'The AI service is unavailable. Try again later.')
}

// A stack of PNGs plus base64 and model metadata can exceed the old
// single-image ceiling. Preserve the independent 20 MB editor input limit.
export const layerReplyLimit = Math.ceil(MAX_TOTAL_PIXELS * 4 * 4 / 3) + 48 * MiB

// Keep a registered map for standard sources. Never approximate a panorama with
// the nearest supported crop. An unreadable header has no usable ratio prior.
export function depthRatio(input: Photo) {
  try {
    const header = atob(input.data.slice(0, 256 * 1024))
    const { width, height } = dimensions(Uint8Array.from(header, s => s.charCodeAt(0)))
    return ratios.find(ratio => {
      const [x, y] = ratio.split(':').map(Number)
      return Math.abs(width / height * y / x - 1) < 0.005
    })
  } catch { return undefined }
}

// One editor job, two independent model requests. generate validates the
// scene input synchronously before the optional map can be requested.
export async function generateScene(
  input: RequestData, key: string, signal: AbortSignal,
  send: (input: RequestData, key: string, signal: AbortSignal) => Promise<Result>,
) {
  signal.throwIfAborted()
  const stop = new AbortController()
  // The detailed pass can take longer than the ordinary scene budget.
  // It is still a single request and obeys the user's cancellation signal.
  const deadline = AbortSignal.timeout(input.highReasoning ? 240_000 : 90_000)
  const job = AbortSignal.any([signal, stop.signal, deadline])
  const mapSignal = AbortSignal.any([job, AbortSignal.timeout(60_000)])
  try {
    const layout = send(input, key, job)
    const depth = async () => {
      try {
        const ratio = depthRatio(input.images[0])
        const result = await send({ task: 'image', prompt: depthPrompt, images: input.images, size: '1K', ...(ratio && {ratio}) }, key, mapSignal)
        return result.assets
      } catch {
        // A missing depth image can still leave a complete editable scene.
        return []
      }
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
