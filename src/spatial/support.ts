import type { Placements, Position, Reconstruction, Subject } from './model.ts'
import type { Relation, Support } from './evidence.ts'
import { proxy } from './projection.ts'

export const plus = (p: Position, q: Position) => ({ x: p.x + q.x, y: p.y + q.y, z: p.z + q.z })
export const minus = (p: Position, q: Position) => ({ x: p.x - q.x, y: p.y - q.y, z: p.z - q.z })
export const dot = (p: Position, q: Position) => p.x * q.x + p.y * q.y + p.z * q.z
export const right = (yaw: number) => ({ x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) })
export const front = (yaw: number) => ({ x: Math.sin(yaw), y: 0, z: Math.cos(yaw) })

export function contactPoint(s: Subject, relation?: Relation) {
  const { anchors } = proxy(s)
  if (relation?.anchorA) return anchors[relation.anchorA]
  if ((s.kind === 'seated' && relation?.b !== 0) || relation?.kind === 'seatedOn')
    return anchors.pelvis ?? anchors.base
  return anchors.feet ?? anchors.base
}

// The signed inset is positive inside the rotated rectangle. A contact above
// a finite plane, but outside its edges, has no supporting surface.
export function inset(surface: Support, origin: Position, p: Position) {
  const d = minus(p, plus(origin, surface.center))
  return Math.min(
    surface.width * 0.5 - Math.abs(dot(d, right(surface.yaw))),
    surface.depth * 0.5 - Math.abs(dot(d, front(surface.yaw))),
  )
}

export function supportAt(s: Subject, point: Position, name?: string, allowance = 0) {
  const { supports, anchors } = proxy(s)
  if (s.kind === 'platform' && name && ['frontEdge', 'backEdge', 'leftEdge', 'rightEdge'].includes(name)) {
    const side = name === 'leftEdge' || name === 'rightEdge'
    const offset = minus(point, plus(s.origin, anchors[name]))
    const margin = Math.min(0.35, 0.045 * (side ? s.width : s.depth))
    if (Math.abs(dot(offset, side ? right(s.yaw) : front(s.yaw))) > margin + allowance) return
    name = 'top'
  }
  const exact = supports.find((candidate) => candidate.name === name)
  let best: Support | undefined
  let distance = Infinity
  for (const surface of supports) {
    if (exact && surface !== exact) continue
    if (name && !exact && name !== 'top' && !(['tread', 'shelf'].includes(name) && surface.name.startsWith(name)))
      continue
    const outside = Math.max(0, -inset(surface, s.origin, point))
    const gap = Math.hypot(s.origin.y + surface.center.y - point.y, outside)
    if (outside <= allowance + 1e-6 && gap < distance) {
      best = surface
      distance = gap
    }
  }
  return best
}

// An explicit group of ground contacts defines an elevation robustly. The
// shared reference is never applied to objects outside that group.
export function groundLevel(objects: Subject[], relations: Relation[]) {
  const heights: number[] = []
  for (const r of relations) {
    if (r.b || r.kind !== 'restsOn' || r.confidence < 0.6) continue
    const s = objects.find((o) => o.observation?.id === r.a)
    const local = s && contactPoint(s, r)
    if (s && local) heights.push(s.origin.y + local.y)
  }
  heights.sort((a, b) => a - b)
  if (!heights.length) return
  return 0.5 * (heights[heights.length >> 1] + heights[(heights.length - 1) >> 1])
}

function compatible(s: Subject, host: Subject, surface: Support) {
  if (s.kind === 'seated') return surface.name === 'seat' || host.kind === 'stairs' || host.kind === 'bed'
  if (host.kind === 'floor' || host.kind === 'platform') return true
  if (host.kind === 'stairs') return s.kind !== 'vehicle' && s.width < surface.width
  return ['custom', 'sphere'].includes(s.kind) && s.width < surface.width && s.depth < surface.depth
}

// Evaluate transitions only after the pointer is released. Prefer a newly
// entered raised surface over the old floor. Crossing empty space without
// another known level leaves the height under the user's control.
export function settle(scene: Reconstruction, positions: Placements, index: number, p: Position): Position {
  const previous = positions[index],
    s = scene.objects[index]
  if (!previous || !s || s.surface || Math.hypot(previous.x - p.x, previous.z - p.z) < 0.001) return p
  if (['floor', 'ceiling', 'wall', 'window', 'door', 'terrain', 'building', 'pagoda', 'platform'].includes(s.kind))
    return p
  const contact = contactPoint(s)
  const from = plus(previous, contact),
    to = plus(p, contact)
  const reach = Math.min(0.65, Math.max(0.18, s.height * 0.35))
  let next = -Infinity,
    steppingOff = false
  for (let i = 0; i < positions.length; ++i) {
    const origin = positions[i],
      host = scene.objects[i]
    if (!origin || i === index || host.surface || (host.observation?.confidence ?? 1) < 0.5) continue
    for (const surface of proxy(host).supports) {
      if (!compatible(s, host, surface)) continue
      const height = origin.y + surface.center.y
      if (Math.abs(height - to.y) > reach) continue
      const wasInside = inset(surface, origin, from) >= -1e-6
      const inside = inset(surface, origin, to) >= -1e-6
      const wasSupported = wasInside && Math.abs(from.y - height) < 0.04
      if (wasSupported && !inside) steppingOff = true
      if (inside && (wasSupported || !wasInside || height < to.y)) next = Math.max(next, height)
    }
  }
  if (steppingOff && s.kind !== 'seated') {
    const ground = groundLevel(scene.objects, scene.relations ?? [])
    if (ground !== undefined && ground < to.y && to.y - ground <= reach) next = Math.max(next, ground)
  }
  if (!Number.isFinite(next) || Math.abs(next - to.y) < 1e-6 || (!steppingOff && next < from.y - 0.04)) return p
  return { ...p, y: next - contact.y }
}
