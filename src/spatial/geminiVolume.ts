import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  CapsuleGeometry,
  Group,
  Matrix4,
  Mesh,
  SphereGeometry,
  Vector3,
  type MeshStandardMaterial,
} from 'three'
import { clamp } from '../canvas/camera.ts'
import { batch } from './components.ts'
import { sculpt, type sculptScene } from './geometry.ts'
import type { Subject } from './model.ts'

type Rounded = Mesh<SphereGeometry | CapsuleGeometry, MeshStandardMaterial>

// A smooth union of the existing rounded primitives gives one continuous
// volume for normal integration. Keep hard parts (planes, tubes, rings)
// outside the union so silhouette registration cannot bend them.
function volume(parts: Rounded[], resolution: number) {
  const box = new Box3()
  for (const p of parts) box.expandByObject(p, true)
  const size = box.getSize(new Vector3())
  const longest = Math.max(size.x, size.y, size.z)
  const factor = Math.cbrt(
    12_000_000 / ((size.x / longest + 0.07) * (size.y / longest + 0.07) * (size.z / longest + 0.07)),
  )
  resolution = Math.min(resolution, Math.floor(factor))
  const step = longest / resolution
  if (!(step > 0) || !Number.isFinite(step)) return
  const w = Math.ceil(size.x / step) + 9,
    h = Math.ceil(size.y / step) + 9,
    d = Math.ceil(size.z / step) + 9
  if (w * h * d > 14000000) return
  const origin = box.min.clone().addScalar(-4 * step)
  const distance = new Float32Array(w * h * d).fill(10)
  const blend = resolution * 0.011
  for (const p of parts) {
    const bounds = new Box3().setFromObject(p, true).expandByScalar((blend + 3) * step)
    const lo = bounds.min.sub(origin).divideScalar(step).floor().max(new Vector3())
    const hi = bounds.max
      .sub(origin)
      .divideScalar(step)
      .ceil()
      .min(new Vector3(w - 1, h - 1, d - 1))
    const frame = p.matrixWorld.clone()
    const radius = p.geometry.parameters.radius
    const half = p.geometry instanceof CapsuleGeometry ? p.geometry.parameters.height / 2 : 0
    // Generic part assembly can normalize the local buffer before the
    // object transform. Restore that scale for the analytic distance.
    if (p.geometry.attributes.position instanceof BufferAttribute && p.geometry.attributes.position.version) {
      p.geometry.computeBoundingBox()
      const bounds = p.geometry.boundingBox!
      const scale = bounds
        .getSize(new Vector3())
        .divide(new Vector3(2 * radius, 2 * (half + radius), 2 * radius))
      frame.multiply(new Matrix4().setPosition(bounds.getCenter(new Vector3()))).scale(scale)
    }
    const e = frame.invert().elements
    for (let z = lo.z; z <= hi.z; z++)
      for (let y = lo.y; y <= hi.y; y++)
        for (let x = lo.x; x <= hi.x; x++) {
          const i = x + w * (y + h * z)
          const px = origin.x + x * step,
            py = origin.y + y * step,
            pz = origin.z + z * step
          const a = e[0] * px + e[4] * py + e[8] * pz + e[12]
          let b = e[1] * px + e[5] * py + e[9] * pz + e[13]
          b -= clamp(b, -half, half)
          const c = e[2] * px + e[6] * py + e[10] * pz + e[14]
          const length = Math.sqrt(a * a + b * b + c * c)
          // Convert distance to voxel units by the gradient magnitude.
          const grad = Math.sqrt(
            (a * e[0] + b * e[1] + c * e[2]) ** 2 +
              (a * e[4] + b * e[5] + c * e[6]) ** 2 +
              (a * e[8] + b * e[9] + c * e[10]) ** 2,
          )
          const gap = grad > 1e-8 ? ((length - radius) * length) / (step * grad) : -1
          const old = distance[i],
            t = Math.max(0, blend - Math.abs(old - gap))
          distance[i] = Math.min(old, gap) - (t * t) / (4 * blend)
        }
  }
  // Surface nets. A vertex at the mean zero crossing of each active cell,
  // and a consistently wound quad around each crossing lattice edge.
  const xyz: number[] = [],
    indices: number[] = []
  const cell = new Int32Array(distance.length).fill(-1)
  const strides = [1, w, w * h],
    corners = [0, 1, w, w + 1, w * h, w * h + 1, w * h + w, w * h + w + 1]
  function quad(a: number, b: number, c: number, d: number, flip: boolean) {
    if (Math.min(a, b, c, d) < 0) return
    if (flip) indices.push(a, d, c, a, c, b)
    else indices.push(a, b, c, a, c, d)
  }
  for (let z = 0; z < d - 1; z++)
    for (let y = 0; y < h - 1; y++)
      for (let x = 0; x < w - 1; x++) {
        const i = x + w * (y + h * z)
        const inside = distance[i] < 0
        let mix = false
        for (let k = 1; k < 8; k++)
          if (distance[i + corners[k]] < 0 !== inside) {
            mix = true
            break
          }
        if (!mix) continue
        let sx = 0,
          sy = 0,
          sz = 0,
          n = 0
        const index = (cell[i] = xyz.length / 3)
        for (let axis = 0; axis < 3; axis++) {
          const stride = strides[axis]
          for (let k = 0; k < 8; k++) {
            if (k & (1 << axis)) continue
            const a = distance[i + corners[k]],
              b = distance[i + corners[k] + stride]
            if (a < 0 === b < 0) continue
            const t = a / (a - b)
            sx += axis === 0 ? t : k & 1
            sy += axis === 1 ? t : (k >> 1) & 1
            sz += axis === 2 ? t : (k >> 2) & 1
            n++
          }
          if (distance[i + stride] < 0 !== inside) {
            const u = strides[(axis + 1) % 3],
              v = strides[(axis + 2) % 3]
            quad(index, cell[i - u], cell[i - u - v], cell[i - v], !inside)
          }
        }
        xyz.push(
          origin.x + (x + sx / n) * step,
          origin.y + (y + sy / n) * step,
          origin.z + (z + sz / n) * step,
        )
      }
  if (!indices.length) return
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(xyz), 3))
  geometry.setIndex(new BufferAttribute(new Uint32Array(indices), 1))
  geometry.computeVertexNormals()
  return geometry
}

export function roundedVolume(s: Subject, model: ReturnType<typeof sculptScene>[number], resolution: number) {
  if (s.surface) return
  const { group, materials } = sculpt(s, model.resolution, false)
  group.position.set(0, 0, 0)
  group.updateMatrixWorld(true)
  const shape = group.children[0] as Group
  const rounded = shape.children.filter(
    (m): m is Rounded =>
      m instanceof Mesh && (m.geometry instanceof SphereGeometry || m.geometry instanceof CapsuleGeometry),
  )
  if (!rounded.length) return
  const g = volume(rounded, resolution)
  if (!g) return
  shape.remove(...rounded)
  batch(shape, materials)
  const root = new Group()
  const existing = model.materials.slice(-materials.length)
  group.traverse((m) => {
    if (m instanceof Mesh) m.material = existing[materials.indexOf(m.material)]
  })
  root.add(new Mesh(g, existing[0]), group)
  return { root, count: g.attributes.position.count }
}

// Near an existing rigid surface (a rail, grip or footrest), attenuate
// displacement so a better image outline cannot pull the joint apart.
// Sample the triangles in object space and diffuse a narrow contact band.
export function contactWeights(xyz: Float32Array, indices: Uint32Array, count: number, height: number) {
  const freedom = new Float32Array(count).fill(1)
  if (count * 3 === xyz.length || !(height > 0)) return freedom
  const side = 64
  const box = new Box3().setFromArray(xyz)
  const size = box.getSize(new Vector3())
  const inv = (side - 2) / Math.max(size.x, size.y, size.z)
  const dist = new Float32Array(side ** 3).fill(6)
  function key(x: number, y: number, z: number) {
    return (
      Math.round((x - box.min.x) * inv) +
      side * (Math.round((y - box.min.y) * inv) + side * Math.round((z - box.min.z) * inv))
    )
  }
  for (let i = 0; i < indices.length; i += 3) {
    if (indices[i] < count) continue
    const a = indices[i] * 3,
      b = indices[i + 1] * 3,
      c = indices[i + 2] * 3
    const x = xyz[a],
      y = xyz[a + 1],
      z = xyz[a + 2]
    const u = xyz[b] - x,
      v = xyz[b + 1] - y,
      w = xyz[b + 2] - z
    const s = xyz[c] - x,
      t = xyz[c + 1] - y,
      r = xyz[c + 2] - z
    const n = Math.max(
      1,
      Math.ceil(inv * Math.max(Math.abs(u), Math.abs(v), Math.abs(w), Math.abs(s), Math.abs(t), Math.abs(r))),
    )
    for (let j = 0; j <= n; j++)
      for (let k = 0; k <= n - j; k++) {
        dist[key(x + (j * u + k * s) / n, y + (j * v + k * t) / n, z + (j * w + k * r) / n)] = 0
      }
  }
  for (const step of [1, side, side * side]) {
    for (let i = step; i < dist.length; i++)
      if (Math.floor(i / step) % side) dist[i] = Math.min(dist[i], dist[i - step] + 1)
    for (let i = dist.length - step - 1; i >= 0; i--)
      if (Math.floor(i / step) % side < side - 1) dist[i] = Math.min(dist[i], dist[i + step] + 1)
  }
  for (let i = 0; i < count; i++) {
    const j = i * 3
    const v = clamp(dist[key(xyz[j], xyz[j + 1], xyz[j + 2])] / 5, 0, 1)
    freedom[i] = v * v * (3 - 2 * v)
  }
  // Diffusion removes the block boundaries of the coarse sampling grid.
  const neighbors = new Float32Array(count),
    degree = new Uint32Array(count)
  for (let k = 0; k < 8; k++) {
    neighbors.fill(0)
    for (let i = 0; i < indices.length && indices[i] < count; i++) {
      const a = indices[i],
        b = indices[i % 3 === 2 ? i - 2 : i + 1]
      neighbors[a] += freedom[b]
      if (!k) degree[a]++
    }
    for (let i = 0; i < count; i++) if (degree[i]) freedom[i] = (freedom[i] + neighbors[i] / degree[i]) * 0.5
  }
  return freedom
}
