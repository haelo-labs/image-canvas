import { paintable, type ImageDocument, type Layer, type Rect } from './model.ts'

// RGB above and below the subject. Keep the original reading across moves,
// so a round trip restores the source rather than accumulating color casts.
type Ambient = [number, number, number, number, number, number]
export type Lighting = { reference: Ambient; current: Ambient }

export function readLighting(value: unknown): Lighting | undefined {
  if (value === undefined) return
  const { reference, current } = (value ?? {}) as Lighting
  for (const rgb of [reference, current]) {
    if (!Array.isArray(rgb) || rgb.length !== 6 ||
        !rgb.every(n => Number.isInteger(n) && n >= 0 && n <= 255))
      throw new Error('Invalid layer lighting.')
  }
  return { reference, current }
}

const cache = new WeakMap<ImageBitmap, { light: Lighting; canvas: HTMLCanvasElement }>()

// Composite a bounded directional tint over the original pixels. Source-atop
// keeps the exact alpha, including thin rigging, reflections and soft edges.
export function artwork(layer: Layer): ImageBitmap | HTMLCanvasElement {
  const { image, light } = layer
  if (!light) return image
  const cached = cache.get(image)
  if (cached?.light === light) return cached.canvas
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return image
  ctx.drawImage(image, 0, 0)
  const tint = ctx.createLinearGradient(0, 0, 0, canvas.height)
  for (const start of [0, 3]) {
    const delta = [0, 1, 2].map(i => light.current[start + i] - light.reference[start + i])
    const strength = Math.max(...delta.map(Math.abs))
    const rgb = delta.map(d => Math.round(127.5 + 127.5 * d / (strength || 1)))
    tint.addColorStop(start / 3, `rgba(${rgb.join(',')},${Math.min(0.18, strength / 800)})`)
  }
  ctx.globalCompositeOperation = 'source-atop'
  ctx.fillStyle = tint
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  cache.set(image, { light, canvas })
  return canvas
}

// Only sample visible surfaces behind the object, excluding its own pixels
// and occluders. The sample grid is independent of the document resolution.
function ambient(doc: ImageDocument, subject: Layer, area: Rect): Ambient | undefined {
  const size = 24
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx || !area.width || !area.height) return
  const left = Math.max(0, area.x), top = Math.max(0, area.y)
  const w = Math.min(doc.width, area.x + area.width) - left
  const h = Math.min(doc.height, area.y + area.height) - top
  if (w <= 0 || h <= 0) return
  for (const layer of doc.layers) {
    if (layer === subject) break
    if (!paintable(layer) || layer.x >= left + w || layer.y >= top + h ||
        layer.x + layer.width <= left || layer.y + layer.height <= top) continue
    ctx.globalAlpha = layer.opacity
    ctx.drawImage(artwork(layer), (layer.x - left) * size / w, (layer.y - top) * size / h,
      layer.width * size / w, layer.height * size / h)
  }
  const pixels = ctx.getImageData(0, 0, size, size).data
  const colors: Ambient = [0, 0, 0, 0, 0, 0]
  for (const half of [0, 1]) {
    let weight = 0
    const start = half * pixels.length / 2
    for (let i = start; i < start + pixels.length / 2; i += 4) {
      const alpha = pixels[i + 3] / 255
      weight += alpha
      for (let c = 0; c < 3; c++) colors[half * 3 + c] += pixels[i + c] * alpha
    }
    if (weight < size * size / 8) return
    for (let c = 0; c < 3; c++) colors[half * 3 + c] = Math.round(colors[half * 3 + c] / weight)
  }
  return colors
}

export function meaningful(previous: ImageDocument, current: ImageDocument, id: string) {
  const a = previous.layers.find((l) => l.id === id),
    b = current.layers.find((l) => l.id === id)
  if (!a || !b || b.svg || !paintable(b) || current.layers.length < 2) return false
  return (
    previous.layers.indexOf(a) !== current.layers.indexOf(b) ||
    Math.hypot(a.x - b.x, a.y - b.y) >= Math.max(4, Math.min(current.width, current.height) * 0.006) ||
    Math.max(Math.abs(a.width - b.width) / a.width, Math.abs(a.height - b.height) / a.height) >= 0.02
  )
}

export function matchLighting(previous: ImageDocument, next: ImageDocument, id: string, bounds: (l: Layer) => Rect) {
  const a = previous.layers.find(l => l.id === id)
  const b = next.layers.find(l => l.id === id)
  if (!a || !b || !b.image.width || a.image !== b.image || next.layers.indexOf(b) === 0 ||
      !meaningful(previous, next, id)) return next
  const reference = a.light?.reference ?? ambient(previous, a, bounds(a))
  if (!reference) return next
  const current = ambient(next, b, bounds(b))
  if (!current) return next
  const light = current.some((v, i) => Math.abs(v - reference[i]) >= 5) ? { reference, current } : undefined
  if (!light && !a.light) return next
  return { ...next, layers: next.layers.map(l => l === b ? { ...l, light } : l) }
}

// Infer the dominant horizontal light direction and softness from a small
// view of the surfaces immediately behind each object. User shadows win.
function castShadow(doc: ImageDocument, subject: Layer, area: Rect): Layer['shadow'] {
  if (subject.shadow && !subject.shadow.automatic) return subject.shadow
  if (doc.layers.indexOf(subject) === 0 || area.width * area.height > doc.width * doc.height * .76) return
  const side = (right: boolean) => ambient(doc, subject, {
    ...area, x: area.x + area.width * (right ? .5 : -.25), width: area.width * .75,
  })
  const left = side(false), right = side(true)
  if (!left && !right) return
  const value = (samples: Ambient) => samples.reduce((a,b) => a+b, 0) / (6*255)
  const l = value(left ?? right!), r = value(right ?? left!)
  const x = (subject.x + subject.width/2) / doc.width
  const strength = Math.min(.32, .12 + (l+r) * .075 + Math.abs(r-l) * .15)
  return {lightX: Math.max(0, Math.min(1, x + (r-l)*1.8)), lightY: 0, strength, automatic: true}
}

export function finishLighting(
  doc: ImageDocument, placements: Map<string, ImageDocument>, bounds: (l: Layer) => Rect,
) {
  let result = doc
  for (const layer of doc.layers) {
    const base = placements.get(layer.id)
    if (!base || !paintable(layer) || layer.svg) continue
    const adjusted = matchLighting(base, result, layer.id, bounds)
    const current = adjusted.layers.find(l => l.id === layer.id)!
    const shadow = castShadow(adjusted, current, bounds(current))
    const light = adjusted.layers.indexOf(current) ? current.light : undefined
    result = shadow === current.shadow && current.light === light ? adjusted : {
      ...adjusted, layers: adjusted.layers.map(l => l === current ? { ...l, light, shadow } : l),
    }
  }
  return result
}
