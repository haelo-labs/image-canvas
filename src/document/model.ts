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

export function reorder<T>(doc: ImageDocument<T>, id: string, targetId: string): ImageDocument<T> {
  const from = doc.layers.findIndex(layer => layer.id === id)
  const to = doc.layers.findIndex(layer => layer.id === targetId)
  if (from < 0 || to < 0 || from === to) return doc
  const layers = [...doc.layers]
  layers.splice(to, 0, ...layers.splice(from, 1))
  return { ...doc, layers }
}
