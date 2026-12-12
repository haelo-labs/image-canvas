import { checkSize } from './manifest.ts'
import { surface } from './composite.ts'
import type { Size } from './model.ts'

// Only retain an unmodified provider PNG while its exact bitmap is reachable.
// Browser canvas re-encoding drops ancillary chunks such as Content Credentials.
const originals = new WeakMap<ImageBitmap, Blob>()
export function rememberPNG(image: ImageBitmap, blob: Blob) {
  if (blob.type === 'image/png' && blob.size <= 24 * 1024 * 1024) originals.set(image, blob)
}
export function providerPNG(image: ImageBitmap) {
  return originals.get(image)
}

export function png(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('Couldn’t encode the image. Try a smaller size.'))
    }, 'image/png'),
  )
}

export function asURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Couldn’t read this image.'))
    reader.onload = () => resolve(String(reader.result))
    reader.readAsDataURL(blob)
  })
}

export function bytes(data: string) {
  const decoded = atob(data)
  const result = new Uint8Array(decoded.length)
  for (let i = 0; i < result.length; i++) result[i] = decoded.charCodeAt(i)
  return result
}

export function draw(image: CanvasImageSource, size: Size) {
  checkSize(size.width, size.height)
  const ctx = surface(size.width, size.height)
  ctx.drawImage(image, 0, 0, size.width, size.height)
  return ctx
}

// Inspect common file headers before asking a browser to allocate decoded pixels.
export function dimensions(data: Uint8Array, layered = false): Size {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const header = String.fromCharCode(...data.slice(0, 12))
  if (header.startsWith('\x89PNG\r\n\x1a\n') && data.length >= 24)
    return { width: view.getUint32(16), height: view.getUint32(20) }
  if (header.startsWith('RIFF') && header.endsWith('WEBP') && data.length >= 30) {
    const codec = String.fromCharCode(...data.slice(12, 16))
    if (codec === 'VP8X')
      return { width: 1 + (view.getUint32(24, true) & 0xffffff), height: 1 + (view.getUint32(26, true) >>> 8) }
    if (codec === 'VP8L')
      return {
        width: 1 + (view.getUint16(21, true) & 16383),
        height: 1 + ((view.getUint32(21, true) >>> 14) & 16383),
      }
    if (codec === 'VP8 ')
      return { width: view.getUint16(26, true) & 16383, height: view.getUint16(28, true) & 16383 }
  }
  if (!layered && header.startsWith('\xff\xd8\xff')) {
    for (let i = 2; i + 8 < data.length && data[i] === 255; ) {
      const marker = data[i + 1]
      if (marker === 255) {
        i++
        continue
      }
      if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker))
        return { width: view.getUint16(i + 7), height: view.getUint16(i + 5) }
      i += 2 + view.getUint16(i + 2)
    }
  }
  throw new Error(layered ? 'Layers must be PNG or WebP images.' : 'Choose a PNG, JPEG, WebP, SVG or layered ZIP.')
}

export async function decode(blob: Blob, layered = false) {
  const size = dimensions(new Uint8Array(await blob.slice(0, 4 * 1024 * 1024).arrayBuffer()), layered)
  checkSize(size.width, size.height)
  const image = await createImageBitmap(blob)
  try {
    checkSize(image.width, image.height)
    return image
  } catch (error) {
    image.close()
    throw error
  }
}
