import type { ImageDocument } from '../document/model.ts'
import type { Reconstruction } from './model.ts'

// History snapshots are immutable. Never attach a late analysis to a newer
// document, or save user placements in the observation cache.
export const cache = new WeakMap<ImageDocument, Reconstruction>()
export const analyzed = (doc: ImageDocument) => cache.has(doc)
