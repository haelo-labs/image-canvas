import { MAX_PIXELS, MAX_SIDE, checkSize } from './manifest.ts'
import type { Size } from './model.ts'
import { readOptics, rememberOptics } from './optics.ts'
import { draw } from './raster.ts'

export type OriginalPhoto = Size & { file: File }

// Limit the bitmap retained by the canvas, independently of the size on disk.
export function workingSize({ width, height }: Size, edge = MAX_SIDE, budget = MAX_PIXELS): Size {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)
    throw new Error('The image has no readable dimensions.')
  const scale = Math.min(1, edge / Math.max(width, height), Math.sqrt(budget / width / height))
  const w = Math.max(1, Math.floor(width * scale))
  const h = Math.max(1, Math.floor(height * scale))
  checkSize(w, h)
  return { width: w, height: h }
}

// Only pass raster containers to the native image loader. SVG goes through the
// separate sanitizer, even if a file with markup has been given a photo suffix.
function rasterType(header: Uint8Array) {
  const h = String.fromCharCode(...header)
  if (h.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (h.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (h.startsWith('RIFF') && h.slice(8, 12) === 'WEBP') return 'image/webp'
  if (h.startsWith('GIF87a') || h.startsWith('GIF89a')) return 'image/gif'
  if (h.startsWith('BM')) return 'image/bmp'
  if (h.startsWith('II*\x00') || h.startsWith('MM\x00*')) return 'image/tiff'
  if (h.startsWith('\x00\x00\x01\x00')) return 'image/x-icon'
  if (h.startsWith('\xff\x0a') || h.slice(4, 8) === 'JXL ') return 'image/jxl'
  if (h.slice(4, 8) === 'ftyp') {
    if (/avif|avis/.test(h)) return 'image/avif'
    if (/heic|heix|hevc|hevx/.test(h)) return 'image/heic'
    if (/mif1|msf1/.test(h)) return 'image/heif'
  }
  throw new Error('Unsupported image. Try a PNG, JPEG, WebP or another browser-readable photo.')
}

async function bitmap(file: Blob, source: HTMLImageElement, size: Size) {
  const { width, height } = size
  const resize = width !== source.naturalWidth || height !== source.naturalHeight
  // Ask the native decoder to scale before creating a canvas. Some browsers
  // ignore resize options or apply them before rotating an EXIF portrait.
  try {
    const image = resize
      ? await createImageBitmap(file, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' })
      : await createImageBitmap(file)
    if (image.width === width && image.height === height) return image
    image.close()
  } catch {
    // The browser may support this format only through its image element.
  }
  const ctx = draw(source, size)
  try {
    return await createImageBitmap(ctx.canvas)
  } finally {
    ctx.canvas.width = 0
  }
}

/** Local files only. Keep the stricter decoder for generated assets and ZIPs. */
export async function openPhoto(file: File, edge = MAX_SIDE) {
  const type = rasterType(new Uint8Array(await file.slice(0, 64).arrayBuffer()))
  const blob = file.type === type ? file : file.slice(0, file.size, type)
  const optics = type === 'image/jpeg' || type === 'image/tiff'
    ? await file.slice(0, 512 * 1024).arrayBuffer().then(readOptics).catch(() => undefined)
    : undefined
  const source = new Image()
  const url = URL.createObjectURL(blob)
  try {
    // Read oriented dimensions without copying the entire file into JS.
    await new Promise<void>((resolve, reject) => {
      source.onload = () => resolve()
      source.onerror = () => reject(new Error('This browser couldn’t read the image. Try a JPEG or PNG copy.'))
      source.src = url
    })
    const width = source.naturalWidth, height = source.naturalHeight
    const size = workingSize({ width, height }, edge)
    let image: ImageBitmap
    try {
      image = await bitmap(blob, source, size)
    } catch {
      const smaller = workingSize(size, Math.min(edge, 4096), 12_000_000)
      if (smaller.width === size.width && smaller.height === size.height)
        throw new Error('This browser couldn’t decode the photo. Try a JPEG or PNG copy.')
      image = await bitmap(blob, source, smaller)
    }
    rememberOptics(image, { width, height }, optics)
    return { image, original: { file, width, height } }
  } finally {
    source.removeAttribute('src')
    URL.revokeObjectURL(url)
  }
}
