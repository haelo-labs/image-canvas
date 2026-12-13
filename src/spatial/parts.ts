import {
  BoxGeometry,
  BufferGeometry,
  CapsuleGeometry,
  ConeGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  LatheGeometry,
  Shape,
  SphereGeometry,
  Vector2,
  Vector3,
} from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { clamp } from '../canvas/camera.ts'
import { hipRoof } from './architecture.ts'
import type { Components } from './components.ts'
import type { Part, Subject } from './model.ts'

function profile(part: Part) {
  const values = part.profile
  if (!values || values.length % 2 || values.length > 24) return
  const points: Vector2[] = []
  for (let i = 0; i < values.length; i += 2) points.push(new Vector2(values[i] / 100, values[i + 1] / 100))
  return points
}

// Reject degenerate or self-intersecting polygons before triangulation.
function simple(points: Vector2[]) {
  const n = points.length
  if (n < 3) return false
  let area = 0
  const side = (a: Vector2, b: Vector2, c: Vector2) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
  for (let i = 0; i < n; i++) {
    const a = points[i],
      b = points[(i + 1) % n]
    if (a.equals(b)) return false
    area += a.cross(b)
    for (let j = i + 2; j < n; j++) {
      if (!i && j === n - 1) continue
      const c = points[j],
        d = points[(j + 1) % n]
      if (side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0) return false
    }
  }
  return Math.abs(area) > 0.0001
}

function component(part: Part, resolution: number, curvature: number) {
  const N = Math.max(2, Math.round(6 * resolution))
  const points = profile(part)
  switch (part.shape) {
    case 'capsule':
      return new CapsuleGeometry(0.25, 0.5, N, 4 * N).scale(2, 1, 2)
    case 'cone':
      return new ConeGeometry(0.5, 1, 4 * N)
    case 'cylinder':
      return new CylinderGeometry(0.5, 0.5, 1, 4 * N)
    case 'sphere':
      return new SphereGeometry(0.5, 4 * N, 2 * N)
    case 'roof':
      return hipRoof(0, resolution)
    case 'taper':
    case 'patch': {
      const k = part.shape === 'patch' ? 2 * N : 1
      const geometry = new BoxGeometry(1, 1, 1, k, k, 1)
      const p = geometry.attributes.position
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i),
          y = p.getY(i),
          z = p.getZ(i)
        if (part.shape === 'patch') p.setZ(i, z + curvature * (1 - 4 * x * x) * (1 - 4 * y * y))
        else {
          const scale = 1 - (y + 0.5) * 0.65
          p.setXYZ(i, x * scale, y, z * scale)
        }
      }
      geometry.computeVertexNormals()
      return geometry
    }
    case 'lathe':
      if (
        points &&
        points.length >= 2 &&
        points.some((p) => p.x > 0) &&
        points.every((p, i) => !i || p.y > points[i - 1].y)
      ) {
        if (points[0].x) points.unshift(new Vector2(0, points[0].y))
        const last = points.at(-1)!
        if (last.x) points.push(new Vector2(0, last.y))
        return new LatheGeometry(points, 4 * N)
      }
      return new CylinderGeometry(0.5, 0.5, 1, 4 * N)
    case 'extrusion':
      if (points && simple(points))
        return new ExtrudeGeometry(new Shape(points), { depth: 1, bevelEnabled: false })
      return new BoxGeometry()
    case 'roundedBox':
      return new RoundedBoxGeometry(1, 1, 1, Math.max(1, Math.round(resolution)), 0.12)
    case 'box':
      return new BoxGeometry()
  }
}

// A mirror flips triangle winding as well as coordinates. Correct it once so
// picking, rendered front faces and the CPU visibility pass all agree.
function mirrored(original: BufferGeometry) {
  const geometry = original.clone().scale(-1, 1, 1)
  if (!geometry.index) geometry.setIndex(Array.from({ length: geometry.attributes.position.count }, (_, i) => i))
  const index = geometry.index!
  for (let i = 0; i < index.count; i += 3) {
    const j = index.getX(i + 1)
    index.setX(i + 1, index.getX(i + 2))
    index.setX(i + 2, j)
  }
  return geometry
}

export function assemble(s: Subject, kit: Components, resolution: number) {
  const { solid, stone, clay, anchor, support } = kit
  const copies = (p: Part) => Math.round(clamp(p.repeat ?? 1, 1, 6))
  // Reserve every authored component and its mirror before distributing
  // repeats. Even a maximal response builds at most 48 instances per object.
  const limit = 48
  let extra = limit - s.parts.reduce((n, p) => n + (p.mirror ? 2 : 1), 0)
  const instances = s.parts.map((p) => {
    const cost = p.mirror ? 2 : 1
    const more = Math.min(copies(p) - 1, Math.floor(extra / cost))
    extra -= more * cost
    return 1 + more
  })
  const count = limit - extra
  const detail = Math.max(0.25, resolution * Math.min(1, Math.sqrt(9 / count)))
  const seen = new Set<string>()
  for (const [i, part] of s.parts.entries()) {
    const [x, y, z, w, h, d, degrees] = part.values
    let g = component(part, detail, s.structure?.curvature ?? 0.45)
    // Keep every shape within its own requested extents before assembly.
    g.center()
    g.computeBoundingBox()
    const size = g.boundingBox!.getSize(new Vector3())
    if (!(Math.min(size.x, size.y, size.z) > 1e-6)) g = new BoxGeometry()
    else g.scale(1 / size.x, 1 / size.y, 1 / size.z)
    const reflected = part.mirror ? mirrored(g) : undefined
    for (let j = 0; j < instances[i]; j++) {
      const u = x + j * (part.spacing ?? w)
      if (u > 100) break
      const draw = (geometry: BufferGeometry, sign: number) => {
        const dx = (u / 100 - 0.5) * sign
        const dy = y / 100
        const dz = z / 100 - 0.5
        const key = [part.shape, dx, dy, dz, w, h, d, degrees * sign, ...(part.profile ?? [])].join(',')
        if (seen.has(key)) return
        seen.add(key)
        solid(geometry, dx, dy, dz, w / 100, h / 100, d / 100, part.shape === 'roof' ? stone : clay).rotation.z =
          (sign * degrees * Math.PI) / 180
        const name = 'part' + (i + 1) + (j ? 'Copy' + (j + 1) : '') + (sign < 0 ? 'Mirror' : '')
        anchor(name, dx, dy, dz)
        if (degrees === 0 && (part.shape === 'box' || part.shape === 'roundedBox')) {
          const top = count === 1 && s.kind === 'custom' ? 'top' : name + 'Top'
          support(top, dx, dy + h / 200, dz, w / 100, d / 100)
        }
      }
      draw(g, 1)
      if (reflected && u !== 50) draw(reflected, -1)
    }
  }
}
