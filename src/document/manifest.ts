import { paintable, type ImageDocument, type Layer } from './model.ts'

export const MAX_PIXELS = 24_000_000
export const MAX_TOTAL_PIXELS = 48_000_000
const MAX_SIDE = 8192
export const MAX_LAYERS = 48

export function checkSize(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
    width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) {
    throw new Error('Use whole pixel dimensions up to 8,192 per side and 24 megapixels.')
  }
}

function label(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 255
}

export function parseManifest(input: string): ImageDocument<string> {
  let data
  try { data = JSON.parse(input) } catch { throw new Error('Invalid JSON in manifest.json.') }
  if (data?.version !== 1 || !Array.isArray(data.layers) || !data.layers.length || data.layers.length > MAX_LAYERS) {
    throw new Error('Use a version 1 manifest with 1 to 48 layers.')
  }
  checkSize(data.width, data.height)
  let pixels = 0
  const ids = new Set<string>()
  const layers: Layer<string>[] = data.layers.map((item: Record<string, unknown>, i: number) => {
    const { id, name, file, x = 0, y = 0, opacity = 1, visible = true, width, height } = item ?? {}
    if (!label(id) || ids.has(id) || !label(name) || !label(file) ||
      !/\.(webp|png)$/i.test(file) || file.split('/').some(s => !s || s === '..' || s === '.') ||
      /[:\\\0]/.test(file)) {
      throw new Error(`Check the unique ID, name and PNG or WebP path of layer ${i + 1}.`)
    }
    ids.add(id)
    if (typeof width !== 'number' || typeof height !== 'number' ||
        typeof x !== 'number' || !Number.isSafeInteger(x) ||
        typeof y !== 'number' || !Number.isSafeInteger(y) ||
        typeof opacity !== 'number' || !(opacity >= 0 && opacity <= 1) || typeof visible !== 'boolean') {
      throw new Error(`Check the size, position, opacity and visibility of “${name}”.`)
    }
    checkSize(width, height)
    pixels += width * height
    if (pixels > MAX_TOTAL_PIXELS) throw new Error('The combined layer size exceeds 48 megapixels.')
    return { id, name, image: file, x, y, width, height, opacity, visible }
  })
  if (!layers.some(paintable)) throw new Error('The document has no visible layers.')
  return { name: label(data.name) ? data.name : 'Untitled', width: data.width, height: data.height, layers }
}
