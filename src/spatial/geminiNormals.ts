import { clamp } from '../canvas/camera.ts'
import type { PerceptionMap, PhotoRaster, Segments } from './geminiSegments.ts'
import type { Reconstruction } from './model.ts'

// A perspective surface normal gives the slope of log optical depth.
// In pixel units a step along x has slope nx / (nz - nx*rayX - ny*rayY).
// Image rows increase downward. Gemini stores -nx, +ny, +nz in RGB.
export function slopes(
  scene: Reconstruction,
  raster: PhotoRaster,
  normal: PerceptionMap,
  segments: Segments,
) {
  const { width: w, height: h, depth, ids } = raster
  const { original } = scene
  const { labels, target } = segments
  const f = original.focal * h
  const cx = (original.principalX ?? 0.5) * w - 0.5,
    cy = original.horizon * h - 0.5
  const u = new Float32Array(ids.length),
    v = new Float32Array(ids.length)
  const valid = new Uint8Array(ids.length)
  const counts = new Uint32Array(scene.objects.length)
  const { data } = normal
  for (let i = w + 1; i < ids.length - w - 1; i++) {
    const id = ids[i],
      x = i % w,
      y = Math.floor(i / w)
    if (!id || id !== target[i] || x === 0 || x === w - 1) continue
    const label = labels[i]
    if (
      labels[i - 1] !== label ||
      labels[i + 1] !== label ||
      labels[i - w] !== label ||
      labels[i + w] !== label
    )
      continue
    const j =
      (Math.floor(((y + 0.5) * normal.height) / h) * normal.width +
        Math.floor(((x + 0.5) * normal.width) / w)) *
      4
    const nx = 127.5 - data[j],
      ny = data[j + 1] - 127.5,
      nz = data[j + 2] - 127.5
    const lengthSq = nx * nx + ny * ny + nz * nz
    const d = nz - (nx * (x - cx) - ny * (y - cy)) / f
    if (
      data[j + 3] < 200 ||
      lengthSq < 85 ** 2 ||
      lengthSq > 164 ** 2 ||
      d < 22 ||
      !Number.isFinite(depth[i])
    )
      continue
    valid[i] = 1
    counts[id - 1]++
    u[i] = nx / d
    v[i] = -ny / d
  }
  return { u, v, valid, counts, f, cx, cy }
}

type Slopes = ReturnType<typeof slopes>

// Solve for a depth correction over the visible surface only. A screened
// Poisson term keeps the integrated normals anchored to the initial solid.
// Pin discontinuities within a subject too, e.g. one arm crossing another.
export function integrateNormals(scene: Reconstruction, raster: PhotoRaster, map: Slopes) {
  const { width: w, depth, ids } = raster
  const { u, v, valid, f } = map
  const size = depth.length
  const active = new Int32Array(size)
  const rhs = new Float32Array(size)
  const correction = new Float32Array(size)
  const offset = new Float32Array(size)
  const limits = scene.objects.map((s) => Math.min(s.width, s.height, s.depth) * 0.065)
  let count = 0
  const steps = [-1, 1, -w, w]
  for (let i = w + 1; i < size - w - 1; i++) {
    if (!valid[i]) continue
    const id = ids[i],
      z = depth[i]
    let div = 0,
      edges = 0
    for (let k = 0; k < 4; k++) {
      const j = i + steps[k]
      if (!valid[j] || ids[j] !== id) break
      const prior = ((depth[j] - z) * 2 * f) / (depth[j] + z)
      if (Math.abs(prior) > 4) break
      const slope = k < 2 ? u : v
      const desired = (k % 2 ? 0.5 : -0.5) * (slope[i] + slope[j])
      div += clamp(prior - desired, -2.5, 2.5)
      edges++
    }
    if (edges !== 4) continue
    active[count++] = i
    rhs[i] = div
  }
  // Successive over-relaxation. Corrections are in focal-scaled log depth,
  // so nearby objects do not dominate distant surfaces.
  for (let pass = 0; pass < 54; pass++) {
    for (let k = 0; k < count; k++) {
      const i = active[k]
      const sum = correction[i - 1] + correction[i + 1] + correction[i - w] + correction[i + w]
      correction[i] += 1.7 * ((sum + rhs[i]) / 4.007 - correction[i])
    }
  }
  for (let k = 0; k < count; k++) {
    const i = active[k]
    const smoothed =
      (4 * correction[i] + correction[i - 1] + correction[i + 1] + correction[i - w] + correction[i + w]) / 8
    const limit = Math.min(limits[ids[i] - 1], depth[i] * 0.012)
    if (limit > 0) offset[i] = limit * Math.tanh((depth[i] * Math.expm1(smoothed / f) * 0.96) / limit)
  }
  return { raster, offset }
}

// Measure the actual surface by finite differences on a fresh raster of
// the triangle positions. Do not score the shading normals or a normal map.
export function compareNormals(a: PhotoRaster, b: PhotoRaster, m: Slopes) {
  const { width: w, ids } = a
  const { u, v, valid, f, cx, cy } = m
  const errors = a.objects.map(() => ({ samples: 0, before: 0, after: 0 }))
  for (let i = w + 1; i < ids.length - w - 1; i++) {
    const id = ids[i]
    if (!valid[i] || b.ids[i] !== id || !valid[i - 1] || !valid[i + 1] || !valid[i - w] || !valid[i + w])
      continue
    if (
      !id ||
      a.ids[i - 1] !== id ||
      a.ids[i + 1] !== id ||
      a.ids[i - w] !== id ||
      a.ids[i + w] !== id ||
      b.ids[i - 1] !== id ||
      b.ids[i + 1] !== id ||
      b.ids[i - w] !== id ||
      b.ids[i + w] !== id
    )
      continue
    const rx = ((i % w) - cx) / f,
      ry = (cy - Math.floor(i / w)) / f
    const x = u[i],
      y = -v[i],
      z = 1 + rx * x + ry * y
    function angle(d: Float32Array) {
      const vx = ((d[i + 1] - d[i - 1]) * f) / (2 * d[i])
      const vy = ((d[i - w] - d[i + w]) * f) / (2 * d[i])
      const vz = 1 + rx * vx + ry * vy
      const dot =
        (x * vx + y * vy + z * vz) / Math.sqrt((x * x + y * y + z * z) * (vx * vx + vy * vy + vz * vz))
      return (Math.acos(clamp(dot, -1, 1)) * 180) / Math.PI
    }
    const before = angle(a.depth),
      after = angle(b.depth)
    if (!Number.isFinite(before + after)) continue
    const e = errors[id - 1]
    e.samples++
    e.before += before
    e.after += after
  }
  for (const e of errors)
    if (e.samples) {
      e.before /= e.samples
      e.after /= e.samples
    }
  return errors
}
