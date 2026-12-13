import type { ImageDocument, Layer } from '../document/model.ts'
import type { Reconstruction } from './model.ts'

// History snapshots are immutable. Never attach a late analysis to a newer
// document, or save user placements in the observation cache.
export const cache = new WeakMap<ImageDocument, Reconstruction>()
export const analyzed = (doc: ImageDocument) => cache.has(doc)

// Each operation has its own confirmation. An earlier review never enables
// another document or a subsequent render by default.
export type ReviewStep = 'layout' | 'render'
const reviews = new WeakMap<ImageDocument, ReviewStep>()
export function chooseReview(doc: ImageDocument, step: ReviewStep, enabled: boolean) {
  if (enabled) reviews.set(doc, step)
  else reviews.delete(doc)
}
export const wantsReview = (doc: ImageDocument, step: ReviewStep) => reviews.get(doc) === step
export type Review = 'confirmed' | 'adjusted' | 'inconclusive' | 'unavailable'
export const outcomes = new WeakMap<Reconstruction, Review>()
export const reviewOutcome = (model: Reconstruction) => outcomes.get(model)

// Only the bundled sample can opt in. Never infer trust from an uploaded filename.
// Keep the initial crop as well as the bitmap identity. An edited layer can
// be moved and scaled in any order, including across a recovered history.
const sampleImages = new WeakMap<ImageBitmap, Layer>()
export function markSample(doc: ImageDocument) {
  // An older tab may have saved a different bundled example.
  if (!doc.layers.some(layer => layer.id === 'white-jacket')) return
  for (const layer of doc.layers) sampleImages.set(layer.image, layer)
}
export const originalLayer = (layer: Layer) => sampleImages.get(layer.image)
export function prepared(doc: ImageDocument) {
  return doc.layers.length > 0 && doc.layers.every(layer => originalLayer(layer)?.id === layer.id)
}
