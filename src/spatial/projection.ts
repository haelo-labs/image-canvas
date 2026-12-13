import { Mesh, Vector3, type Group } from 'three'
import type { Rect } from '../document/model.ts'
import type { Framing, Position, Subject } from './model.ts'
import type { GeometryFeatures, SurfaceMesh } from './evidence.ts'
import { sculpt } from './geometry.ts'
import { far, lens, near } from './lens.ts'
export { lens }

export type ProxyMesh = SurfaceMesh & GeometryFeatures
const dimensions = new WeakMap<Subject, Position>()
export function dimensionsOf(s: Subject) {
  const cached = dimensions.get(s)
  if (cached) return { width: cached.x, height: cached.y, depth: cached.z }
  const { xyz } = proxy(s)
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < xyz.length; i++) {
    min[i % 3] = Math.min(min[i % 3], xyz[i])
    max[i % 3] = Math.max(max[i % 3], xyz[i])
  }
  const [width, height, depth] = max.map((v, i) => v - min[i])
  dimensions.set(s, { x: width, y: height, z: depth })
  return { width, height, depth }
}

const cache = new WeakMap<Subject, ProxyMesh>()

// A cached document can outlive the editor in Undo history. Keep fitted
// parameters, but release regenerable typed arrays when the editor closes.
export function releaseProxies(objects: readonly Subject[]) {
  for (const s of objects) {
    cache.delete(s)
    dimensions.delete(s)
  }
}

// Bake the actual mesh hierarchy, including rotations and anchor offsets.
// Do not retain Three objects, materials, textures or a WebGL context.
export function localMesh(group: Group): SurfaceMesh {
  group.updateWorldMatrix(true, true)
  let vertices = 0,
    indices = 0
  const meshes: Mesh[] = []
  group.traverse((node) => {
    if (!(node instanceof Mesh)) return
    meshes.push(node)
    vertices += node.geometry.attributes.position.count
    indices += (node.geometry.index ?? node.geometry.attributes.position).count
  })
  const xyz = new Float32Array(3 * vertices),
    triangles = new Uint32Array(indices)
  const point = new Vector3(),
    origin = group.getWorldPosition(new Vector3())
  let base = 0,
    cursor = 0
  for (const mesh of meshes) {
    const {
      index,
      attributes: { position },
    } = mesh.geometry
    for (let i = 0; i < position.count; i++) {
      point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld).sub(origin)
      point.toArray(xyz, (base + i) * 3)
    }
    for (let i = 0; i < (index ?? position).count; i++) triangles[cursor++] = base + (index ? index.getX(i) : i)
    base += position.count
  }
  return { xyz, indices: triangles }
}

export function proxy(s: Subject): ProxyMesh {
  const cached = cache.get(s)
  if (cached) return cached
  const model = sculpt(s)
  const mesh = { ...localMesh(model.group), ...model.features }
  cache.set(s, mesh)
  return mesh
}

// Clip in homogeneous coordinates. Simply dropping vertices behind the eye
// loses the true extrema of triangles crossing the near plane.
export type Clip = { x: number; y: number; d: number }
export function clipDepth(vertices: Clip[], limit: number, keepNearer: boolean) {
  const polygon: Clip[] = []
  let a = vertices.at(-1)!
  for (const b of vertices) {
    const inside = keepNearer ? b.d <= limit : b.d >= limit
    if (inside !== (keepNearer ? a.d <= limit : a.d >= limit)) {
      const t = (limit - a.d) / (b.d - a.d)
      polygon.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), d: limit })
    }
    if (inside) polygon.push(b)
    a = b
  }
  return polygon
}

export function clippedTriangle(v: Float64Array, a: number, b: number, c: number) {
  const point = (i: number) => ({ x: v[i], y: v[i + 1], d: v[i + 2] })
  return clipDepth(clipDepth([point(a), point(b), point(c)], near, false), far, true)
}

export function projector(frame: Framing, aspect: number) {
  const view = lens(frame, aspect)
  const e = view.matrix.elements
  // Optional scales let a fitter reuse a single proxy for all trials.
  function bounds(
    mesh: SurfaceMesh,
    p: Position,
    footprint = 1,
    vertical = 1,
    extrema?: number[],
  ): Rect | undefined {
    const { xyz, indices } = mesh
    let l = Infinity,
      t = -Infinity,
      r = -Infinity,
      b = Infinity
    let outside = 0
    for (let i = 0; i < xyz.length; i += 3) {
      const x = p.x + xyz[i] * footprint,
        y = p.y + xyz[i + 1] * vertical,
        z = p.z + xyz[i + 2] * footprint
      const d = e[3] * x + e[7] * y + e[11] * z + e[15]
      if (d < near || d > far) {
        outside++
        continue
      }
      const u = (e[0] * x + e[4] * y + e[8] * z + e[12]) / d
      const v = (e[1] * x + e[5] * y + e[9] * z + e[13]) / d
      if (u < l) {
        l = u
        if (extrema) extrema[1] = i
      }
      if (u > r) {
        r = u
        if (extrema) extrema[3] = i
      }
      if (v > t) {
        t = v
        if (extrema) extrema[0] = i
      }
      if (v < b) {
        b = v
        if (extrema) extrema[2] = i
      }
    }
    if (outside && extrema) return // unsafe fitting trial
    if (outside) {
      const v = coordinates(mesh, p, footprint, vertical)
      for (let i = 0; i < indices.length; i += 3) {
        const a = 3 * indices[i],
          j = 3 * indices[i + 1],
          k = 3 * indices[i + 2]
        const lo = Math.min(v[a + 2], v[j + 2], v[k + 2]),
          hi = Math.max(v[a + 2], v[j + 2], v[k + 2])
        if (hi < near || lo > far || (lo >= near && hi <= far)) continue
        for (const q of clippedTriangle(v, a, j, k)) {
          l = Math.min(l, q.x / q.d)
          r = Math.max(r, q.x / q.d)
          t = Math.max(t, q.y / q.d)
          b = Math.min(b, q.y / q.d)
        }
      }
    }
    if (!Number.isFinite(l + r + t + b)) return
    return { x: (1 + l) / 2, y: (1 - t) / 2, width: (r - l) / 2, height: (t - b) / 2 }
  }
  function coordinates(mesh: SurfaceMesh, p: Position, footprint = 1, vertical = 1) {
    const { xyz } = mesh
    const v = new Float64Array(xyz.length)
    for (let i = 0; i < xyz.length; i += 3) {
      const x = p.x + xyz[i] * footprint,
        y = p.y + xyz[i + 1] * vertical,
        z = p.z + xyz[i + 2] * footprint
      v[i] = e[0] * x + e[4] * y + e[8] * z + e[12]
      v[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]
      v[i + 2] = e[3] * x + e[7] * y + e[11] * z + e[15]
    }
    return v
  }
  return { ...view, bounds, coordinates }
}

export function meshBounds(frame: Framing, aspect: number, s: Subject, p: Position) {
  return projector(frame, aspect).bounds(proxy(s), p)
}

export function projectedAnchors(frame: Framing, aspect: number, s: Subject, p: Position) {
  const { project } = lens(frame, aspect)
  return Object.fromEntries(
    Object.entries(proxy(s).anchors).map(([name, v]) => [
      name,
      project({ x: v.x + p.x, y: v.y + p.y, z: v.z + p.z }),
    ]),
  )
}
