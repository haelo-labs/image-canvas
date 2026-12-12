import { readLighting } from './lighting.ts'
import { paintable, type ImageDocument, type Layer } from './model.ts'

// Common 24 MP camera frames (5712 × 4284) slightly exceed 24 million pixels.
export const MAX_PIXELS = 25_000_000
export const MAX_TOTAL_PIXELS = 48_000_000
export const MAX_SIDE = 8192
export const MAX_LAYERS = 48

export function checkSize(width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error('Image dimensions must be positive whole pixels.')
  }
  if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) {
    throw new Error(`This image is ${width} × ${height} px. Use a copy up to ${MAX_PIXELS / 1_000_000} megapixels and ${MAX_SIDE.toLocaleString('en-US')} px per side.`)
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
    const sw = item.sourceWidth ?? width, sh = item.sourceHeight ?? height
    if (typeof sw !== 'number' || typeof sh !== 'number') throw new Error('Invalid source dimensions.')
    checkSize(sw, sh)
    if (item.sourceWidth == null && item.sourceHeight == null) checkSize(width, height)
    else if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width<1 || height<1 ||
      width>100000 || height>100000) throw new Error('Invalid placed dimensions.')
    pixels += sw * sh
    const light = readLighting(item.light)
    let shadow
    if (item.shadow !== undefined) {
      const {lightX,lightY,strength} = item.shadow as Record<string,number> ?? {}
      if (![lightX,lightY,strength].every(v=>Number.isFinite(v) && v>=0 && v<=1)) throw new Error('Invalid shadow settings.')
      shadow = {lightX,lightY,strength, ...((item.shadow as {automatic?:boolean}).automatic === true && {automatic:true})}
    }
    if (pixels > MAX_TOTAL_PIXELS) throw new Error('The combined layer size exceeds 48 megapixels.')
    return { id, name, image: file, x, y, width, height, opacity, visible,
      ...item.sourceWidth != null && {sourceWidth: sw}, ...item.sourceHeight != null && {sourceHeight: sh},
      ...light && {light}, ...shadow && {shadow}, ...item.svg === true && {svg: 'embedded'}, ...item.generated === true && {generated:true} }
  })
  if (!layers.some(paintable)) throw new Error('The document has no visible layers.')
  return { name: label(data.name) ? data.name : 'Untitled', width: data.width, height: data.height, layers }
}
