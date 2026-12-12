import type { Point, Rect } from '../document/model.ts'

// Signs point from the center toward each handle. A zero leaves that axis alone.
export const handles = {
  nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0],
  se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0],
} as const
export type Handle = keyof typeof handles

export function resizeCursor(handle: Handle) {
  const [x, y] = handles[handle]
  return !x ? 'ns-resize' : !y ? 'ew-resize' : x === y ? 'nwse-resize' : 'nesw-resize'
}

/** Map the original alpha bounds onto the placed bitmap, including any parts
 * outside the document. Clipping must not move the handles mid-drag. */
export function contentBounds(layer: Rect, crop: Rect): Rect {
  return {
    x: layer.x + layer.width * crop.x, y: layer.y + layer.height * crop.y,
    width: layer.width * crop.width, height: layer.height * crop.height,
  }
}

/** Resize the source rectangle around the opposite visible edge or corner.
 * Both the start bounds and the displacement are in document coordinates. */
export function resizeRect(layer: Rect, box: Rect, handle: Handle, delta: Point,
  shift = false, centered = false): Rect {
  const [hx, hy] = handles[handle]
  const factor = centered ? 2 : 1
  const corner = !!(hx && hy)
  let sx = 1 + factor * hx * delta.x / box.width
  let sy = 1 + factor * hy * delta.y / box.height
  const minX = Math.min(1, 2 / box.width)
  const minY = Math.min(1, 2 / box.height)
  if (corner !== shift) {
    // Project the pointer onto the diagonal for a continuous proportional drag.
    const w2 = box.width ** 2, h2 = box.height ** 2
    const ratio = corner ? (sx * w2 + sy * h2) / (w2 + h2) : hx ? sx : sy
    sx = sy = Math.max(minX, minY, ratio)
  }
  const width = Math.max(1, Math.round(layer.width * Math.max(minX, sx)))
  const height = Math.max(1, Math.round(layer.height * Math.max(minY, sy)))
  const anchorX = box.x + box.width * (centered ? .5 : (1 - hx) / 2)
  const anchorY = box.y + box.height * (centered ? .5 : (1 - hy) / 2)
  return {
    x: Math.round(anchorX + (layer.x - anchorX) * width / layer.width),
    y: Math.round(anchorY + (layer.y - anchorY) * height / layer.height),
    width, height,
  }
}
