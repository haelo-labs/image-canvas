import type { Framing, Placements, Reconstruction } from './model.ts'
import { lens } from './projection.ts'
import { visibility } from './visibility.ts'
import { dot, minus } from './support.ts'

export interface Reprojection {
  width: number
  height: number
  source: Float32Array // source UV per destination pixel, or (-1,-1)
  newlyRevealed: Uint8Array // conservative mask, also includes unreliable or missing samples
  coverage: number
  accepted: boolean
  regions?: { id: number; coverage: number; samples: number }[]
}

function smallChange(from: Framing, to: Framing) {
  const a = minus(from.target, from.eye),
    b = minus(to.target, to.eye)
  const d = minus(from.eye, to.eye)
  const radius = Math.sqrt(dot(a, a))
  return (
    dot(a, b) > Math.cos((24 * Math.PI) / 180) * radius * Math.sqrt(dot(b, b)) &&
    Math.sqrt(dot(d, d)) <= 0.35 * radius &&
    Math.abs(Math.log(to.focal / from.focal)) < 0.3 &&
    Math.abs((to.roll ?? 0) - (from.roll ?? 0)) < 0.35
  )
}

// Forward-warp the measured grid, splitting triangles at depth jumps. Both
// cameras' ID buffers reject occluded and deleted source material. Reference
// mode checks individual surfaces before we read any source color.
export function reprojection(
  scene: Reconstruction,
  positions: Placements,
  frame: Framing,
  edge = 320,
  usage: 'diagnostic' | 'reference' = 'diagnostic',
): Reprojection | undefined {
  const { field, original, objects, aspect } = scene
  if (
    !field ||
    !smallChange(original, frame) ||
    positions.length !== objects.length ||
    !Number.isInteger(edge) ||
    edge < 16 ||
    edge > 768 ||
    !(aspect > 0)
  )
    return
  const { width: w, height: h, values, owners, confidence } = field
  const n = w * h
  if (
    !Number.isInteger(w) ||
    !Number.isInteger(h) ||
    Math.min(w, h) < 3 ||
    Math.max(w, h) > 384 ||
    Math.abs(w / h / aspect - 1) > 0.04 ||
    [values, owners, confidence].some((a) => a.length !== n)
  )
    return
  const width = Math.max(1, Math.round(edge * Math.min(aspect, 1)))
  const height = Math.max(1, Math.round(edge * Math.min(1 / aspect, 1)))
  const before = visibility(
    scene,
    objects.map((s) => s.origin),
    original,
    w,
    h,
  )
  const after = visibility(scene, positions, frame, width, height)
  const strict = usage === 'reference'
  const from = lens(original, aspect),
    to = lens(frame, aspect)
  const delta = positions.map((p, i) => p && minus(p, objects[i].origin))
  const vacated = objects.flatMap((s, i) => {
    const d = delta[i]
    return !d || dot(d, d) >= 1e-6 ? [{ ...s.box, id: i + 1 }] : []
  })
  const residual = strict ? 0.045 : 0.1
  // Refuse the unknown world (including the sky), mixed-depth boundaries,
  // stale content within old edit footprints and conflicting layer evidence.
  function supported(i: number, id: number, u: number, v: number) {
    if (!id || confidence[i] < 0.82 || i % w === 0 || i % w === w - 1 || i < w || i >= n - w) return false
    for (const k of [i - 1, i + 1, i - w, i + w])
      if (
        owners[k] !== id ||
        before.ids[k] !== id ||
        confidence[k] < 0.75 ||
        Math.abs(values[k] / values[i] - 1) > 0.035
      )
        return false
    const { silhouettes } = scene
    const measured =
      silhouettes?.ids[
        Math.floor(v * silhouettes.height) * silhouettes.width + Math.floor(u * silhouettes.width)
      ]
    if (measured && measured !== id) return false
    return !vacated.some(
      (r) =>
        r.id !== id &&
        u >= r.x - 1 / w &&
        v >= r.y - 1 / h &&
        u <= r.x + r.width + 1 / w &&
        v <= r.y + r.height + 1 / h,
    )
  }
  const x = new Float64Array(n),
    y = new Float64Array(n),
    invZ = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const z = values[i],
      id = owners[i]
    if (!(confidence[i] >= 0.75 && z >= 0.2 && z <= 60) || before.ids[i] !== id) continue
    const u = ((i % w) + 0.5) / w,
      v = (Math.floor(i / w) + 0.5) / h
    if (strict && !supported(i, id, u, v)) continue
    const p = from.unproject(u, v, z)
    if (id) {
      const shift = delta[id - 1]
      if (!shift || Math.abs(before.depth[i] / z - 1) > residual) continue
      p.x += shift.x
      p.y += shift.y
      p.z += shift.z
    }
    const q = to.project(p)
    if (!q) continue
    x[i] = q.x * width - 0.5
    y[i] = q.y * height - 0.5
    invZ[i] = 1 / q.depth
  }

  const size = width * height
  const source = new Float32Array(2 * size).fill(-1)
  const newlyRevealed = new Uint8Array(size).fill(1)
  const zbuffer = new Float32Array(size).fill(Infinity)
  let filled = 0
  function triangle(a: number, b: number, c: number) {
    const id = owners[a]
    if (!invZ[a] || !invZ[b] || !invZ[c] || owners[b] !== id || owners[c] !== id) return
    const lo = Math.min(values[a], values[b], values[c])
    if (Math.max(values[a], values[b], values[c]) > lo * 1.035) return
    const bx = x[b] - x[a],
      by = y[b] - y[a],
      cx = x[c] - x[a],
      cy = y[c] - y[a]
    const area = bx * cy - by * cx
    // Reject foldovers and large magnification near a silhouette. This
    // also bounds the rasterization work per triangle at extreme depths.
    if (
      !(area > 1e-8) ||
      Math.max(Math.abs(bx), Math.abs(cx)) > (4 * width) / w ||
      Math.max(Math.abs(by), Math.abs(cy)) > (4 * height) / h
    )
      return
    const l = Math.max(0, Math.ceil(Math.min(x[a], x[b], x[c]) - 1e-6))
    const r = Math.min(width - 1, Math.floor(Math.max(x[a], x[b], x[c]) + 1e-6))
    const t = Math.max(0, Math.ceil(Math.min(y[a], y[b], y[c]) - 1e-6))
    const d = Math.min(height - 1, Math.floor(Math.max(y[a], y[b], y[c]) + 1e-6))
    for (let row = t; row <= d; row++)
      for (let col = l; col <= r; col++) {
        const i = row * width + col
        if (after.ids[i] !== id) continue
        const u = ((col - x[a]) * cy - (row - y[a]) * cx) / area
        const v = ((row - y[a]) * bx - (col - x[a]) * by) / area
        if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue
        const ia = (1 - u - v) * invZ[a],
          ib = u * invZ[b],
          ic = v * invZ[c]
        const depth = 1 / (ia + ib + ic)
        if (depth >= zbuffer[i] || (id && Math.abs(after.depth[i] / depth - 1) > residual)) continue
        // Convert target screen barycentrics into world barycentrics, then
        // project in the source camera. Both perspective divides are required.
        const fa = ia * values[a],
          fb = ib * values[b],
          fc = ic * values[c]
        const sum = fa + fb + fc
        source[2 * i] = ((fa * (a % w) + fb * (b % w) + fc * (c % w)) / sum + 0.5) / w
        source[2 * i + 1] =
          ((fa * Math.floor(a / w) + fb * Math.floor(b / w) + fc * Math.floor(c / w)) / sum + 0.5) / h
        zbuffer[i] = depth
        filled += newlyRevealed[i]
        newlyRevealed[i] = 0
      }
  }
  for (let j = 1; j < h; ++j)
    for (let k = 1; k < w; ++k) {
      const d = j * w + k,
        c = d - 1,
        b = d - w,
        a = b - 1
      triangle(a, b, c)
      triangle(b, d, c)
    }
  if (strict) {
    // A small wall in front of empty sky can have trustworthy coverage
    // despite a low whole-frame score. Keep only independently supported
    // regions. A partial guide never licenses pasting a full raw warp.
    const count = new Uint32Array(objects.length + 1)
    for (let i = 0; i < size; i++) if (!newlyRevealed[i]) count[after.ids[i]]++
    const regions = after.objects.flatMap(({ visible }, j) => {
      const samples = count[j + 1],
        coverage = samples / Math.max(1, visible)
      return samples >= 100 && coverage >= 0.55 ? [{ id: j + 1, coverage, samples }] : []
    })
    const retained = new Set(regions.map((r) => r.id))
    for (let i = 0; i < size; i++) {
      if (newlyRevealed[i] || retained.has(after.ids[i])) continue
      newlyRevealed[i] = 1
      source[2 * i] = source[2 * i + 1] = -1
      filled--
    }
    const coverage = filled / size
    return { width, height, source, newlyRevealed, coverage, regions, accepted: coverage >= 0.12 }
  }
  const coverage = filled / size
  return { width, height, source, newlyRevealed, coverage, accepted: coverage >= 0.82 }
}

export function reprojectPixels(mapping: Reprojection, image: Pick<ImageData, 'data' | 'width' | 'height'>) {
  const { source, width, height } = mapping
  if (!mapping.accepted || image.data.length !== image.width * image.height * 4) return
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    if (mapping.newlyRevealed[i]) continue
    const x = Math.max(0, Math.min(image.width - 1, source[2 * i] * image.width - 0.5))
    const y = Math.max(0, Math.min(image.height - 1, source[2 * i + 1] * image.height - 0.5))
    const dx = x - Math.floor(x),
      dy = y - Math.floor(y)
    const a = 4 * (Math.floor(y) * image.width + Math.floor(x))
    const b = x >= image.width - 1 ? a : a + 4
    const row = y >= image.height - 1 ? 0 : 4 * image.width
    for (let c = 0; c < 4; ++c) {
      const top = image.data[a + c] * (1 - dx) + image.data[b + c] * dx
      const bottom = image.data[a + row + c] * (1 - dx) + image.data[b + row + c] * dx
      data[4 * i + c] = top * (1 - dy) + bottom * dy
    }
  }
  return { width, height, data }
}
