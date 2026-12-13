import { clamp } from '../canvas/camera.ts'
import type { Optics } from '../document/optics.ts'
import type { Framing } from './model.ts'
import { bounded } from './observations.ts'

// Keep only the numeric inputs used by the lens, in wire units. No
// arbitrary reply fields or image metadata are needed for validation.
export function cameraEvidence(data: Record<string, unknown>) {
  const values: Record<string, number | number[]> = {}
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
  return values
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
  const vp = data.vanishing
  let converging = false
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
      focal += 0.55 * (estimate - focal)
      converging = true
    }
  }
  // 35mm equivalence specifies a diagonal field of view. Physical focal
  // length alone cannot establish one without a sensor size.
  if (optics?.equivalent) {
    const prior = (optics.equivalent * Math.hypot(aspect, 1)) / Math.hypot(36, 24)
    if (prior >= 0.32 && prior <= 5 && (!Number.isFinite(data.focal) || Math.abs(Math.log(prior / focal)) < 0.8))
      focal += (prior - focal) * (converging ? 0.35 : 0.75)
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
