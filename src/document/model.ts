export type Size = { width: number; height: number }
export type Point = { x: number; y: number }
export type Rect = Point & Size

export interface Layer<T = ImageBitmap> extends Rect {
  id: string
  name: string
  opacity: number
  visible: boolean
  image: T
  /** Self-contained, sanitized SVG in local source coordinates. */
  svg?: string
  generated?: boolean
  light?: import('./lighting.ts').Lighting
  shadow?: import('./shadow.ts').Shadow
}

export interface ImageDocument<T = ImageBitmap> extends Size {
  name: string
  context?: readonly string[]
  /** In painter's order, back to front. */
  layers: readonly Layer<T>[]
}

export function paintable(layer: Layer<unknown>) {
  return layer.visible && layer.opacity > 0
}

/** Placed rectangle in document pixels and a zero-based stack index (back to front).
 * The decoded source is shared across moves, resizes and undo history. */
export type LayerPosition = Partial<Rect & { z: number }>

export function setLayerPosition<T>(doc: ImageDocument<T>, id: string, position: LayerPosition): ImageDocument<T> {
  const from = doc.layers.findIndex(layer => layer.id === id)
  if (from < 0) return doc
  const layer = doc.layers[from]
  const { x = layer.x, y = layer.y, width = layer.width, height = layer.height, z = from } = position
  if (![x, y, width, height, z].every(Number.isSafeInteger) || width < 1 || height < 1 ||
      z < 0 || z >= doc.layers.length) return doc
  const changed = x !== layer.x || y !== layer.y || width !== layer.width || height !== layer.height
  if (!changed && z === from) return doc
  const layers = [...doc.layers]
  layers.splice(from, 1)
  layers.splice(z, 0, changed ? { ...layer, x, y, width, height } : layer)
  return { ...doc, layers }
}

export function reorder<T>(doc: ImageDocument<T>, id: string, targetId: string): ImageDocument<T> {
  return setLayerPosition(doc, id, { z: doc.layers.findIndex(layer => layer.id === targetId) })
}
