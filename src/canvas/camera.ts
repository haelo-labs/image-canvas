import type { Point, Rect, Size } from '../document/model.ts'

export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
const mix = (a: number, b: number, t: number) => a + (b - a) * t

export function initialCamera() {
  return { zoom: 1, x: 0, y: 0, open: 0, travel: 0 }
}
export type Camera = ReturnType<typeof initialCamera>

export function zoomAt(camera: Camera, factor: number, point: Point, viewport: Size) {
  const zoom = clamp(camera.zoom * factor, 0.15, 8)
  const k = zoom / camera.zoom
  camera.x = camera.x * k + (point.x - viewport.width / 2) * (1 - k)
  camera.y = camera.y * k + (point.y - viewport.height / 2) * (1 - k)
  camera.zoom = zoom
}

export function changeOpening(camera: Camera, delta: number, width: number) {
  camera.open = clamp(camera.open + delta / clamp(width * 0.38, 200, 580), 0, 1)
  // Reversing a series of fractional trackpad deltas can leave a tiny residue.
  if (camera.open < 1e-6) camera.open = camera.travel = 0
}

// A plane homography maps document coordinates into viewport pixels.
// The last row is the perspective divisor shared by drawing and picking.
export interface Projection {
  a: number; b: number; c: number
  d: number; e: number; f: number
  g: number; h: number; i: number
}

export function project(m: Projection, x: number, y: number) {
  const w = m.g * x + m.h * y + m.i
  return { x: (m.a * x + m.b * y + m.c) / w, y: (m.d * x + m.e * y + m.f) / w }
}

export function unproject(m: Projection, point: Point) {
  const a = m.a - m.g * point.x, b = m.b - m.h * point.x, c = m.i * point.x - m.c
  const d = m.d - m.g * point.y, e = m.e - m.h * point.y, f = m.i * point.y - m.f
  const det = a * e - b * d
  return { x: (c * e - b * f) / det, y: (a * f - c * d) / det }
}

export function cssMatrix(m: Projection, bounds: Rect, units = 1) {
  const { x, y } = bounds
  return `matrix3d(${m.a*units},${m.d*units},0,${m.g*units},${m.b*units},${m.e*units},0,${m.h*units},0,0,1,0,${m.a*x+m.b*y+m.c},${m.d*x+m.e*y+m.f},0,${m.g*x+m.h*y+m.i})`
}

export function layout(doc: Size, viewport: Size, camera: Camera, count: number) {
  const { width: w, height: h } = doc
  const { width: vw, height: vh } = viewport
  const { open, zoom, travel } = camera
  const span = Math.max(count - 1, 1)
  const portrait = vw < vh
  const maxYaw = portrait ? 0.71 : 0.59
  const maxPitch = portrait ? 0.46 : 0.205
  const yaw = open * maxYaw
  const pitch = open * maxPitch
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch)
  const unit = Math.max(w, h * 0.95)
  // Spread follows pointer travel linearly even as the camera turns.
  const separation = (portrait ? 0.76 : 1.22) * unit * Math.min(1, 0.3 + span * 0.14)
  const rise = portrait ? 0.69 : 0.335
  const perspective = 1 / (5.6 * unit)
  const fit = Math.min(vw * 0.92 / w, vh * 0.93 / h)
  // Fit the projected stack, including the magnification of the near corners.
  const xs = [], ys = []
  for (const z of [-separation / 2, separation / 2]) {
    for (const x of [-w / 2, w / 2]) for (const y of [-h / 2, h / 2]) {
      const skew = x * Math.sin(maxYaw)
      const divisor = 1 + (y * Math.sin(maxPitch) - skew * Math.cos(maxPitch) - z) * perspective
      xs.push((x * Math.cos(maxYaw) - z) / divisor)
      ys.push((skew * Math.sin(maxPitch) + y * Math.cos(maxPitch) + z * rise) / divisor)
    }
  }
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys)
  const spreadFit = Math.min(vw * 0.92 / (right - left), vh * 0.92 / (bottom - top))
  const baseScale = mix(fit, spreadFit, open)
  const depth = separation * open * spreadFit / (span * baseScale)
  const scale = baseScale * zoom
  const centerX = vw / 2 + camera.x - (left + right) * open * scale / 2
  const centerY = vh / 2 + camera.y - (top + bottom) * open * scale / 2

  function plane(index: number): Projection {
    const z = (index - (count - 1) / 2 - travel) * depth
    const g = -sy * cp * perspective, hP = sp * perspective
    const i = 1 - z * perspective - (w * g + h * hP) / 2
    const a = scale * cy, d = scale * sp * sy, e = scale * cp
    return {
      a: a + centerX * g, b: centerX * hP, c: centerX * i - a * w / 2 - z * scale,
      d: d + centerY * g, e: e + centerY * hP, f: centerY * i - (d * w + e * h) / 2 + z * rise * scale,
      g, h: hP, i,
    }
  }
  return { plane, scale, spacing: depth * scale }
}
export type Layout = ReturnType<typeof layout>

/** Invert projected movement along the depth line through the original grab point. */
export function draggedIndex(view: Layout, slot: number, grab: Point, pointer: Point, count: number) {
  const m = view.plane(slot)
  const next = view.plane(slot + 1)
  const p = project(m, grab.x, grab.y)
  const q = project(next, grab.x, grab.y)
  const dx = q.x - p.x, dy = q.y - p.y
  const t = ((pointer.x - p.x) * dx + (pointer.y - p.y) * dy) / (dx * dx + dy * dy)
  const divisor = m.g * grab.x + m.h * grab.y + m.i
  const ratio = (next.i - m.i) / divisor
  return clamp(slot + t / Math.max(0.01, 1 + ratio * (1 - t)), 0, count - 1)
}
