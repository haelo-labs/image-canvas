import { asURL, bytes, decode, dimensions, draw, png } from '../document/raster.ts'
import type { Asset, Photo, RequestData } from './protocol.ts'

import { connection } from './connection.ts'
export { missingKey } from './connection.ts'

const endpoint = '/api/canvas'
let local = false
export function localServer() { return local }
export async function configured() {
  if (!import.meta.env?.DEV || !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))
    return connection.connected()
  try {
    const res = await fetch(endpoint, {
      method: 'POST', cache: 'no-store', redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'X-Canvas-Status': '1' },
      body: '{}',
    })
    local = res.ok && (await res.json()).configured === true
  } catch { local = false }
  return local || connection.connected()
}

// Compact the copies used for separation before the first billable request.
// Never resize the document, a strict mask or the source used for upscaling.
async function requestBody(data: RequestData, signal: AbortSignal) {
  const limit = 19_900_000
  let images = data.images
  for (let attempt = 0; attempt <= 3; attempt++) {
    signal.throwIfAborted()
    const body = JSON.stringify({ ...data, images })
    const length = new Blob([body]).size
    if (length <= limit) return { ...data, images }
    if ((data.task !== 'layers' && data.task !== 'plan') || attempt === 3) break
    const scale = 0.85 * Math.sqrt(limit / length)
    const smaller: Photo[] = []
    for (const image of images) {
      signal.throwIfAborted()
      const bitmap = await decode(new Blob([bytes(image.data)], { type: image.mimeType }))
      try {
        const edge = Math.max(bitmap.width, bitmap.height)
        smaller.push(await photo(bitmap, Math.max(1, Math.floor(edge * scale)), true))
      } finally {
        bitmap.close()
      }
    }
    images = smaller
  }
  throw new Error('The upload exceeds 20 MB. Remove a reference or use a smaller source.')
}

async function post(data: RequestData, signal: AbortSignal) {
  const body = JSON.stringify(data)
  signal.throwIfAborted()
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body, cache: 'no-store', redirect: 'error',
    signal,
  })
  if (!res.ok) {
    const problem = await res.json().catch(() => ({}))
    throw new Error(problem.error ?? 'The local AI server is unavailable.')
  }
  return res
}

export async function generate(data: RequestData, signal: AbortSignal): Promise<{ text: string; assets: (Asset | Blob)[] }> {
  const prepared = await requestBody(data, signal)
  if (!local) return connection.run(prepared, signal)
  const response = await post(prepared, signal)
  if (data.task === 'layers' && response.headers.get('content-type')?.startsWith('multipart/form-data')) {
    const parts = await response.formData()
    const assets = parts.getAll('layer')
    if (assets.length < 2 || !assets.every(part => part instanceof Blob && part.size > 0))
      throw new Error('The layer download was incomplete.')
    return { text: String(parts.get('text') ?? ''), assets: assets as File[] }
  }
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
    const input = await requestBody({ task: 'upscale', prompt: '', images: [image], size }, signal)
    if (!local) {
      const { assets: [asset] } = await connection.run(input, signal)
      const file = bytes(asset.data)
      if (file.length < 33 || (asset.mimeType === 'image/png'
        ? file[0] !== 137 || String.fromCharCode(...file.subarray(-8, -4)) !== 'IEND'
        : file[0] !== 255 || file[1] !== 216 || file.at(-2) !== 255 || file.at(-1) !== 217))
        throw new Error('Incomplete upscaled image.')
      return new Blob([file], { type: asset.mimeType })
    }
    const response = await post(input, signal)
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
