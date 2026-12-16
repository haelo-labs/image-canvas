import { clamp } from '../canvas/camera.ts'
import type { LocalDepth } from './localDepth.ts'
import type { Reconstruction } from './model.ts'
import type { visibility } from './visibility.ts'

type Raster = ReturnType<typeof visibility>

// The network predicts relative inverse depth. Fit inverse metres to the
// *visible* surfaces of the validated scene, with bounded outlier influence.
// Reserve one spatial interleave to check scale and ordering independently.
function calibration(x: Float32Array, z: Float32Array, valid: Uint8Array) {
  let a = 0,
    b = 0
  for (let pass = 0; pass < 4; pass++) {
    let n = 0,
      sx = 0,
      sy = 0,
      xx = 0,
      xy = 0
    for (let i = 0; i < valid.length; i++) {
      if (!valid[i] || i % 5 === 0) continue
      const u = x[i],
        v = 1 / z[i]
      const error = Math.abs((a * u + b) * z[i] - 1)
      const w = pass ? Math.min(1, 0.045 / Math.max(1e-8, error)) : 1
      sx += w * u
      sy += w * v
      xx += w * u * u
      xy += w * u * v
      n += w
    }
    const variance = xx - (sx * sx) / n
    if (n < 320 || !(variance > 1e-9 * xx)) return
    a = (xy - (sx * sy) / n) / variance
    b = (sy - a * sx) / n
    if (!(a > 0) || !Number.isFinite(a + b)) return
  }
  let n = 0,
    good = 0,
    mean = 0,
    square = 0,
    error = 0
  for (let i = 0; i < valid.length; i += 5) {
    if (!valid[i]) continue
    const predicted = a * x[i] + b,
      actual = 1 / z[i]
    if (Math.abs(predicted * z[i] - 1) < 0.1) good++
    mean += actual
    square += actual * actual
    error += Math.min(Math.abs(predicted - actual), 0.2 * actual) ** 2
    n++
  }
  // An almost flat scene cannot identify a scale. A constant-depth
  // predictor or reversed ordering must never pass as a good calibration.
  const spread = square - (mean * mean) / n
  if (n >= 70 && good > n / 2 && spread > 0.0004 * square && error < 0.55 * spread) return { a, b }
}

export function detailField(scene: Reconstruction, local: LocalDepth, raster: Raster) {
  const { width: w, height: h, inverse } = local
  const { ids, depth } = raster
  const { field, silhouettes } = scene
  const valid = new Uint8Array(ids.length)
  const prior = new Float32Array(ids.length)
  const measured = new Float32Array(ids.length)
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x,
        id = ids[i]
      if (!id || scene.objects[id - 1].observation?.visibility === 'inferred') continue
      if (ids[i - 1] !== id || ids[i + 1] !== id || ids[i - w] !== id || ids[i + w] !== id) continue
      const u = (x + 0.5) / w,
        v = (y + 0.5) / h
      if (silhouettes) {
        const owner =
          silhouettes.ids[
            Math.floor(v * silhouettes.height) * silhouettes.width + Math.floor(u * silhouettes.width)
          ]
        if (owner && owner !== id) continue
      }
      if (field) {
        const k = Math.floor(v * field.height) * field.width + Math.floor(u * field.width)
        if (field.owners[k] !== id || field.confidence[k] < 0.55 || !(field.values[k] > 0)) continue
        if (Math.abs(depth[i] / field.values[k] - 1) > 0.1) continue
        prior[i] = field.values[k]
      }
      valid[i] = id
    }
  const fit = calibration(inverse, depth, valid)
  if (!fit) return
  const residual = new Float32Array(ids.length)
  for (let i = 0; i < valid.length; i++) {
    if (!valid[i]) continue
    const z = 1 / (fit.a * inverse[i] + fit.b)
    if (!(z > 0) || Math.abs(z / depth[i] - 1) > 0.1 || (prior[i] && Math.abs(z / prior[i] - 1) > 0.1)) {
      valid[i] = 0
      continue
    }
    measured[i] = z
    residual[i] = z - depth[i]
  }

  // Keep the low frequencies (pose, perspective and volume) from the
  // existing solve. Estimate only coherent relief within each visible
  // segment. The two stencils reject mixed foreground/background samples.
  const offset = new Float32Array(ids.length)
  const counts = new Uint32Array(scene.objects.length)
  const directions = [-1, 1, -w, w, -w - 1, -w + 1, w - 1, w + 1]
  const limits = scene.objects.map((s) => Math.min(s.depth * 0.05, s.height * 0.018, s.width * 0.018))
  for (let y = 3; y < h - 3; y++)
    for (let x = 3; x < w - 3; x++) {
      const i = y * w + x,
        id = valid[i]
      if (!id) continue
      const z = depth[i]
      // Suppress sub-quantization differences in the existing colour map.
      // Without a second measurement, keep planes supported by the fitted
      // geometry. On a plane, inverse depth is affine in screen coordinates.
      if (prior[i]) {
        if (Math.abs(prior[i] / z - 1) < 0.0025) continue
      } else {
        let supported = 0
        if (x < 12 || x >= w - 12 || y < 12 || y >= h - 12) continue
        for (const step of [12, 12 * w, 12 * (w - 1), 12 * (w + 1)]) {
          if (valid[i - step] !== id || valid[i + step] !== id) continue
          const a = z / depth[i - step],
            b = z / depth[i + step]
          if (Math.max(Math.abs(a - 1), Math.abs(b - 1)) < 0.08 && Math.abs(a + b - 2) > 0.008) supported++
        }
        if (supported < 2) continue
      }
      let fine = residual[i] * 4,
        coarse = 0,
        support = 0,
        close = 0
      for (const step of directions) {
        const j = i + step
        if (
          valid[j] !== id ||
          Math.abs(measured[j] - measured[i]) > 0.015 * z ||
          Math.abs(depth[j] - z) > 0.015 * z
        )
          break
        fine += residual[j]
        close++
        for (const radius of [5, 10, 15]) {
          if (x < radius || x >= w - radius || y < radius || y >= h - radius) break
          const k = i + radius * step
          if (
            valid[k] !== id ||
            Math.abs(depth[k] - z) > z * 0.065 ||
            Math.abs(measured[k] - measured[i]) > z * 0.065
          )
            break
          coarse += residual[k]
          support++
        }
      }
      if (close !== 8 || support < 10) continue
      const detail = fine / 12 - coarse / support
      if (detail * residual[i] <= 0) continue
      const limit = Math.min(limits[id - 1], 0.006 * z, Math.abs(residual[i]))
      const shift = clamp(detail * 0.65, -limit, limit) * Math.min(1, (support - 9) / 10)
      if (prior[i] && Math.abs(z + shift - prior[i]) > Math.abs(z - prior[i])) continue
      offset[i] = shift
    }

  // Smooth only the offsets. The zero border fades details at silhouettes
  // and around missing evidence.
  const temp = new Float32Array(offset.length)
  for (let pass = 0; pass < 3; pass++)
    for (const step of [1, w]) {
      for (let i = 3 * w; i < offset.length - 3 * w; i++) {
        if (!valid[i] || i % w < 3 || i % w >= w - 3) continue
        let sum = 0
        for (let j = -3; j <= 3; j++) {
          const k = i + step * j
          if (valid[k] === valid[i] && Math.abs(depth[k] - depth[i]) < 0.02 * depth[i])
            sum += (4 - Math.abs(j)) * offset[k]
        }
        temp[i] = sum / 16
      }
      offset.set(temp)
    }
  for (let i = 0; i < offset.length; i++) {
    if (!valid[i]) continue
    const amplitude = Math.abs(offset[i]) / depth[i]
    const noise = prior[i] ? 0.0001 : 0.0008
    offset[i] *= clamp((amplitude - noise) / 0.0006, 0, 1)
    if (amplitude > noise + 0.00025) counts[valid[i] - 1]++
  }
  const registered = { width: w, height: h, inverse: inverse.map((x) => Math.max(0, fit.a * x + fit.b)) }
  return { offset, measured, prior, counts, raster, registered }
}
export type DetailField = NonNullable<ReturnType<typeof detailField>>
