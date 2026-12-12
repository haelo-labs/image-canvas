import { artwork } from './lighting.ts'
import { paint } from './shadow.ts'
import { paintable, type ImageDocument, type Layer, type Rect, type Size } from './model.ts'

export function surface(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Unable to allocate the canvas.')
  return ctx
}

// Use the same coverage for the progress overlay and the model. A higher
// layer removes only the part of a lower layer that it actually covers.
export function layerMask(doc: ImageDocument, ids: string[], size?: Size) {
  const scale = Math.min(1, 1536 / Math.max(doc.width, doc.height))
  const ctx = surface(size?.width ?? Math.max(1, Math.round(doc.width * scale)),
    size?.height ?? Math.max(1, Math.round(doc.height * scale)))
  ctx.scale(ctx.canvas.width / doc.width, ctx.canvas.height / doc.height)
  for (const layer of doc.layers) {
    if (!paintable(layer)) continue
    ctx.globalCompositeOperation = ids.includes(layer.id) ? 'source-over' : 'destination-out'
    ctx.globalAlpha = layer.opacity
    ctx.drawImage(layer.image, layer.x, layer.y, layer.width, layer.height)
  }
  return ctx.canvas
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
    paint(ctx, layer, doc)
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
  if (layer.light !== current.layer.light || layer.width !== current.layer.width || layer.height !== current.layer.height ||
      !inside(current.layer) || !inside(layer)) return texture(layer, doc)
  return {
    ...current, layer,
    x: current.x + layer.x - current.layer.x,
    y: current.y + layer.y - current.layer.y,
  }
}

export function alphaBounds(pixels: Uint8ClampedArray, w: number, h: number): Rect | null {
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
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

/** Read the unscaled artwork's transparent margins once. Only imports that
 * start across the document edge need a separate scan of the full bitmap. */
export function sourceCrop(t: Texture, doc: ImageDocument): Rect {
  const { layer } = t
  const { width, height } = layer.image
  if (layer.x >= 0 && layer.y >= 0 && layer.x + layer.width <= doc.width && layer.y + layer.height <= doc.height &&
      width <= layer.width && height <= layer.height) {
    return {
      x: (t.x - layer.x) / layer.width, y: (t.y - layer.y) / layer.height,
      width: t.width / layer.width, height: t.height / layer.height,
    }
  }
  const ctx = surface(width, height)
  ctx.drawImage(layer.image, 0, 0)
  const box = alphaBounds(ctx.getImageData(0, 0, width, height).data, width, height)
  ctx.canvas.width = 0
  if (!box) return { x: 0, y: 0, width: 1, height: 1 }
  return { x: box.x / width, y: box.y / height, width: box.width / width, height: box.height / height }
}

/** Clip to document, then remove transparent gutters without touching the actual layer. */
export function texture(layer: Layer, doc: ImageDocument): Texture | null {
  if (!paintable(layer)) return null
  const x = Math.max(0, layer.x), y = Math.max(0, layer.y)
  const visibleWidth = Math.min(doc.width, layer.x + layer.width) - x
  const visibleHeight = Math.min(doc.height, layer.y + layer.height) - y
  if (visibleWidth <= 0 || visibleHeight <= 0) return null
  // Keep the plane and its mask at most as large as the source bitmap. A 1K
  // plate on a 24 MP photo still covers the full document in canvas coordinates.
  const w = Math.min(visibleWidth, Math.ceil(visibleWidth * layer.image.width / layer.width))
  const h = Math.min(visibleHeight, Math.ceil(visibleHeight * layer.image.height / layer.height))
  const sx = visibleWidth / w, sy = visibleHeight / h
  const ctx = surface(w, h)
  const render = (left: number, top: number) => {
    ctx.setTransform(1 / sx, 0, 0, 1 / sy, -left, -top)
    ctx.drawImage(artwork(layer), layer.x - x, layer.y - y, layer.width, layer.height)
  }
  render(0, 0)
  const pixels = ctx.getImageData(0, 0, w, h).data
  const bounds = alphaBounds(pixels, w, h)
  if (!bounds) return null
  const { x: left, y: top, width, height } = bounds
  const alpha = new Uint8Array(width * height)
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) alpha[j * width + i] = pixels[((j + top) * w + i + left) * 4 + 3]
  }
  if (width !== w || height !== h) {
    ctx.canvas.width = width
    ctx.canvas.height = height
    render(left, top)
  }
  return { layer, canvas: ctx.canvas, x: x + left * sx, y: y + top * sy, width: width * sx, height: height * sy, alpha }
}
