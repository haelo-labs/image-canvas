import { clamp } from '../canvas/camera.ts'
import type { Position, Reconstruction, Subject } from './model.ts'
import { edges } from './fit.ts'
import { projector, proxy } from './projection.ts'
import { visibility } from './visibility.ts'
import { plus, minus, dot } from './support.ts'
import { solve, type Equation } from './least-squares.ts'

// Dilation about the camera preserves the entire silhouette, even with an
// off-axis lens. Independent translation and modest architectural height
// adjustment can trade a little reprojection accuracy for physical contacts.
function uncertainty(s: Subject) {
  const size = clamp(Math.max(s.height, s.width), 0.3, 5)
  const stretch = ['stairs', 'platform', 'building', 'pagoda', 'wall', 'fence'].includes(s.kind)
  const trust = s.observation?.confidence ?? 0.85
  return [0.105 - trust * 0.05, size * 0.055, size * 0.055, size * 0.065, stretch ? 0.055 : 0]
}

export function spatialSystem(scene: Reconstruction, baseline: Reconstruction) {
  const { objects, original, aspect } = scene
  const camera = projector(original, aspect)
  const e = camera.matrix.elements
  const forward = { x: e[3], y: e[7], z: e[11] }
  const sigma = objects.map(uncertainty)
  const rows: Equation[] = []
  const active = new Set<number>()
  const reference = baseline.field && surfaceError(baseline, true)

  // Project a difference of two world anchors along the specified direction.
  // Index -1 denotes a fixed world point. The coefficients map all variables
  // into units of measurement uncertainty.
  function add(
    i: number,
    a: Position,
    j: number,
    b: Position,
    n: Position,
    tolerance: number,
    margin = 0,
    limit = false,
  ) {
    const terms: Equation['terms'] = []
    function point(k: number, v: Position, sign: number) {
      if (k < 0) return v
      active.add(k)
      const p = plus(objects[k].origin, v)
      const values = [dot(minus(p, original.eye), n), n.x, n.y, n.z, v.y * n.y]
      values.forEach((value, l) => {
        if (value && sigma[k][l]) terms.push([5 * k + l, (sign * value * sigma[k][l]) / tolerance])
      })
      return p
    }
    const offset = (dot(minus(point(i, a, 1), point(j, b, -1)), n) + margin) / tolerance
    const row = { terms, offset, limit }
    rows.push(row)
    return row
  }

  // Use the two actual front surfaces where their silhouettes overlap.
  // Cache an isolated low-resolution depth pass per involved object only.
  const ranges = new Map<number, Float32Array>()
  const w = Math.max(1, Math.round(128 * Math.min(aspect, 1)))
  const h = Math.max(1, Math.round(128 * Math.min(1 / aspect, 1)))
  function range(i: number) {
    const cached = ranges.get(i)
    if (cached) return cached
    const positions = objects.map((s, j) => (i === j ? s.origin : null))
    const { depth } = visibility(scene, positions, original, w, h)
    ranges.set(i, depth)
    return depth
  }
  function overlap(i: number, j: number) {
    const a = range(i),
      b = range(j),
      pixels: number[] = []
    for (let k = 0; k < a.length; ++k) if (Number.isFinite(a[k] + b[k])) pixels.push(k)
    if (pixels.length < 4) return
    pixels.sort((p, q) => a[p] - b[p] - (a[q] - b[q]))
    const k = pixels[pixels.length >> 1]
    const u = ((k % w) + 0.5) / w,
      v = (Math.floor(k / w) + 0.5) / h
    return [
      minus(camera.unproject(u, v, a[k]), objects[i].origin),
      minus(camera.unproject(u, v, b[k]), objects[j].origin),
    ]
  }

  function imageConstraints(i: number, fitResiduals: boolean) {
    const s = objects[i],
      mesh = proxy(s),
      obs = s.observation
    const weight = Math.max(0.35, obs?.confidence ?? 0.85)
    // Each observed screen coordinate defines a plane through the eye.
    // Constrain the actual extremal vertex along that plane. For crops only
    // motion that exposes a previously truncated edge is penalized.
    function screen(a: Position, horizontal: boolean, value: number, tolerance: number, side = 0) {
      const k = horizontal ? 0 : 1,
        ndc = horizontal ? 2 * value - 1 : 1 - 2 * value
      const sign = side || 1
      const normal = {
        x: sign * (e[k] - ndc * forward.x),
        y: sign * (e[k + 4] - ndc * forward.y),
        z: sign * (e[k + 8] - ndc * forward.z),
      }
      const d = camera.depthAt(plus(s.origin, a))
      if (d > 0.025) add(i, a, -1, original.eye, normal, 2 * d * tolerance, 0, !!side)
    }
    const indices: number[] = []
    const box = camera.bounds(mesh, s.origin, 1, 1, indices)
    if (!box) return
    const { width, height } = s.box
    const bounds = edges(s.box),
      current = edges(box)
    indices.forEach((k, edge) => {
      const status = obs?.edges[edge]
      if (k < 0 || status === 'hidden') return
      const horizontal = edge % 2 === 1
      const local = { x: mesh.xyz[k], y: mesh.xyz[k + 1], z: mesh.xyz[k + 2] }
      const side = status === 'cropped' ? [-1, 1, 1, -1][edge] : 0
      const tolerance = 0.0025 / (horizontal ? aspect : 1) + 0.014 * (horizontal ? width : height)
      // Preserve residuals of the preceding shape fit. A template mismatch
      // must not become an artificial translation of the entire assembly.
      screen(local, horizontal, side ? bounds[edge] : current[edge], tolerance / weight, side)
    })
    if (!fitResiduals) return
    for (const point of obs?.landmarks ?? []) {
      const a = mesh.anchors[point.name]
      if (!a || point.inferred || point.end || point.confidence < 0.55) continue
      const current = camera.project(plus(s.origin, a))
      if (!current || Math.hypot((current.x - point.x) * aspect, current.y - point.y) > 0.06) continue
      const tolerance = 0.005 / (weight * point.confidence)
      screen(a, true, point.x, tolerance / aspect)
      screen(a, false, point.y, tolerance)
    }
  }

  function result(fitResiduals = true) {
    const initial = rows.length
    // A group means one rigid assembly, not an instruction to put every
    // member at the same height. Share fractional range corrections while
    // retaining freedom for contact, displacement and measured depth.
    const groups = new Map<number, number>()
    for (const i of active) {
      const obs = objects[i].observation
      if (!obs?.group || obs.confidence < 0.6 || !objects[i].footprintRatio) continue
      const j = groups.get(obs.group)
      if (j === undefined) groups.set(obs.group, i)
      else
        rows.push({
          offset: 0,
          terms: [
            [5 * i, sigma[i][0] / 0.045],
            [5 * j, -sigma[j][0] / 0.045],
          ],
        })
    }
    active.forEach((i) => {
      imageConstraints(i, fitResiduals)
      // One robust depth observation per solid, regardless of pixel area.
      // Keep optical ranges tied to visible material, not the footprint.
      const readings = reference?.[i].samples
      if (!fitResiduals || objects[i] !== baseline.objects[i] || !readings || readings.length < 12) return
      readings.sort((a, b) => a.measured / a.depth - b.measured / b.depth)
      const sample = readings[readings.length >> 1]
      const local = minus(camera.unproject(sample.u, sample.v, sample.depth), objects[i].origin)
      add(i, local, -1, original.eye, forward, 0.045 * sample.depth, -sample.measured)
    })
    const x = solve(rows, objects.length * 5)
    rows.length = initial
    return objects.map((s, i) => {
      if (!active.has(i)) return s
      const [ds, dx, dy, dz, dh] = sigma[i].map((sd, k) => sd * x[i * 5 + k])
      if (Math.max(Math.abs(ds), Math.abs(dx), Math.abs(dy), Math.abs(dz), Math.abs(dh)) < 1e-6) return s
      const scale = 1 + ds,
        p = minus(s.origin, original.eye)
      const origin = plus(original.eye, { x: p.x * scale + dx, y: p.y * scale + dy, z: p.z * scale + dz })
      const depth = camera.depthAt(origin)
      if (!(depth >= 0.3 && depth <= 60)) return s
      return { ...s, origin, width: s.width * scale, depth: s.depth * scale, height: s.height * (scale + dh) }
    })
  }
  return { add, result, forward, reference, overlap }
}

// An independent final check on depth and silhouette evidence. Samples are
// held out of the linear system. Reject a solution that fabricates contact
// by losing registration with confident surface pixels.
type Reading = { u: number; v: number; depth: number; measured: number }
function surfaceError(scene: Reconstruction, collect = false) {
  const field = scene.field!
  const scale = Math.min(1, 192 / Math.max(field.width, field.height))
  const width = Math.max(1, Math.round(field.width * scale)),
    height = Math.max(1, Math.round(field.height * scale))
  const rendered = visibility(
    scene,
    scene.objects.map((s) => s.origin),
    scene.original,
    width,
    height,
  )
  const scores = scene.objects.map(() => ({ sum: 0, count: 0, samples: [] as Reading[] }))
  for (let i = 0; i < rendered.ids.length; ++i) {
    const x = Math.floor((((i % width) + 0.5) * field.width) / width)
    const y = Math.floor(((Math.floor(i / width) + 0.5) * field.height) / height)
    const k = y * field.width + x,
      owner = field.owners[k]
    if (!owner || field.confidence[k] < 0.6 || !Number.isFinite(field.values[k]) || field.values[k] <= 0) continue
    const score = scores[owner - 1]
    if (!score) continue
    // Interleaved spatial samples keep the validation set independent.
    if ((Math.floor(i / width) + (i % width)) % 2 === 0) {
      if (collect && rendered.ids[i] === owner && Math.abs(rendered.depth[i] / field.values[k] - 1) < 0.12) {
        score.samples.push({
          u: ((i % width) + 0.5) / width,
          v: (Math.floor(i / width) + 0.5) / height,
          depth: rendered.depth[i],
          measured: field.values[k],
        })
      }
      continue
    }
    score.sum += rendered.ids[i] === owner ? Math.min(0.4, Math.abs(rendered.depth[i] / field.values[k] - 1)) : 0.4
    score.count++
  }
  return scores
}

export function plausible(
  before: Reconstruction,
  after: Reconstruction,
  reference?: ReturnType<typeof surfaceError>,
) {
  const camera = projector(before.original, before.aspect)
  for (let i = 0; i < before.objects.length; ++i) {
    const a = before.objects[i],
      b = after.objects[i]
    if (a === b) continue
    const start = camera.bounds(proxy(a), a.origin)
    const end = camera.bounds(proxy(b), b.origin)
    if (!end || !start) return false
    const initial = edges(start),
      observed = edges(a.box)
    const maximum = 0.012 + 0.07 * Math.max(a.box.height, a.box.width * before.aspect)
    for (const [j, value] of edges(end).entries()) {
      const status = a.observation?.edges[j]
      if (status === 'hidden') continue
      const error = (v: number) =>
        status === 'cropped' ? Math.max(0, (v - observed[j]) * (j < 2 ? 1 : -1)) : Math.abs(v - observed[j])
      if ((error(value) - error(initial[j])) * (j % 2 ? before.aspect : 1) > maximum) return false
    }
  }
  if (!reference) return true
  const updated = surfaceError(after)
  return reference.every(({ count, sum }, i) => count < 20 || updated[i].sum <= sum + count * 0.055)
}
