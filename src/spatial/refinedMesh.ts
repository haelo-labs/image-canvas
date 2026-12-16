import {
  BufferAttribute,
  BufferGeometry,
  Matrix3,
  Mesh,
  Vector3,
  type Group,
  type MeshStandardMaterial,
} from 'three'
import { clamp } from '../canvas/camera.ts'
import type { DetailField } from './detailField.ts'
import type { SurfaceMesh } from './evidence.ts'
import type { Reconstruction } from './model.ts'
import { projector } from './projection.ts'

// Keep the exact original edges of any measured holes. Even a midpoint
// rounded to float32 can cover a different pixel on a finely aligned edge.
function boundary({ xyz, indices }: SurfaceMesh) {
  const stride = xyz.length / 3
  const open = new Set<number>()
  for (let j = 0; j < indices.length; j++) {
    const a = indices[j],
      b = indices[j % 3 === 2 ? j - 2 : j + 1]
    const key = Math.min(a, b) * stride + Math.max(a, b)
    if (!open.delete(key)) open.add(key)
  }
  const pinned = new Uint8Array(stride)
  for (const key of open) pinned[Math.floor(key / stride)] = pinned[key % stride] = 1
  return pinned
}

// Split existing triangles in object space. LocalMesh and the attributes
// below use the same traversal order. Never connect separate surfaces,
// rebuild a hidden side, or lose a component's original clay material.
function attributes(root: Group, count: number) {
  const materials: MeshStandardMaterial[] = []
  const ends: number[] = []
  const normal = new Vector3(),
    matrix = new Matrix3()
  const normals = new Float32Array(count * 3)
  let cursor = 0,
    end = 0
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return
    const {
      index,
      attributes: { position, normal: original },
    } = node.geometry
    matrix.getNormalMatrix(node.matrixWorld)
    for (let i = 0; i < position.count; i++) {
      normal.fromBufferAttribute(original, i).applyNormalMatrix(matrix).toArray(normals, cursor)
      cursor += 3
    }
    end += (index ?? position).count
    ends.push(end)
    materials.push(node.material)
  })
  return { normals, materials, ends }
}

export function subdivide(
  scene: Reconstruction,
  index: number,
  root: Group,
  base: SurfaceMesh,
  field: DetailField,
  budget: number,
) {
  const s = scene.objects[index]
  const {
    offset,
    raster: { ids, depth, width: w, height: h },
  } = field
  const camera = projector(scene.original, scene.aspect)
  const { eye } = scene.original
  const original = base.xyz.length / 3
  const pinned = s.surface && boundary(base)
  const { normals, materials, ends } = attributes(root, original)
  const geometry = new BufferGeometry()
  const xy = camera.coordinates(base, s.origin)
  const positions = Array.from(base.xyz),
    shading = Array.from(normals)
  const faces: number[] = [],
    x: number[] = [],
    y: number[] = [],
    z: number[] = [],
    delta: number[] = []
  // A continuous spacing function prevents narrow triangles from bouncing
  // between two different subdivision thresholds along a depth boundary.
  const proximity = new Uint16Array(ids.length).fill(w + h)
  for (let i = 0; i < proximity.length; i++) {
    if (ids[i] === index + 1 && Math.abs(offset[i]) > 0.00025 * depth[i]) proximity[i] = 0
    else proximity[i] = Math.min(i % w ? proximity[i - 1] + 1 : w + h, i >= w ? proximity[i - w] + 1 : w + h)
  }
  for (let i = proximity.length - 1; i >= 0; i--) {
    if ((i + 1) % w) proximity[i] = Math.min(proximity[i], proximity[i + 1] + 1)
    if (i + w < proximity.length) proximity[i] = Math.min(proximity[i], proximity[i + w] + 1)
  }
  const pitch = s.surface ? 4 : clamp(4 + base.indices.length / 12_000, 4, 9)
  const spacing: number[] = []
  const midpoints = new Map<number, number>()
  const stride = original + budget + 1

  // The displacement is sampled only on the nearest point of this exact
  // subject. Feather at depth breaks and protect the top and support plane.
  function sample(u: number, v: number, distance: number) {
    if (!(u >= 1 && v >= 1 && u < w - 2 && v < h - 2 && distance > 0)) return 0
    const k = Math.floor(u) + Math.floor(v) * w
    const dx = u - Math.floor(u),
      dy = v - Math.floor(v)
    let sum = 0
    for (let b = 0; b < 2; b++)
      for (let a = 0; a < 2; a++) {
        const i = k + a + b * w
        if (ids[i] !== index + 1 || Math.abs(depth[i] / distance - 1) > 0.006) return 0
        sum += (a ? dx : 1 - dx) * (b ? dy : 1 - dy) * offset[i]
      }
    return sum
  }
  function point(u: number, v: number, distance: number) {
    const above = positions[3 * x.length + 1] / s.height
    const fade = clamp((Math.min(above, 1 - above) - 0.025) * 20, 0, 1)
    const col = clamp(Math.round(u), 0, w - 1),
      row = clamp(Math.round(v), 0, h - 1)
    spacing.push(pitch + 0.32 * (proximity[row * w + col] + Math.abs(u - col) + Math.abs(v - row)))
    x.push(u)
    y.push(v)
    z.push(distance)
    delta.push(fade * sample(u, v, distance))
  }
  for (let j = 0; j < xy.length; j += 3) {
    const d = xy[j + 2]
    point(((1 + xy[j] / d) * w) / 2 - 0.5, ((1 - xy[j + 1] / d) * h) / 2 - 0.5, d)
  }
  // Subtract the interpolated coarse correction on surveyed patches.
  // This preserves the measurements and avoids dimples at pinned vertices.
  const trend = s.surface ? delta.slice() : undefined

  // Decisions depend only on the edge, never on its third vertex. Adjacent
  // triangles therefore split identically, even across duplicated UV seams.
  function cost(a: number, b: number) {
    if (pinned?.[a] || pinned?.[b]) return 0
    if (z[a] <= 0.025 || z[b] <= 0.025) return 0
    const size = (x[a] - x[b]) ** 2 + (y[a] - y[b]) ** 2
    return size > Math.min(spacing[a], spacing[b]) ** 2 ? size : 0
  }
  function split(a: number, b: number, c: number, level = 0): boolean {
    const ab = cost(a, b),
      bc = cost(b, c),
      ca = cost(c, a)
    if (!ab && !bc && !ca) {
      faces.push(a, b, c)
      return true
    }
    // Reject the whole candidate on overflow instead of truncating a seam.
    if (--budget < 0 || level >= 32) return false
    if (bc > ab && bc >= ca) [a, b, c] = [b, c, a]
    else if (ca > ab) [a, b, c] = [c, a, b]
    const key = Math.min(a, b) * stride + Math.max(a, b)
    let mid = midpoints.get(key)
    if (mid === undefined) {
      mid = x.length
      midpoints.set(key, mid)
      for (let axis = 0; axis < 3; axis++) {
        positions.push((positions[3 * a + axis] + positions[3 * b + axis]) * 0.5)
        shading.push((shading[3 * a + axis] + shading[3 * b + axis]) * 0.5)
      }
      const t = z[b] / (z[a] + z[b])
      point(x[a] + t * (x[b] - x[a]), y[a] + t * (y[b] - y[a]), (z[a] + z[b]) / 2)
      if (trend) trend.push((trend[a] + trend[b]) / 2)
    }
    return split(a, mid, c, level + 1) && split(mid, b, c, level + 1)
  }

  let cursor = 0
  for (const [part, end] of ends.entries()) {
    const start = faces.length
    for (; cursor < end; cursor += 3) {
      const t = base.indices
      if (!split(t[cursor], t[cursor + 1], t[cursor + 2])) return
    }
    geometry.addGroup(start, faces.length - start, part)
  }
  // Preserve smooth authored normals. Add only the change in geometric
  // normal caused by the offset, including on non-indexed bevels.
  const xyz = new Float32Array(positions),
    indices = new Uint32Array(faces)
  geometry.setAttribute('position', new BufferAttribute(xyz, 3))
  geometry.setIndex(new BufferAttribute(indices, 1))
  geometry.computeVertexNormals()
  const old = geometry.attributes.normal.array.slice()
  let adjusted = 0
  for (let i = 0; i < x.length; i++) {
    if (!delta[i]) continue
    const shift = trend ? clamp(delta[i] - trend[i], Math.min(0, delta[i]), Math.max(0, delta[i])) : delta[i]
    const t = shift / z[i]
    if (Math.abs(t) > 0.0001) adjusted++
    xyz[i * 3] += (xyz[i * 3] + s.origin.x - eye.x) * t
    xyz[i * 3 + 1] += (xyz[i * 3 + 1] + s.origin.y - eye.y) * t
    xyz[i * 3 + 2] += (xyz[i * 3 + 2] + s.origin.z - eye.z) * t
  }
  if (adjusted < 12) return
  geometry.computeVertexNormals()
  const next = geometry.attributes.normal.array
  for (let i = 0; i < next.length; i++) next[i] += shading[i] - old[i]
  geometry.normalizeNormals()
  const mesh = new Mesh(geometry, materials)
  mesh.castShadow = mesh.receiveShadow = true
  return { mesh, xyz, indices, adjusted, added: (indices.length - base.indices.length) / 3 }
}
