import type { Texture } from '../document/composite.ts'
import type { Point } from '../document/model.ts'
import { unproject, type Projection } from './camera.ts'

export interface HitPlane {
  texture: Texture
  projection: Projection
  opacity: number
}

export function pick(planes: HitPlane[], point: Point) {
  for (let i = planes.length - 1; i >= 0; i--) {
    const { texture, projection, opacity } = planes[i]
    if (opacity < 0.08) continue
    const p = unproject(projection, point)
    const x = Math.floor(p.x) - texture.x
    const y = Math.floor(p.y) - texture.y
    if (x < 0 || y < 0 || x >= texture.width || y >= texture.height) continue
    if (texture.alpha[y * texture.width + x] > 4) return { id: texture.layer.id, point: p }
  }
  return null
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
