import { strFromU8, unzipSync } from 'fflate'
import { decode, rememberPNG } from './raster.ts'
import { openPhoto, type OriginalPhoto } from './photo.ts'
import { openSVG, safeSource } from './svg.ts'
import { parseManifest, MAX_LAYERS } from './manifest.ts'
import type { ImageDocument, Layer } from './model.ts'

const MB = 1024 * 1024

export function readArchive(bytes: Uint8Array) {
  if (bytes.length > 100 * MB) throw new Error('Choose a ZIP under 100 MB.')
  let total = 0
  const names = new Set<string>()
  const entries = unzipSync(bytes, {
    filter(entry) {
      if (entry.name.startsWith('__MACOSX/') || !/(^|\/)manifest\.json$|\.(png|webp|svg)$/i.test(entry.name)) return false
      total += entry.originalSize
      if (names.size > 2 * MAX_LAYERS || names.has(entry.name) || total > 128 * MB ||
        // The editor budgets under 1.4 MiB for all encoded lighting fields.
        (entry.name.endsWith('.json') && entry.originalSize > 2 * MB)) {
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
      const vector = entries[base + layer.image + '.svg']
      if (layer.svg && !vector) throw new Error('Missing SVG source.')
      return { ...layer, image: file, ...layer.svg && {svg: strFromU8(vector)} }
    }),
  }
}

export function dispose(doc: ImageDocument) {
  doc.layers.forEach(layer => layer.image.close())
}

export type ImportedDocument = ImageDocument & { original?: OriginalPhoto }

export async function importFile(file: File, photoEdge?: number): Promise<ImportedDocument> {
  if (/\.svg$/i.test(file.name) || file.type === 'image/svg+xml') {
    if (file.size > 100 * MB) throw new Error('Choose an SVG under 100 MB.')
    return openSVG(await file.text(),file.name.replace(/\.svg$/i,''))
  }
  if (!/\.zip$/i.test(file.name) && file.type !== 'application/zip') {
    const { image, original } = await openPhoto(file, photoEdge)
    const { width, height } = image
    const name = file.name.replace(/\.[^.]+$/, '')
    return { name, width, height, original, layers: [
      { id: 'image', image, name, width, height, x: 0, y: 0, opacity: 1, visible: true },
    ] }
  }
  if (file.size > 100 * MB) throw new Error('Choose a ZIP under 100 MB.')
  const archive = readArchive(new Uint8Array(await file.arrayBuffer()))
  const layers: Layer[] = []
  try {
    for (const layer of archive.layers) {
      const blob = new Blob([layer.image as Uint8Array<ArrayBuffer>], {type:'image/png'})
      const image = await decode(blob, true)
      if (layer.generated && layer.image[0]===137) rememberPNG(image,blob)
      layers.push({ ...layer, image })
      if (layer.svg) layers[layers.length-1].svg = safeSource(layer.svg,image.width,image.height)
      const metadata = layer as Layer<Uint8Array> & {sourceWidth?:number;sourceHeight?:number}
      if (image.width !== (metadata.sourceWidth ?? layer.width) || image.height !== (metadata.sourceHeight ?? layer.height)) {
        throw new Error(`Image size doesn’t match the manifest for “${layer.name}”.`)
      }
    }
    return { ...archive, layers }
  } catch (error) {
    layers.forEach(layer => layer.image.close())
    throw error
  }
}
