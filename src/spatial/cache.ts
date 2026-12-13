import type { ImageDocument } from '../document/model.ts'
import type { Reconstruction } from './model.ts'

// History snapshots are immutable. Never attach a late analysis to a newer
// document, or save user placements in the observation cache.
export const cache = new WeakMap<ImageDocument, Reconstruction>()
export const analyzed = (doc: ImageDocument) => cache.has(doc)

// Only the bundled sample can opt in. Never infer trust from an uploaded filename.
const sampleImages = new WeakSet<ImageBitmap>()
export function markSample(doc: ImageDocument) {
  for (const layer of doc.layers) sampleImages.add(layer.image)
}
export function prepared(doc: ImageDocument) {
  return doc.layers.every(layer => sampleImages.has(layer.image)) && doc.layers.some(layer => layer.id === 'boat')
}
