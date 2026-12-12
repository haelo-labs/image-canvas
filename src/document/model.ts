export type Size = { width: number; height: number }
export type Point = { x: number; y: number }
export type Rect = Point & Size

export interface Layer<T = ImageBitmap> extends Rect {
  id: string
  name: string
  opacity: number
  visible: boolean
  image: T
}

export interface ImageDocument<T = ImageBitmap> extends Size {
  name: string
  /** In painter's order, back to front. */
  layers: readonly Layer<T>[]
}

export function paintable(layer: Layer<unknown>) {
  return layer.visible && layer.opacity > 0
}

/** Absolute document pixels and a zero-based stack index (back to front). */
export type LayerPosition = Partial<Point & { z: number }>

export function setLayerPosition<T>(doc: ImageDocument<T>, id: string, position: LayerPosition): ImageDocument<T> {
  const from = doc.layers.findIndex(layer => layer.id === id)
  if (from < 0) return doc
  const layer = doc.layers[from]
  const { x = layer.x, y = layer.y, z = from } = position
  if (![x, y, z].every(Number.isSafeInteger) || z < 0 || z >= doc.layers.length) return doc
  const moved = x !== layer.x || y !== layer.y
  if (!moved && z === from) return doc
  const layers = [...doc.layers]
  layers.splice(from, 1)
  layers.splice(z, 0, moved ? { ...layer, x, y } : layer)
  return { ...doc, layers }
}

export function reorder<T>(doc: ImageDocument<T>, id: string, targetId: string): ImageDocument<T> {
  return setLayerPosition(doc, id, { z: doc.layers.findIndex(layer => layer.id === targetId) })
}
