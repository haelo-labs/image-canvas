import { clamp } from '../canvas/camera.ts'
import type { DepthField } from './evidence.ts'
import { lens, localMesh } from './projection.ts'
import { sculpt } from './geometry.ts'
import { visibility } from './visibility.ts'
import type { Reconstruction, Subject } from './model.ts'

// A ridge already supplies a continuous volume. Cutting a depth grid out
// of it creates holes behind occluders and staircase edges along the crest.
// Instead, regularize the measured front against the existing slopes. Each
// accepted displacement follows a camera ray, keeping the skyline registered.
function landform(
  s: Subject,
  id: number,
  field: DepthField,
  view: ReturnType<typeof lens>,
  rendered: ReturnType<typeof visibility>,
  scene: Reconstruction,
) {
  const { width, height, values, owners, confidence } = field
  const mesh = localMesh(sculpt(s, 1.5).group)
  const { xyz } = mesh
  const origin = s.origin
  let measured = 0
  for (let k = 0; k < xyz.length; k += 3) {
    const above = clamp(xyz[k + 1] / s.height, 0, 1)
    if (above < 0.01) continue
    const p = view.project({ x: origin.x + xyz[k], y: origin.y + xyz[k + 1], z: origin.z + xyz[k + 2] })
    if (!p) continue
    const x = Math.floor(p.x * width),
      y = Math.floor(p.y * height)
    if (x < 0 || y < 0 || x >= width || y >= height) continue
    const i = x + y * width
    if (owners[i] !== id || rendered.ids[i] !== id || Math.abs(p.depth / rendered.depth[i] - 1) > 0.025) continue
    let weight = 0,
      sum = 0
    for (let v = Math.max(y - 2, 0); v <= Math.min(height - 1, y + 2); v++)
      for (let u = Math.max(x - 2, 0); u <= Math.min(width - 1, x + 2); u++) {
        const j = v * width + u
        if (
          owners[j] !== id ||
          rendered.ids[j] !== id ||
          confidence[j] < 0.5 ||
          Math.abs(values[j] / values[i] - 1) > 0.06
        )
          continue
        const w = confidence[j] / (1 + (u - x) ** 2 + (v - y) ** 2)
        sum += w * (values[j] - rendered.depth[j])
        weight += w
      }
    if (weight < 2) continue
    const limit = Math.min(0.18 * s.depth, 0.07 * p.depth)
    const offset = clamp(sum / weight, -limit, limit) * Math.min(0.72, above * 3)
    const q = view.unproject(p.x, p.y, p.depth + offset)
    xyz[k] = q.x - origin.x
    xyz[k + 1] = Math.max(0, q.y - origin.y)
    xyz[k + 2] = q.z - origin.z
    measured++
  }
  if (measured < 60) return
  const candidate = { ...s, surface: mesh }
  const trial = visibility({ ...scene, objects: [candidate] }, [origin], scene.original, width, height)
  let before = 0,
    after = 0
  for (let i = 0; i < values.length; i++) {
    if (owners[i] !== id || rendered.ids[i] !== id || confidence[i] < 0.5) continue
    before += Math.min(0.2, Math.abs(rendered.depth[i] / values[i] - 1))
    after += Math.min(0.2, Math.abs(trial.depth[i] / values[i] - 1))
  }
  if (after < 0.98 * before) return candidate
}

function relief(s: Subject, id: number, field: DepthField, view: ReturnType<typeof lens>) {
  const { width, height, values, confidence, owners } = field
  const { box } = s
  const left = Math.floor(box.x * width),
    top = Math.floor(box.y * height)
  const right = Math.min(width, Math.ceil((box.x + box.width) * width)) - 1
  const bottom = Math.min(height, Math.ceil((box.y + box.height) * height)) - 1
  if (right - left < 10 || bottom - top < 10) return
  const centre = view.depthAt(s.origin)
  const belongs = (i: number) =>
    owners[i] === id && confidence[i] >= 0.42 && values[i] > 0 && Math.abs(values[i] / centre - 1) < 0.4

  // A measured skyline can extend beyond the template. Grow only along
  // continuous depth inside the observation and never through another ID.
  const mask = new Uint8Array(values.length)
  const queue = new Uint32Array((right - left + 1) * (bottom - top + 1))
  let size = 0
  for (let y = top; y <= bottom; y++)
    for (let x = left; x <= right; x++) {
      const i = y * width + x
      if (!belongs(i)) continue
      mask[i] = 1
      queue[size++] = i
    }
  if (size < Math.max(70, 0.16 * queue.length)) return
  const seeds = size
  for (let q = 0; q < size; q++) {
    const i = queue[q],
      x = i % width,
      y = Math.floor(i / width)
    function add(k: number) {
      if (
        mask[k] ||
        owners[k] ||
        confidence[k] < 0.5 ||
        Math.abs(values[k] / centre - 1) > 0.3 ||
        Math.abs(values[k] / values[i] - 1) > 0.05
      )
        return
      mask[k] = 1
      queue[size++] = k
    }
    if (x > left) add(i - 1)
    if (x < right) add(i + 1)
    if (y > top) add(i - width)
    if (y < bottom) add(i + width)
  }
  if (size > seeds * 3) return

  // Keep the grid at native resolution for small features. For larger
  // regions, inspect skipped samples before accepting a coarser triangle.
  const columns = Math.min(64, right - left + 1),
    rows = Math.min(64, bottom - top + 1)
  const cells = columns * rows
  const depths = new Float32Array(cells),
    source = new Uint32Array(cells)
  const valid: number[] = []
  for (let j = 0; j < rows; j++)
    for (let k = 0; k < columns; k++) {
      const x = left + Math.round(((right - left) * k) / (columns - 1))
      const y = top + Math.round(((bottom - top) * j) / (rows - 1))
      const i = x + width * y,
        v = k + j * columns
      if (!mask[i]) continue
      let sum = 3 * values[i],
        weight = 3
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const n = i + dx + dy * width
          if (x + dx < left || x + dx > right || !mask[n] || Math.abs(values[n] / values[i] - 1) > 0.035) continue
          sum += values[n] * confidence[n]
          weight += confidence[n]
        }
      depths[v] = sum / weight
      source[v] = i
      valid.push(depths[v])
    }
  valid.sort((a, b) => a - b)
  // Flat or incoherent maps carry less shape information than a solid
  // procedural fallback. Never replace that fallback with a billboard.
  if (valid.length < 60 || valid[Math.floor(valid.length * 0.9)] < 1.035 * valid[Math.floor(valid.length * 0.1)])
    return

  const triangles: number[] = []
  function triangle(a: number, b: number, c: number) {
    const lo = Math.min(depths[a], depths[b], depths[c])
    const hi = Math.max(depths[a], depths[b], depths[c])
    if (!lo || hi > lo * 1.065) return
    const l = Math.min(source[a] % width, source[b] % width, source[c] % width)
    const r = Math.max(source[a] % width, source[b] % width, source[c] % width)
    const t = Math.floor(Math.min(source[a], source[b], source[c]) / width)
    const f = Math.floor(Math.max(source[a], source[b], source[c]) / width)
    if (r - l > 1 || f - t > 1) {
      for (let y = t; y <= f; y++)
        for (let x = l; x <= r; x++) {
          const i = x + width * y
          if (!mask[i] || values[i] > lo * 1.08 || values[i] < hi * 0.92) return
        }
    }
    triangles.push(a, b, c)
  }
  for (let j = 1; j < rows; j++)
    for (let k = 1; k < columns; k++) {
      const d = j * columns + k,
        c = d - 1,
        b = d - columns,
        a = b - 1
      if (Math.abs(depths[a] - depths[d]) < Math.abs(depths[b] - depths[c])) {
        triangle(a, c, d)
        triangle(a, d, b)
      } else {
        triangle(a, c, b)
        triangle(c, d, b)
      }
    }
  if (triangles.length / 3 < 1.3 * valid.length) return

  // Seal each visible patch along the same rays, using a smoother rear.
  // Omit orphan vertices, which would otherwise corrupt projected bounds.
  const thick = clamp(s.depth * (s.observation?.strategy === 'hybrid' ? 0.7 : 0.45), 0.035 * centre, 0.18 * centre)
  const vertices: number[] = [],
    indices: number[] = [],
    edges = new Set<number>()
  const remap = new Int32Array(cells).fill(-1)
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity
  function vertex(i: number) {
    if (remap[i] !== -1) return remap[i]
    const x = ((source[i] % width) + 0.5) / width,
      y = (Math.floor(source[i] / width) + 0.5) / height
    const d = depths[i],
      rear = d + thick + clamp((centre - d) * 0.55, -0.5 * thick, thick)
    remap[i] = vertices.length / 3
    for (const z of [d, rear]) {
      const p = view.unproject(x, y, z)
      vertices.push(p.x, p.y, p.z)
      minX = Math.min(minX, p.x)
      maxX = Math.max(maxX, p.x)
      minY = Math.min(minY, p.y)
      maxY = Math.max(maxY, p.y)
      minZ = Math.min(minZ, p.z)
      maxZ = Math.max(maxZ, p.z)
    }
    return remap[i]
  }
  const stride = 2 * cells
  function edge(a: number, b: number) {
    if (!edges.delete(b * stride + a)) edges.add(a * stride + b)
  }
  for (let k = 0; k < triangles.length; k += 3) {
    const a = vertex(triangles[k]),
      b = vertex(triangles[k + 1]),
      c = vertex(triangles[k + 2])
    indices.push(a, b, c, a + 1, c + 1, b + 1)
    edge(a, b)
    edge(b, c)
    edge(c, a)
  }
  for (const key of edges) {
    const a = Math.floor(key / stride),
      b = key % stride
    indices.push(b, a, a + 1, b, a + 1, b + 1)
  }
  if (indices.length > 24_000 * 3) return
  const origin = { x: (minX + maxX) / 2, y: minY, z: (minZ + maxZ) / 2 }
  if (!Number.isFinite(origin.x + origin.y + origin.z) || view.depthAt(origin) > 60) return
  for (let i = 0; i < vertices.length; i += 3) {
    vertices[i] -= origin.x
    vertices[i + 1] -= origin.y
    vertices[i + 2] -= origin.z
  }
  for (let i = seeds; i < size; i++) owners[queue[i]] = id
  return {
    ...s,
    origin,
    width: maxX - minX,
    height: maxY - minY,
    depth: maxZ - minZ,
    surface: { xyz: new Float32Array(vertices), indices: new Uint32Array(indices) },
  }
}

export function buildSurfaces(scene: Reconstruction): Reconstruction {
  if (!scene.field) return scene
  const field = { ...scene.field, owners: scene.field.owners.slice() }
  const view = lens(scene.original, scene.aspect)
  const objects = scene.objects.slice()
  // Keep posed, explicitly supported and architectural solids intact. Only
  // spend the bounded relief budget on large, independently movable masses.
  const candidates = objects.flatMap((s, i) => {
    if (s.surface || !['terrain', 'tree', 'conifer', 'custom'].includes(s.kind)) return []
    if (s.observation ? s.observation.strategy === 'solid' : s.kind !== 'terrain') return []
    const id = s.observation?.id
    if (scene.relations?.some((r) => (r.a === id || r.b === id) && r.kind !== 'inFrontOf' && r.kind !== 'behind'))
      return []
    return [{ i, area: s.box.width * s.box.height }]
  })
  if (!candidates.length) return scene
  // Prefer a complete solid whenever it already explains the observed
  // surface and silhouette. A gridded approximation would lose fine detail.
  const rendered = visibility(
    scene,
    objects.map((s) => s.origin),
    scene.original,
    field.width,
    field.height,
  )
  const agreement = new Uint32Array(objects.length)
  for (let k = 0; k < rendered.ids.length; k++) {
    const id = rendered.ids[k]
    if (id && field.owners[k] === id && Math.abs(field.values[k] / rendered.depth[k] - 1) < 0.02)
      agreement[id - 1]++
  }
  let triangles = 0
  for (const { i } of candidates.sort((a, b) => b.area - a.area)) {
    if (triangles > 76_000) break
    if (agreement[i] >= 0.93 * rendered.objects[i].visible) continue
    const s = objects[i]
    const result =
      s.kind === 'terrain' && !s.parts.length
        ? landform(s, i + 1, field, view, rendered, scene)
        : relief(s, i + 1, field, view)
    if (!result) continue
    triangles += result.surface.indices.length / 3
    objects[i] = result
  }
  return triangles ? { ...scene, objects, field } : scene
}
