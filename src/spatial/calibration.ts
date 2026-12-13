import { clamp } from '../canvas/camera.ts'
import type { Optics } from '../document/optics.ts'
import type { Framing } from './model.ts'
import { bounded } from './observations.ts'

// Keep only the numeric inputs used by the lens, in wire units. No
// arbitrary reply fields or image metadata are needed for validation.
export function cameraEvidence(data: Record<string, unknown>) {
  const values: Record<string, number | number[] | number[][]> = {}
  for (const k of ['focal', 'horizon', 'focusCm', 'roll', 'pitch']) {
    const n = data[k]
    if (typeof n === 'number' && Number.isFinite(n)) values[k] = n
  }
  for (const [k, length] of [
    ['principal', 2],
    ['vanishing', 4],
  ] as const) {
    const v = data[k]
    if (Array.isArray(v) && v.length === length && v.every(Number.isFinite)) values[k] = v
  }
  const lines = segments(data.lines)
  if (lines.length) values.lines = lines
  return values
}

function segments(input: unknown): number[][] {
  if (!Array.isArray(input)) return []
  return input
    .slice(0, 12)
    .filter(
      (l) =>
        Array.isArray(l) &&
        l.length === 6 &&
        (l[0] === 1 || l[0] === 2) &&
        l.every((n) => Number.isFinite(n) && n >= 0 && n <= 1000) &&
        l[5] >= 60 &&
        l[5] <= 100 &&
        Math.hypot(l[3] - l[1], l[4] - l[2]) >= 100,
    )
}

// Intersect pairs of measured lines. A third, independent line must support
// the intersection. Refit the consensus in frame-height coordinates so
// portrait and landscape layouts have the same angular tolerance.
function vanishingPoint(lines: number[][], axis: number, aspect: number) {
  const candidates = lines
    .filter((l) => l[0] === axis)
    .map(([, u, v, r, s, w]) => {
      const dx = aspect * (r - u),
        dy = s - v,
        length = Math.hypot(dx, dy)
      const a = dy / length,
        b = -dx / length
      const x = (aspect * (u + r)) / 2,
        y = (v + s) / 2
      return { a, b, c: a * x + b * y, x, y, weight: w * length }
    })
  // Distinct line segments on the same straight edge, even if reversed,
  // are a single measurement and cannot provide their own corroboration.
  const edges = candidates.filter(
    (e, i) =>
      !candidates
        .slice(0, i)
        .some((q) => Math.abs(e.a * q.b - e.b * q.a) < 0.008 && Math.abs(e.a * q.x + e.b * q.y - e.c) < 4),
  )
  let best: typeof edges = []
  let error = Infinity
  for (const [i, p] of edges.entries())
    for (const q of edges.slice(i + 1)) {
      const det = p.a * q.b - p.b * q.a
      if (Math.abs(det) < 0.075) continue
      const x = (p.c * q.b - p.b * q.c) / det,
        y = (p.a * q.c - p.c * q.a) / det
      let score = 0
      const agree = edges.filter((e) => {
        const d = Math.hypot(x - e.x, y - e.y)
        const residual = Math.abs(e.a * x + e.b * y - e.c) / Math.max(120, d)
        score += Math.min(0.018, residual)
        return d > 60 && residual < 0.015
      })
      if (agree.length >= 3 && agree.length >= 0.65 * edges.length && score < error) {
        best = agree
        error = score
      }
    }
  let aa = 0,
    ab = 0,
    bb = 0,
    ac = 0,
    bc = 0
  for (const { a, b, c, weight } of best) {
    aa += weight * a * a
    ab += weight * a * b
    bb += weight * b * b
    ac += weight * a * c
    bc += weight * b * c
  }
  const det = aa * bb - ab * ab
  if (det <= 1e-4 * (aa + bb) ** 2) return
  return [(ac * bb - bc * ab) / det / aspect, (bc * aa - ac * ab) / det]
}

// Solve the lens first, independently of object fitting. In the absence of
// tilt evidence preserve the off-axis legacy camera exactly.
export function calibrate(data: Record<string, unknown>, aspect: number, optics?: Optics): Framing {
  const focus = bounded(data.focusCm, 500, 30, 6000) / 100
  let focal = bounded(data.focal, 1000, 360, 4000) / 1000
  let line = bounded(data.horizon, 480, -500, 1500) / 1000
  const rad = Math.PI / 180
  let roll = bounded(data.roll, 0, -35, 35) * rad
  const pair =
    Array.isArray(data.principal) &&
    data.principal.length === 2 &&
    data.principal.every((v) => Number.isFinite(v) && v >= 200 && v <= 800)
      ? data.principal
      : undefined
  const cx = pair ? pair[0] / 1000 : 0.5
  let cy = pair ? pair[1] / 1000 : 0.5
  const lines = segments(data.lines)
  const first = vanishingPoint(lines, 1, aspect),
    second = vanishingPoint(lines, 2, aspect)
  const measured = first && second && [...first, ...second]
  let converging = false,
    measuredLines = false
  for (const vp of [measured, data.vanishing]) {
    if (Array.isArray(vp) && vp.length === 4 && vp.every((v) => Number.isFinite(v) && Math.abs(v) <= 16000)) {
      const [x, y, u, v] = vp.map((n) => n / 1000)
      // Orthogonal vanishing directions satisfy (K^-1 v1) dot (K^-1 v2) = 0.
      const estimate = Math.sqrt(-((x - cx) * (u - cx) * aspect ** 2 + (y - cy) * (v - cy)))
      const slope = (v - y) / (u - x)
      if (
        Math.abs(u - x) > 0.4 &&
        Math.abs(slope / aspect) < 0.6 &&
        estimate > 0.32 &&
        estimate < 4 &&
        Math.abs(Math.log(estimate / focal)) < 0.6 &&
        Math.abs(y + slope * (0.5 - x) - line) < 0.13
      ) {
        roll = Math.atan(slope / aspect)
        line = y + slope * (0.5 - x)
        measuredLines = vp === measured
        focal += (measuredLines ? 0.8 : 0.55) * (estimate - focal)
        converging = true
        break
      }
    }
  }
  // 35mm equivalence specifies a diagonal field of view. Physical focal
  // length alone cannot establish one without a sensor size.
  if (optics?.equivalent) {
    const prior = (optics.equivalent * Math.hypot(aspect, 1)) / Math.hypot(36, 24)
    if (prior >= 0.32 && prior <= 5 && (!Number.isFinite(data.focal) || Math.abs(Math.log(prior / focal)) < 0.8))
      focal += (prior - focal) * (converging ? (measuredLines ? 0.15 : 0.35) : 0.75)
  }
  const centerLine = line + Math.tan(roll) * aspect * (cx - 0.5)
  let pitch = 0
  if (Number.isFinite(data.pitch)) {
    pitch = bounded(data.pitch, 0, -55, 55) * rad
    const inferred = centerLine + (focal * Math.tan(pitch)) / Math.cos(roll)
    if (!pair && Math.abs(inferred - 0.5) <= 0.3) cy = inferred
    else if (Math.abs(cy - inferred) > (converging ? 0.01 : 0.04))
      pitch = Math.atan(((cy - centerLine) * Math.cos(roll)) / focal)
  } else if (pair || converging) pitch = Math.atan(((cy - centerLine) * Math.cos(roll)) / focal)
  else cy = centerLine
  pitch = clamp(pitch, -55 * rad, 55 * rad)
  return {
    eye: { x: 0, y: 0, z: 0 },
    target: { x: 0, y: -focus * Math.sin(pitch), z: -focus * Math.cos(pitch) },
    focal,
    horizon: cy,
    principalX: cx,
    roll,
  }
}
