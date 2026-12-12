import { asURL, dimensions, draw, png } from '../document/raster.ts'
import type { Photo, RequestData, Result } from './protocol.ts'

const endpoint = '/api/canvas'
export const missingKey =
  'AI is off. Set GEMINI_API_KEY in .env.local and restart the local server. Local editing still works.'

export async function configured() {
  if (location.protocol === 'file:' || !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))
    return false
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Canvas-Status': '1' },
      body: '{}',
    })
    return res.ok && (await res.json()).configured === true
  } catch {
    return false
  }
}

async function post(data: RequestData, signal: AbortSignal) {
  signal.throwIfAborted()
  const body = JSON.stringify(data)
  if (body.length > 19_900_000)
    throw new Error('Inline requests must fit in 20 MB. Reduce the image size or remove references.')
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal,
  })
  if (!res.ok) {
    const problem = await res.json().catch(() => ({}))
    throw new Error(problem.error ?? 'The local AI server is unavailable.')
  }
  return res
}

export async function generate(data: RequestData, signal: AbortSignal): Promise<Result> {
  const response = await post(data, signal)
  return response.json()
}

export async function photo(canvas: HTMLCanvasElement | ImageBitmap, edge = 2048, compact = false): Promise<Photo> {
  const k = Math.min(1, edge / Math.max(canvas.width, canvas.height))
  const source =
    k === 1 && canvas instanceof HTMLCanvasElement
      ? canvas
      : draw(canvas, {
          width: Math.max(1, Math.round(canvas.width * k)),
          height: Math.max(1, Math.round(canvas.height * k)),
        }).canvas
  const preview =
    compact && (await new Promise<Blob | null>((resolve) => source.toBlob(resolve, 'image/webp', 0.94)))
  const blob = preview || (await png(source))
  const url = await asURL(blob)
  return { data: url.split(',')[1], mimeType: blob.type === 'image/webp' ? 'image/webp' : 'image/png' }
}

export function needsStep(w: number, h: number) {
  return w * h <= 2_100_000 && Math.max(w, h) < 4096
}

export async function upscale(
  canvas: HTMLCanvasElement,
  size: '2K' | '4K' | '8K',
  signal: AbortSignal,
  status: (s: string) => void,
) {
  const { width: w, height: h } = canvas
  if (Math.min(w, h) < 16 || Math.max(w / h, h / w) > 8)
    throw new Error('Upscaling needs at least 16 px on both sides and an aspect ratio between 1:8 and 8:1.')
  const step = size === '8K' && needsStep(w, h)
  status(step ? 'Upscaling to 2K first…' : 'Upscaling to ' + size + '…')
  let image = await photo(canvas, 8192)
  async function send(size: '2K' | '4K' | '8K') {
    const response = await post({ task: 'upscale', prompt: '', images: [image], size }, signal)
    if (!['image/png', 'image/jpeg'].includes(response.headers.get('Content-Type') ?? ''))
      throw new Error('Expected an upscaled image.')
    return response.blob()
  }
  if (step) {
    const intermediate = await send('2K')
    const { width, height } = dimensions(new Uint8Array(await intermediate.slice(0, 4 * 1024 * 1024).arrayBuffer()))
    if (needsStep(width, height))
      throw new Error('The intermediate image is too small for 8K. Start from a larger document.')
    image = {
      mimeType: intermediate.type === 'image/jpeg' ? 'image/jpeg' : 'image/png',
      data: (await asURL(intermediate)).split(',')[1],
    }
    status('Upscaling to 8K…')
  }
  return send(size)
}
