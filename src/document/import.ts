import { strFromU8, unzipSync } from 'fflate'
import { parseManifest, checkSize, MAX_LAYERS } from './manifest.ts'
import type { ImageDocument, Layer } from './model.ts'

const MB = 1024 * 1024

export function readArchive(bytes: Uint8Array) {
  if (bytes.length > 100 * MB) throw new Error('Choose a ZIP under 100 MB.')
  let total = 0
  const names = new Set<string>()
  const entries = unzipSync(bytes, {
    filter(entry) {
      if (entry.name.startsWith('__MACOSX/') || !/(^|\/)manifest\.json$|\.(png|webp)$/i.test(entry.name)) return false
      total += entry.originalSize
      if (names.size > MAX_LAYERS || names.has(entry.name) || total > 128 * MB ||
        (entry.name.endsWith('.json') && entry.originalSize > 128 * 1024)) {
        throw new Error('The archive is too large or contains duplicate entries.')
      }
      names.add(entry.name)
      return true
    },
  })
  const paths = Object.keys(entries).filter(key => /(^|\/)manifest\.json$/.test(key))
  if (paths.length !== 1) throw new Error('Choose a layered ZIP with one manifest.json.')
  const base = paths[0].slice(0, -'manifest.json'.length)
  const manifest = parseManifest(strFromU8(entries[paths[0]]))
  return {
    ...manifest,
    layers: manifest.layers.map(layer => {
      const file = entries[base + layer.image]
      if (!file) throw new Error(`Missing layer file “${layer.image}”.`)
      return { ...layer, image: file }
    }),
  }
}

async function decode(blob: Blob, layered = false) {
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
  const header = String.fromCharCode(...bytes)
  if (!(header.startsWith('\x89PNG\r\n\x1a\n') || (header.startsWith('RIFF') && header.endsWith('WEBP')) ||
    (!layered && header.startsWith('\xff\xd8\xff')))) {
    throw new Error(layered ? 'Layers must be PNG or WebP images.' : 'Choose a PNG, JPEG, WebP or layered ZIP.')
  }
  const image = await createImageBitmap(blob)
  try {
    checkSize(image.width, image.height)
    return image
  } catch (error) {
    image.close()
    throw error
  }
}

export function dispose(doc: ImageDocument) {
  doc.layers.forEach(layer => layer.image.close())
}

export async function importFile(file: File): Promise<ImageDocument> {
  if (file.size > 100 * MB) throw new Error('Choose a file under 100 MB.')
  if (!/\.zip$/i.test(file.name) && file.type !== 'application/zip') {
    const image = await decode(file)
    const { width, height } = image
    const name = file.name.replace(/\.[^.]+$/, '')
    return { name, width, height, layers: [
      { id: 'image', image, name, width, height, x: 0, y: 0, opacity: 1, visible: true },
    ] }
  }
  const archive = readArchive(new Uint8Array(await file.arrayBuffer()))
  const layers: Layer[] = []
  try {
    for (const layer of archive.layers) {
      const image = await decode(new Blob([layer.image as Uint8Array<ArrayBuffer>]), true)
      layers.push({ ...layer, image })
      if (image.width !== layer.width || image.height !== layer.height) {
        throw new Error(`Image size doesn’t match the manifest for “${layer.name}”.`)
      }
    }
    return { ...archive, layers }
  } catch (error) {
    layers.forEach(layer => layer.image.close())
    throw error
  }
}
