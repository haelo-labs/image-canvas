import type { PerspectiveCamera, Vector3 } from 'three'
import type { Framing, Position, Subject } from './model.ts'
import { projector, proxy } from './projection.ts'

// Freeze the workspace lens at press time. The pointer delta is in CSS pixels.
// OrbitControls keeps this lens upright, so its right axis lies in the XZ plane.
export function groundDrag(camera: PerspectiveCamera, height: number, hit: Vector3, start: Position) {
  const local = hit.clone().applyMatrix4(camera.matrixWorldInverse)
  const depth = -local.z
  const pixel = 2 / (Math.max(1, height) * camera.projectionMatrix.elements[5])
  const m = camera.matrixWorld.elements
  const rightX = m[0],
    rightZ = m[2],
    cosine = m[5]

  // For a ray through the grabbed point, downward screen travel v moves
  // toward the eye by depth * v / (slope + v * cos(elevation)). Near the
  // horizon the denominator vanishes. Limit the derivative to 5x the
  // transverse speed and continue along the tangent before that happens.
  const minSlope = 0.2
  const slope = Math.max(minSlope, (camera.position.y - hit.y) / depth)
  const limit = Math.sqrt(slope * minSlope)
  return (dx: number, dy: number): Position => {
    const u = dx * pixel,
      v = dy * pixel
    const denominator = slope + v * cosine
    let toward: number
    if (denominator >= limit) toward = (depth * v) / denominator
    else {
      const boundary = (limit - slope) / cosine
      toward = depth * (boundary / limit + (v - boundary) / minSlope)
    }
    // Keep an off-center grab under the pointer as optical depth changes.
    const across = u * depth - (local.x / depth + u) * cosine * toward
    return {
      x: start.x + rightX * across - rightZ * toward,
      y: start.y,
      z: start.z + rightZ * across + rightX * toward,
    }
  }
}

// A translation shifts all homogeneous vertices by the same amount. Store
// the minimum signed distance to each frustum plane once per object/lens.
// Clipping the requested path against these half spaces is constant time.
interface Plane {
  x: number
  y: number
  z: number
  margin: number
}
const limits = new WeakMap<Subject, { frame: Framing; aspect: number; planes: Plane[] }>()
function planesFor(s: Subject, frame: Framing, aspect: number) {
  const cached = limits.get(s)
  if (cached?.frame === frame && cached.aspect === aspect) return cached.planes
  const camera = projector(frame, aspect)
  const { xyz } = proxy(s)
  const m = camera.matrix.elements
  const planes: Plane[] = []
  function add(row: number, sign: number, depth: number, offset = 0) {
    const x = m[row] * sign + m[3] * depth,
      y = m[row + 4] * sign + m[7] * depth,
      z = m[row + 8] * sign + m[11] * depth
    let min = Infinity
    for (let k = 0; k < xyz.length; k += 3) min = Math.min(min, x * xyz[k] + y * xyz[k + 1] + z * xyz[k + 2])
    planes.push({ x, y, z, margin: min + m[row + 12] * sign + m[15] * depth + offset })
  }
  add(3, 0, 1, -0.05)
  // Already cropped objects may continue to travel across a frame edge.
  const box = camera.bounds(proxy(s), s.origin)
  if (box && box.x + box.width > 0 && box.x < 1 && box.y + box.height > 0 && box.y < 1) {
    for (const [i, v] of [box.x, box.y, 1 - box.x - box.width, 1 - box.y - box.height].entries()) {
      const room = v <= 0.0005 ? 2 * (0.05 - v) : 0
      add(i % 2, [1, -1, -1, 1][i], 1 + room)
    }
  }
  limits.set(s, { frame, aspect, planes })
  return planes
}

export function clipMovement(s: Subject, start: Position, p: Position, frame: Framing, aspect: number): Position {
  const dx = p.x - start.x,
    dy = p.y - start.y,
    dz = p.z - start.z
  if (!Number.isFinite(dx + dy + dz)) return start
  let t = 1
  for (const { x, y, z, margin } of planesFor(s, frame, aspect)) {
    const rate = x * dx + y * dy + z * dz
    if (rate >= 0) continue
    const available = x * start.x + y * start.y + z * start.z + margin
    t = Math.min(t, Math.max(0, available) / -rate)
  }
  // Preserve distant subjects, but keep the workspace navigable.
  if (dz < 0) t = Math.min(t, Math.max(0, start.z - Math.min(-15, 2 * s.origin.z)) / -dz)
  return t === 1 ? { x: p.x, y: p.y, z: p.z } : { x: start.x + t * dx, y: start.y + t * dy, z: start.z + t * dz }
}
