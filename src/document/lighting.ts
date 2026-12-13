import type { ImageDocument, Layer } from './model.ts'

// Older documents can contain a saved ambient tint. Render that tint on
// import, but never estimate new lighting from a layer's position.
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
