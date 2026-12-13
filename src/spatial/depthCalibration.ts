import { clamp } from '../canvas/camera.ts'
import type { DepthField } from './evidence.ts'
import type { Reconstruction, Subject } from './model.ts'

function median(values: number[]) {
  values.sort((a, b) => a - b)
  return (values[Math.floor(values.length / 2)] + values[Math.floor((values.length - 1) / 2)]) / 2
}

// An image generator may supply Euclidean range despite the request for
// optical Z. Compare hypotheses after removing *per-object* scale, so a
// distant off-axis object alone cannot look like evidence of radial depth.
export function correctRadialRange(
  scene: Reconstruction,
  field: DepthField,
  depth: Float32Array,
  regions: number[][],
) {
  const { width, height, values, confidence } = field
  const { principalX = 0.5, horizon, focal } = scene.original
  function rayLength(i: number) {
    const x = ((((i % width) + 0.5) / width - principalX) * scene.aspect) / focal
    const y = ((Math.floor(i / width) + 0.5) / height - horizon) / focal
    return Math.sqrt(1 + x * x + y * y)
  }
  let axial = 0,
    radial = 0,
    count = 0
  for (const [j, region] of regions.entries()) {
    if (
      region.length < 200 ||
      !['building', 'wall', 'floor', 'platform', 'custom', 'cabinet', 'sphere'].includes(scene.objects[j].kind)
    )
      continue
    const a: number[] = [],
      r: number[] = [],
      lengths: number[] = []
    const stride = Math.ceil(region.length / 1024)
    for (let k = 0; k < region.length; k += stride) {
      const i = region[k]
      if (confidence[i] < 0.8) continue
      const length = Math.log(rayLength(i)),
        ratio = Math.log(values[i] / depth[i])
      if (ratio < -0.5 || ratio - length > 0.5) continue
      a.push(ratio)
      r.push(ratio - length)
      lengths.push(length)
    }
    if (a.length < 150) continue
    const center = median(lengths)
    if (median(lengths.map((v) => Math.abs(v - center))) < 0.025) continue
    const ma = median(a),
      mr = median(r)
    axial += median(a.map((v) => Math.abs(v - ma)))
    radial += median(r.map((v) => Math.abs(v - mr)))
    count++
  }
  if (!count || radial > 0.04 * count || radial >= axial * 0.45 || axial - radial < 0.018 * count) return
  for (let i = 0; i < values.length; i++) values[i] /= rayLength(i)
}

type View = { ids: Uint8Array; depth: Float32Array }

// If a nearby translation explains substantially more of the projected
// surface, the map is probably shifted. Do not silently warp it to fit.
function misregistered(s: Subject, pixels: number[], field: DepthField, view: View, ratio: number) {
  const { width, height, values, confidence } = field
  function score(dx: number, dy: number) {
    let count = 0
    for (const k of pixels) {
      const x = (k % width) + dx,
        j = k + dx + dy * width
      if (x >= 0 && x < width && confidence[j] > 0.3 && Math.abs(values[j] / (view.depth[k] * ratio) - 1) < 0.16)
        count++
    }
    return count / pixels.length
  }
  const base = score(0, 0)
  if (base > 0.86) return false
  const dx = Math.max(2, Math.round(width * s.box.width * 0.18))
  const dy = Math.max(2, Math.round(height * s.box.height * 0.18))
  return Math.max(score(-dx, 0), score(dx, 0), score(0, -dy), score(0, dy)) > base + 0.14
}

// Explicit torso evidence is useful even if a poorly constrained pose or
// incomplete skeleton put most of the proxy outside the measured torso.
function torso(s: Subject, field: DepthField, view: View, id: number, surface: number) {
  const { box, joints } = s
  if (!joints || !['person', 'walking', 'seated'].includes(s.kind)) return
  const { width, height, values, confidence } = field
  const samples: number[] = []
  for (let i = 0; i < 7; i++)
    for (let j = 0; j < 7; j++) {
      const u = 0.2 + i * 0.1,
        v = 0.2 + j * 0.1
      const along = (k: number) =>
        ((1 - v) * ((1 - u) * joints[1][k] + u * joints[2][k]) + v * ((1 - u) * joints[7][k] + u * joints[8][k])) /
        100
      const x = clamp(Math.floor((box.x + box.width * along(0)) * width), 0, width - 1)
      const y = clamp(Math.floor((box.y + box.height * (1 - along(1))) * height), 0, height - 1)
      const k = x + width * y
      if (confidence[k] >= 0.7 && (!view.ids[k] || view.ids[k] === id)) samples.push(values[k])
    }
  if (samples.length < 28) return
  const observed = median(samples)
  if (samples.filter((d) => Math.abs(d / observed - 1) < 0.1).length < 0.8 * samples.length) return
  const ratio = observed / surface
  if (ratio > 0.6 && ratio < 1.65) return { ratio, median: observed, strength: 0.35 }
}

export function estimateScale(s: Subject, field: DepthField, view: View, region: number[]) {
  if (region.length < 12 || s.observation?.visibility === 'inferred') return
  const { width, values, confidence } = field
  const stride = Math.ceil(region.length / 2048)
  const id = view.ids[region[0]],
    pixels: number[] = [],
    interior: number[] = []
  for (let k = 0; k < region.length; k += stride) {
    const i = region[k]
    pixels.push(i)
    if (
      i % width &&
      (i + 1) % width &&
      view.ids[i - 1] === id &&
      view.ids[i + 1] === id &&
      view.ids[i - width] === id &&
      view.ids[i + width] === id
    )
      interior.push(i)
  }
  // Erode ordinary silhouettes. Thin rails can still contribute via their
  // depth-tested pixels, with reduced weight and no box-background samples.
  const thin = interior.length < Math.max(12, pixels.length * 0.35)
  const selected = thin ? pixels : interior
  // A much nearer sample belongs to an unmodelled foreground occluder.
  // Exclude it from both the correspondence and the registration test.
  const exposed = (i: number) => !values[i] || values[i] * 1.8 >= view.depth[i]
  const reliable = selected.filter((i) => exposed(i) && confidence[i] >= (thin ? 0.38 : 0.55))
  if (reliable.length < Math.max(10, selected.length * 0.5)) return
  const estimate = torso(s, field, view, id, median(reliable.map((i) => view.depth[i])))
  const initial = median(reliable.map((i) => values[i] / view.depth[i]))
  const inliers = reliable.filter((i) => Math.abs(values[i] / (view.depth[i] * initial) - 1) < 0.2)
  if (inliers.length < 0.6 * reliable.length || initial < 1 / 1.8 || initial > 1.8) return estimate
  const ratio = median(inliers.map((i) => values[i] / view.depth[i]))
  if (misregistered(s, pixels.filter(exposed), field, view, ratio)) return
  const spread = median(inliers.map((i) => Math.abs(values[i] / (view.depth[i] * ratio) - 1)))
  const quality = (inliers.length / selected.length) * clamp(1 - 4 * spread, 0.25, 1)
  return {
    median: median(inliers.map((i) => values[i])),
    ratio,
    strength: Math.min(thin ? 0.4 : 0.92, quality),
  }
}
