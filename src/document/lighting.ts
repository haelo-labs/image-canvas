import { paintable, type ImageDocument, type Layer, type Rect } from './model.ts'

// RGB above and below the subject. Keep the original reading across moves,
// so a round trip restores the source rather than accumulating color casts.
type Ambient = [number, number, number, number, number, number]
// Raw square RGBA fields. Their encoded lengths also identify the side of
// the original 64 px fields, without changing the ZIP manifest format.
export const fieldSides = [64, 128, 256] as const
function fieldSide(data: string) {
  return fieldSides.find((side) => data.length === 4 * Math.ceil((side ** 2 * 4) / 3))
}
export type Lighting =
  | { reference: Ambient; current: Ambient; field?: string }
  | { reference?: never; current?: never; field: string }

// Reflections and cast shadows belong to one layout. Never feed their old
// locations back into a new render, even if the second request is stopped.
export function clearSceneLighting(doc: ImageDocument) {
  if (!doc.layers.some((l) => l.light?.field)) return doc
  const layers = doc.layers.map((layer) => {
    if (!layer.light?.field) return layer
    const { reference, current } = layer.light
    return { ...layer, light: reference ? { reference, current } : undefined }
  })
  return { ...doc, layers }
}

export function readLighting(value: unknown): Lighting | undefined {
  if (value === undefined) return
  const { reference, current, field } = (value ?? {}) as Lighting
  const invalid = new Error('Invalid layer lighting.')
  if (field !== undefined) {
    if (typeof field !== 'string' || !fieldSide(field) || !/^[A-Za-z0-9+/]+==$/.test(field)) throw invalid
    if (current === undefined && reference === undefined) return { field }
  }
  const valid = (rgb: unknown): rgb is Ambient =>
    Array.isArray(rgb) && rgb.length === 6 && rgb.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
  if (!valid(reference) || !valid(current)) throw invalid
  return { reference, current, field }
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
  ctx.globalCompositeOperation = 'source-atop'
  if (light.current) {
    const tint = ctx.createLinearGradient(0, 0, 0, canvas.height)
    for (const start of [0, 3]) {
      const delta = [0, 1, 2].map((i) => light.current[start + i] - light.reference[start + i])
      const strength = Math.max(...delta.map(Math.abs))
      const rgb = delta.map((d) => Math.round(127.5 + (127.5 * d) / (strength || 1)))
      tint.addColorStop(start / 3, `rgba(${rgb.join(',')},${Math.min(0.18, strength / 800)})`)
    }
    ctx.fillStyle = tint
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  if (light.field) {
    const lightSide = fieldSide(light.field)!
    const map = document.createElement('canvas')
    map.width = map.height = lightSide
    const field = map.getContext('2d')!
    const pixels = field.createImageData(lightSide, lightSide)
    const data = atob(light.field)
    for (let i = 0; i < data.length; i++) pixels.data[i] = data.charCodeAt(i)
    field.putImageData(pixels, 0, 0)
    ctx.drawImage(map, 0, 0, canvas.width, canvas.height)
  }
  cache.set(image, { light, canvas })
  return canvas
}

// Exclude the subject's own colors from the light estimate. Other layers,
// including foreground occluders, contribute in their final stacking order.
function environment(doc: ImageDocument, subject: Layer, area: Rect) {
  const size = 128
  const sx = size / doc.width,
    sy = size / doc.height
  function buffer() {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    return canvas.getContext('2d', { willReadFrequently: true })!
  }
  const behind = buffer(),
    above = buffer(),
    target = buffer()
  let ctx = behind
  for (const layer of doc.layers) {
    if (layer === subject) ctx = above
    if (!paintable(layer)) continue
    const surface = layer === subject ? target : ctx
    surface.globalAlpha = layer.opacity
    surface.drawImage(
      layer === subject ? layer.image : artwork(layer),
      layer.x * sx,
      layer.y * sy,
      layer.width * sx,
      layer.height * sy,
    )
  }
  const pixels = (surface: CanvasRenderingContext2D) => surface.getImageData(0, 0, size, size).data
  const cover = pixels(above),
    mask = pixels(target),
    support = pixels(behind)
  behind.globalAlpha = 1
  behind.drawImage(above.canvas, 0, 0)
  const scene = pixels(behind)
  const cx = (area.x + area.width / 2) * sx,
    cy = (area.y + area.height / 2) * sy
  const w = Math.max(2, area.width * sx),
    h = Math.max(2, area.height * sy)
  const global = [0, 0, 0, 0]
  const local = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]
  const nearby = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]
  let power = 0,
    lightX = 0,
    lightY = 0,
    visible = 0,
    supported = 0
  function add(bucket: number[], i: number, weight: number) {
    for (let c = 0; c < 3; c++) bucket[c] += scene[i + c] * weight
    bucket[3] += weight
  }
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const i = 4 * (y * size + x)
      const alpha = scene[i + 3] / 255
      const exposed = (mask[i + 3] / 255) * (1 - cover[i + 3] / 255)
      visible += exposed
      supported += (exposed * support[i + 3]) / 255
      if (!alpha) continue
      const half = y + 0.5 < cy ? 0 : 1
      add(global, i, alpha)
      add(local[half], i, exposed * alpha)
      // A broad falloff includes adjacent surfaces even for small artwork.
      const distance = ((x + 0.5 - cx) / (w + size * 0.12)) ** 2 + ((y + 0.5 - cy) / (h + size * 0.12)) ** 2
      add(nearby[half], i, alpha / (1 + distance * 4) ** 2)
      const brightness = (0.213 * scene[i] + 0.715 * scene[i + 1] + 0.072 * scene[i + 2]) / 255
      const energy = alpha * brightness ** 3
      lightX += (energy * (x + 0.5)) / size
      lightY += (energy * (y + 0.5)) / size
      power += energy
    }
  if (!global[3] || !visible) return
  const colors: Ambient = [0, 0, 0, 0, 0, 0]
  for (const half of [0, 1])
    for (let c = 0; c < 3; c++) {
      const ambient = global[c] / global[3]
      const bounce = nearby[half][3] ? nearby[half][c] / nearby[half][3] : ambient
      const direct = local[half][3] ? local[half][c] / local[half][3] : bounce
      colors[half * 3 + c] = Math.round(0.54 * direct + 0.33 * bounce + 0.13 * ambient)
    }
  return {
    colors,
    support: supported / visible,
    lightX: power ? lightX / power : 0.5,
    lightY: power ? lightY / power : 0.5,
    brightness: Math.cbrt(power / global[3]),
  }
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

function adapt(
  previous: ImageDocument,
  next: ImageDocument,
  layer: Layer,
  bounds: (l: Layer) => Rect,
  shadows: boolean,
) {
  const prior = previous.layers.find((l) => l.id === layer.id)
  if (!prior || !layer.image.width || prior.image !== layer.image || !meaningful(previous, next, layer.id))
    return layer
  const area = bounds(layer)
  const scene = environment(next, layer, area)
  const reference = prior.light?.reference ?? environment(previous, prior, bounds(prior))?.colors
  const current = scene?.colors
  const light =
    current && reference && current.some((v, i) => Math.abs(v - reference[i]) >= 5)
      ? { reference, current }
      : undefined
  let shadow = layer.shadow
  if (shadows && (!shadow || shadow.automatic)) {
    shadow = undefined
    if (scene && scene.support > 0.05 && area.width * area.height < next.width * next.height * 0.76) {
      const strength = (0.09 + 0.24 * scene.brightness) * Math.sqrt(scene.support)
      shadow = { lightX: scene.lightX, lightY: scene.lightY, strength, automatic: true }
    }
  }
  return light === layer.light && shadow === layer.shadow ? layer : { ...layer, light, shadow }
}

export function matchLighting(previous: ImageDocument, next: ImageDocument, id: string, bounds: (l: Layer) => Rect) {
  const layer = next.layers.find((l) => l.id === id)
  if (!layer) return next
  const adjusted = adapt(previous, next, layer, bounds, false)
  return adjusted === layer ? next : { ...next, layers: next.layers.map((l) => (l === layer ? adjusted : l)) }
}

export function finishLighting(
  doc: ImageDocument,
  placements: Map<string, ImageDocument>,
  bounds: (l: Layer) => Rect,
) {
  // All changes in a collapse see the same composite. No layer samples a
  // color correction applied earlier in the very same pass.
  const layers = doc.layers.map((layer) => {
    const base = placements.get(layer.id)
    return base ? adapt(clearSceneLighting(base), doc, layer, bounds, true) : layer
  })
  return layers.some((l, i) => l !== doc.layers[i]) ? { ...doc, layers } : doc
}
