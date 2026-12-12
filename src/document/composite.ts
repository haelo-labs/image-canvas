import { paintable, type ImageDocument, type Layer, type Rect } from './model.ts'

function surface(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Unable to allocate the canvas.')
  return ctx
}

/** Composite once in document pixels, then scale the result as one image. */
export function flatten(doc: ImageDocument, target?: HTMLCanvasElement, dirty?: Rect) {
  const ctx = target?.getContext('2d') ?? surface(doc.width, doc.height)
  ctx.save()
  if (dirty) {
    ctx.beginPath()
    ctx.rect(dirty.x, dirty.y, dirty.width, dirty.height)
    ctx.clip()
  }
  ctx.clearRect(0, 0, doc.width, doc.height)
  for (const layer of doc.layers) {
    if (!paintable(layer)) continue
    ctx.globalAlpha = layer.opacity
    ctx.drawImage(layer.image, layer.x, layer.y)
  }
  ctx.restore()
  return ctx.canvas
}

export interface Texture extends Rect {
  layer: Layer
  canvas: HTMLCanvasElement
  alpha: Uint8Array
}

// Most moves reuse the existing cropped bitmap and mask. At the document
// edge, recrop from the source on release so moving back restores lost pixels.
export function shiftedTexture(current: Texture, layer: Layer, doc: ImageDocument) {
  const inside = (r: Rect) => r.x >= 0 && r.y >= 0 &&
    r.x + r.width <= doc.width && r.y + r.height <= doc.height
  if (!inside(current.layer) || !inside(layer)) return texture(layer, doc)
  return {
    ...current, layer,
    x: current.x + layer.x - current.layer.x,
    y: current.y + layer.y - current.layer.y,
  }
}

/** Clip to document, then remove transparent gutters without touching the actual layer. */
export function texture(layer: Layer, doc: ImageDocument): Texture | null {
  if (!paintable(layer)) return null
  const x = Math.max(0, layer.x), y = Math.max(0, layer.y)
  const w = Math.min(doc.width, layer.x + layer.width) - x
  const h = Math.min(doc.height, layer.y + layer.height) - y
  if (w <= 0 || h <= 0) return null
  const ctx = surface(w, h)
  ctx.drawImage(layer.image, layer.x - x, layer.y - y)
  const pixels = ctx.getImageData(0, 0, w, h).data
  let left = w, right = -1, top = h, bottom = -1
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      if (!pixels[(j * w + i) * 4 + 3]) continue
      left = Math.min(left, i)
      right = Math.max(right, i)
      top = Math.min(top, j)
      bottom = j
    }
  }
  if (right < 0) return null
  const width = right - left + 1, height = bottom - top + 1
  const alpha = new Uint8Array(width * height)
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) alpha[j * width + i] = pixels[((j + top) * w + i + left) * 4 + 3]
  }
  if (width !== w || height !== h) {
    ctx.canvas.width = width
    ctx.canvas.height = height
    ctx.drawImage(layer.image, layer.x - x - left, layer.y - y - top)
  }
  return { layer, canvas: ctx.canvas, x: x + left, y: y + top, width, height, alpha }
}
