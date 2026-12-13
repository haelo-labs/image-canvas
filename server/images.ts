import { checkSize, MAX_TOTAL_PIXELS } from '../src/document/manifest.ts'
import { dimensions } from '../src/document/raster.ts'
import type { RequestData } from '../src/ai/protocol.ts'
import { Failure } from './google.ts'

// Enforce bounds before either model can run, including the parallel depth request.
// No image decoder or remote URL resolution runs on the server.
export function checkImages(input: RequestData) {
  try {
    if (!Array.isArray(input?.images) || input.images.length > 14) throw new Error()
    let pixels = 0
    for (const { mimeType, data } of input.images) {
      if (typeof data !== 'string' || data.length > 20_000_000 || data.length % 4 ||
          /[^a-zA-Z0-9+/=]/.test(data) || data.slice(0, -2).includes('=')) throw new Error()
      const header = atob(data.slice(0, 256 * 1024))
      const expected = header.startsWith('\x89PNG') ? 'image/png' : header.startsWith('RIFF') ? 'image/webp' : 'image/jpeg'
      if (expected !== mimeType) throw new Error()
      const { width, height } = dimensions(Uint8Array.from(header, c => c.charCodeAt(0)))
      checkSize(width, height)
      pixels += width * height
      if (pixels > MAX_TOTAL_PIXELS) throw new Error()
    }
  } catch {
    throw new Failure(400, 'Check image formats and dimensions. Use up to 48 megapixels in total.')
  }
}
