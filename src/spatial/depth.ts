import { clamp } from '../canvas/camera.ts'
import type { DepthField } from './evidence.ts'
import { lens } from './projection.ts'
import { visibility } from './visibility.ts'
import { contactPoint, plus, supportAt } from './support.ts'
import { correctRadialRange, estimateScale } from './depthCalibration.ts'
export { buildSurfaces } from './depthSurface.ts'
import type { Reconstruction, Subject } from './model.ts'

import { stops } from './palette.ts'
export { depthPrompt } from './palette.ts'

// Project onto the nearest segment so intermediate hues and JPEG noise are
// usable. Zero marks off-palette pixels. Sky is valid but has no finite depth.
export function metres(r: number, g: number, b: number, confidence?: Float32Array, iPixel = 0) {
  if (Math.min(r, g, b) >= 244) return Infinity
  let best = 46 ** 2,
    value = 0
  for (let i = 1; i < stops.length; i++) {
    const [m, x, y, z] = stops[i - 1]
    const [next, u, v, w] = stops[i]
    const dx = u - x,
      dy = v - y,
      dz = w - z
    const t = clamp(((r - x) * dx + (g - y) * dy + (b - z) * dz) / (dx * dx + dy * dy + dz * dz), 0, 1)
    const error = (r - x - t * dx) ** 2 + (g - y - t * dy) ** 2 + (b - z - t * dz) ** 2
    if (error < best) {
      best = error
      value = m + (next - m) * t
    }
  }
  if (confidence) confidence[iPixel] = 1 - best / 46 ** 2
  return value
}

type Pixels = Pick<ImageData, 'data' | 'width' | 'height'>
type Sample = (x: number, y: number) => number

// Decode before downsampling. At high source resolutions take a cross of
// samples and reject isolated values without interpolating palette colours.
// At 384 square the retained range, confidence and ownership cost <= 1.27 MiB.
function decode(pixels: Pixels, aspect: number): DepthField | undefined {
  const { data, width: w, height: h } = pixels
  if (
    !Number.isSafeInteger(w) ||
    !Number.isSafeInteger(h) ||
    data.length !== 4 * w * h ||
    Math.min(w, h) < 32 ||
    Math.abs(w / h / aspect - 1) > 0.04
  )
    return
  const factor = Math.min(1, 384 / Math.max(w, h))
  const width = Math.round(factor * w),
    height = Math.round(factor * h)
  const values = new Float32Array(width * height),
    confidence = new Float32Array(values.length)
  const stride = Math.floor(Math.min(w / width, h / height) / 2)
  const offsets = [0, -4 * stride, 4 * stride, -4 * w * stride, 4 * w * stride]
  const samples = new Float32Array(5),
    quality = new Float32Array(5)
  let valid = 0,
    near = Infinity,
    far = 0
  for (let y = 0; y < height; y++) {
    const row = w * Math.floor(((y + 0.5) * h) / height)
    for (let x = 0; x < width; x++) {
      const k = 4 * (row + Math.floor(((x + 0.5) * w) / width)),
        i = y * width + x
      if (data[k + 3] !== 255) continue
      let d = metres(data[k], data[k + 1], data[k + 2], confidence, i)
      if (stride && x > 0 && x + 1 < width && y > 0 && y + 1 < height && Number.isFinite(d) && d >= 0.2) {
        samples[0] = d
        quality[0] = confidence[i]
        for (let j = 1; j < 5; j++) {
          const index = k + offsets[j]
          quality[j] = 0
          samples[j] =
            data[index + 3] === 255 ? metres(data[index], data[index + 1], data[index + 2], quality, j) : 0
        }
        let support = 0,
          weighted = 0
        for (let j = 0; j < 5; j++) {
          if (Math.abs(samples[j] / d - 1) > 0.06) continue
          support += quality[j]
          weighted += samples[j] * quality[j]
        }
        if (support >= 3) d = weighted / support
        else confidence[i] *= 0.55
      }
      if (d < 0.2) {
        confidence[i] = 0
        continue
      }
      values[i] = d
      near = Math.min(near, d)
      far = Math.max(far, d)
      valid++
    }
  }
  if (valid < 0.8 * values.length || far <= near * 1.08) return
  // Isolated values and mixed edge pixels are weak evidence. Retain the
  // actual jump for silhouette tracing and do not blur a foreground into sky.
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x,
        d = values[i]
      if (!confidence[i]) continue
      let close = 0
      for (const k of [i - 1, i + 1, i - width, i + width]) if (Math.abs(values[k] - d) < 0.08 * d) close++
      confidence[i] *= close / 4
    }
  return { width, height, values, confidence, owners: new Uint8Array(values.length) }
}

// Sample the transition from distant background into the visible crest.
// Keep the original estimate through occlusions and ambiguous boundaries.
function skyline(s: Subject, measured: number, at: Sample, field: DepthField, ids: Uint8Array, id: number) {
  const { box, ridge } = s
  const profile: number[] = []
  let found = 0,
    matched = 0
  for (let i = 0; i <= 64; i++) {
    const x = box.x + (box.width * i) / 64
    const u = (i * ((ridge?.length ?? 1) - 1)) / 64
    const k = Math.floor(u),
      f = u - k
    const base = ridge ? (1 - f) * ridge[k] + f * ridge[Math.ceil(u)] : 0.75
    let h = base
    const step = box.height / 64
    for (let j = 0; j < 63; j++) {
      const y = box.y + j * step
      const d = at(x, y)
      if (!d || d > measured * 1.25) continue
      if (
        d >= measured * 0.75 &&
        y >= step &&
        at(x, y - step) > measured * 1.25 &&
        Math.abs(at(x, y + step) / measured - 1) < 0.25
      ) {
        h = 1 - j / 64
        found++
        const col = clamp(Math.floor(x * field.width), 0, field.width - 1)
        const row = Math.floor(y * field.height)
        const margin = Math.ceil(step * field.height) + 1
        if (ids[(row - margin) * field.width + col] !== id && ids[(row + margin) * field.width + col] === id)
          matched++
      }
      break
    }
    profile.push(h)
  }
  // A trace already explained by the current crest is not a new local
  // height profile. Applying perspective a second time erodes the peaks.
  return found >= 24 && matched < 0.9 * found ? profile : ridge
}

// The rendered depth is that of a visible roof, limb or panel. Uniformly
// scaling a whole object about the lens scales every such depth by exactly
// the same ratio, including for pitched cameras and noncentral anchors.
export function refineScene(scene: Reconstruction, pixels: Pixels): Reconstruction {
  const field = decode(pixels, scene.aspect)
  if (!field) return scene
  const { width, height, values, owners, confidence } = field
  const { original, objects } = scene
  const view = visibility(
    scene,
    objects.map((s) => s.origin),
    original,
    width,
    height,
  )
  const regions = objects.map(() => [] as number[])
  for (let i = 0; i < values.length; i++) if (view.ids[i]) regions[view.ids[i] - 1].push(i)
  correctRadialRange(scene, field, view.depth, regions)
  const samples = objects.map((s, i) => estimateScale(s, field, view, regions[i]))
  const ratios = samples.flatMap((s) => (s ? [s.ratio] : [])).sort((a, b) => a - b)
  if (!ratios.length) return scene
  // Multiple independently matched surfaces can support a modest common
  // scale correction. Apply that once around the lens, before bounding the
  // relative residuals. Otherwise align the map to the layout as the prior.
  const n = ratios.length
  const median = (ratios[Math.floor((n - 1) / 2)] + ratios[Math.floor(n / 2)]) / 2
  const strong = samples.flatMap((s) => (s && s.strength >= 0.63 ? [s.ratio] : [])).sort((a, b) => a - b)
  const mid = strong.length >> 1
  const center = strong.length ? (strong[mid] + strong[(strong.length - 1) >> 1]) / 2 : median
  const agree = strong.filter((r) => Math.abs(r / center - 1) < 0.04)
  // A missing narrow rail or an occluded background item does not veto
  // agreement from three or more independent, precisely matched surfaces.
  const consensus =
    Math.abs(Math.log(center)) < 0.18 &&
    ((n >= 2 &&
      n === objects.length &&
      ratios.every((r) => Math.abs(r / median - 1) < 0.04) &&
      samples.reduce((sum, s) => sum + (s?.strength ?? 0), 0) > 0.63 * n) ||
      (agree.length >= 3 && agree.length >= 0.75 * strong.length && agree.length >= n / 2))
  const common = consensus ? 1 + 0.88 * (center - 1) : 1
  const scale = n < 3 || consensus ? 1 : clamp(1 / median, 0.67, 1.5)
  for (let i = 0; i < values.length; i++) values[i] *= scale
  const at: Sample = (x, y) =>
    values[clamp(Math.floor(y * height), 0, height - 1) * width + clamp(Math.floor(x * width), 0, width - 1)]
  const { depthAt } = lens(original, scene.aspect)
  const depths = objects.map((s) => depthAt(s.origin))
  // Independent ray scaling preserves the original silhouette but can pull
  // a seated figure off a tread, or detach a small object from a tabletop.
  // Preserve already registered contacts until the joint solve can weigh
  // surface depths against those contacts. A floor alone is not a tether.
  const registered = new Set<Subject>()
  for (const r of scene.relations ?? []) {
    if (r.confidence < 0.8 || !['restsOn', 'seatedOn'].includes(r.kind)) continue
    const a = objects.find((s) => s.observation?.id === r.a),
      b = objects.find((s) => s.observation?.id === r.b)
    if (!a || !b || b.kind === 'floor') continue
    const local = contactPoint(a, r)
    if (!local) continue
    const point = plus(a.origin, local),
      surface = supportAt(b, point, r.anchorB)
    if (!surface || Math.abs(point.y - b.origin.y - surface.center.y) > 0.16) continue
    registered.add(a)
    registered.add(b)
  }
  const updated = objects.map((s, i) => {
    const sample = samples[i],
      distance = depths[i]
    if (!sample || distance <= 0 || Math.abs(Math.log(sample.ratio * scale)) > Math.log(1.8)) return s
    // Keep an apparent common level within a small tolerance until explicit
    // contact constraints can adjudicate. Never hard-snap to an inferred floor.
    const shared = objects.some((o) => o !== s && Math.abs(o.origin.y - s.origin.y) < 0.05 * Math.abs(s.origin.y))
    const limit = registered.has(s) ? 0 : shared ? 0.0125 : 0.3
    let delta = clamp(sample.strength * (sample.ratio * scale - common), -limit, limit) * distance
    const a = s.box
    for (let j = 0; j < objects.length; j++) {
      const b = objects[j].box
      if (
        i === j ||
        a.x >= b.x + b.width ||
        b.x >= a.x + a.width ||
        a.y >= b.y + b.height ||
        b.y >= a.y + a.height
      )
        continue
      const gap = (depths[j] - distance) * common
      if (delta * gap > 0 && Math.abs(delta) > 0.45 * Math.abs(gap)) delta = 0.45 * gap
    }
    const ratio = clamp(distance * common + delta, 0.3, 60) / distance
    for (const k of regions[i]) {
      const residual = Math.abs(values[k] / (view.depth[k] * ratio) - 1)
      if (!Number.isFinite(residual) || !values[k]) continue
      confidence[k] *= clamp((0.3 - residual) / 0.2, 0, 1)
      if (confidence[k] >= 0.35) owners[k] = i + 1
    }
    const { x, y, z } = s.origin,
      e = original.eye
    return {
      ...s,
      origin: { x: e.x + (x - e.x) * ratio, y: e.y + (y - e.y) * ratio, z: e.z + (z - e.z) * ratio },
      width: s.width * ratio,
      height: s.height * ratio,
      depth: s.depth * ratio,
      ridge:
        s.kind === 'terrain' && (!s.ridge || sample.strength < 0.88)
          ? skyline(s, sample.median * scale, at, field, view.ids, i + 1)
          : s.ridge,
    }
  })
  if (updated.every((s, i) => s === objects[i])) return scene
  // Infinity distinguished sky from broken pixels for skyline detection.
  // Downstream geometry consumes only positive, finite, trustworthy samples.
  for (let i = 0; i < values.length; i++)
    if (!Number.isFinite(values[i]) || values[i] > 60 || !confidence[i]) values[i] = owners[i] = confidence[i] = 0
  return { ...scene, objects: updated, field, depthSource: 'map' }
}
