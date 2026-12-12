import type { Texture } from '../document/composite.ts'
import type { Point, Rect, Size } from '../document/model.ts'
import { unproject, type Projection } from './camera.ts'

export interface HitPlane {
  texture: Texture
  projection: Projection
  opacity: number
  radius?: number
  pad?: number
}

/** Front to back at one viewport pixel, including objects obscured by earlier hits. */
export function hitsAt(planes: HitPlane[], point: Point, firstOnly = false) {
  const hits: { id: string; point: Point }[] = []
  for (let i = planes.length - 1; i >= 0; i--) {
    const { texture, projection, opacity, radius = 0 } = planes[i]
    if (opacity < 0.08) continue
    const p = unproject(projection, point)
    const x = p.x - texture.x
    const y = p.y - texture.y
    if (x < 0 || y < 0 || x >= texture.width || y >= texture.height) continue
    if (radius) {
      const dx = Math.max(0, radius - Math.min(x, texture.width - x))
      const dy = Math.max(0, radius - Math.min(y, texture.height - y))
      if (dx * dx + dy * dy > radius * radius) continue
    }
    const { width, height } = texture.canvas
    const column = Math.min(width - 1, Math.floor(x * width / texture.width))
    const row = Math.min(height - 1, Math.floor(y * height / texture.height))
    const alpha = texture.alpha[row * width + column]
    if (alpha * texture.layer.opacity * opacity <= 4) continue
    hits.push({ id: texture.layer.id, point: p })
    if (firstOnly) break
  }
  return hits
}

export function pick(planes: HitPlane[], point: Point) {
  return hitsAt(planes, point, true)[0] ?? null
}

export function cycleAt(ids: string[], selected: string | null) {
  if (!ids.length) return null
  const current = selected ? ids.indexOf(selected) : -1
  return ids[(current + 1) % ids.length]
}

// A single image filling the document keeps its original drag-to-pan behavior.
export function canMove(layer: Rect, doc: Size, count: number) {
  return count > 1 || layer.x !== 0 || layer.y !== 0 || layer.width !== doc.width || layer.height !== doc.height
}

export interface Move {
  from: number
  slot: number
}

export function previewIndex(index: number, move: Move | null) {
  if (!move) return index
  if (index === move.from) return move.slot
  const target = Math.round(move.slot)
  if (index > move.from && index <= target) return index - 1
  if (index < move.from && index >= target) return index + 1
  return index
}
