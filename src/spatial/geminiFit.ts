import { clamp } from '../canvas/camera.ts'
import type { SurfaceMesh } from './evidence.ts'
import type { Reconstruction } from './model.ts'
import { projector } from './projection.ts'
import type { PhotoRaster } from './geminiSegments.ts'
import { visibility } from './visibility.ts'

// Smooth three times with a box filter to approximate a Gaussian at the
// registration scale. Work on a coarse grid to avoid chasing thin spokes.
function blur(a: Float32Array, w: number, r: number) {
  const temp = new Float32Array(a.length)
  function sweep(
    src: Float32Array,
    dest: Float32Array,
    n: number,
    lines: number,
    step: number,
    stride: number,
  ) {
    for (let i = 0; i < lines; i++) {
      let total = 0
      const start = i * stride
      for (let j = -r; j < n; j++) {
        if (j + r < n) total += src[start + (j + r) * step]
        if (j > r) total -= src[start + (j - r - 1) * step]
        if (j >= 0) dest[start + j * step] = total / (2 * r + 1)
      }
    }
  }
  for (let k = 0; k < 3; k++) {
    sweep(a, temp, w, a.length / w, 1, w)
    sweep(temp, a, a.length / w, w, w, 1)
  }
}

// Register soft silhouettes in the original camera. The displacement field
// is shared through the full volume, preserving the original optical depth.
function flow(raster: PhotoRaster, target: Uint8Array, id: number, radius: number) {
  const { width, height, ids } = raster
  const box = raster.objects[id - 1].box!
  const step = Math.max(2, Math.floor(radius / 4)),
    r = Math.round(radius / step)
  const left = Math.max(0, Math.floor(box.x * width) - 6 * radius)
  const top = Math.max(0, Math.floor(box.y * height) - 6 * radius)
  const w = Math.ceil((Math.min(width, (box.x + box.width) * width + 6 * radius) - left) / step)
  const h = Math.ceil((Math.min(height, (box.y + box.height) * height + 6 * radius) - top) / step)
  const a = new Float32Array(w * h),
    b = new Float32Array(w * h)
  for (let y = 0; y < h * step && y + top < height; y++) {
    for (let x = 0; x < w * step && x + left < width; x++) {
      const i = (y + top) * width + x + left
      const j = Math.floor(y / step) * w + Math.floor(x / step)
      if (ids[i] === id) a[j] += 1 / (step * step)
      if (target[i] === id) b[j] += 1 / (step * step)
    }
  }
  blur(a, w, r)
  blur(b, w, r)
  const dx = new Float32Array(a.length),
    dy = new Float32Array(a.length)
  for (let i = w + 1; i < a.length - w - 1; i++) {
    if (i % w === 0 || i % w === w - 1) continue
    const gx = (a[i + 1] - a[i - 1] + b[i + 1] - b[i - 1]) * 0.25
    const gy = (a[i + w] - a[i - w] + b[i + w] - b[i - w]) * 0.25
    const diff = a[i] - b[i]
    const force = (1.45 * step * diff) / (gx * gx + gy * gy + (diff * diff + 0.006) / (r * r))
    dx[i] = gx * force
    dy[i] = gy * force
  }
  blur(dx, w, r)
  blur(dy, w, r)
  return (x: number, y: number, axis: number) => {
    const u = (x - left) / step - 0.5,
      v = (y - top) / step - 0.5
    if (u < 0 || v < 0 || u >= w - 1 || v >= h - 1) return 0
    const i = Math.floor(v) * w + Math.floor(u),
      fx = u % 1,
      fy = v % 1
    const f = axis === 0 ? dx : dy
    return (1 - fy) * ((1 - fx) * f[i] + fx * f[i + 1]) + fy * ((1 - fx) * f[i + w] + fx * f[i + w + 1])
  }
}

export function scores(raster: PhotoRaster, target: Uint8Array) {
  const area = new Uint32Array(1 + raster.objects.length),
    hits = new Uint32Array(area.length)
  for (let i = 0; i < target.length; i++) {
    const a = target[i],
      b = raster.ids[i]
    area[a]++
    if (a === b) hits[a]++
    else area[b]++
  }
  return raster.objects.map((_, j) => hits[j + 1] / Math.max(1, area[j + 1]))
}

// A 2D silhouette shift can shear a hidden surface that happens to lie on
// the same ray. Extend the *displacement* harmonically along the remeshed
// surface, keeping visible vertices, contact points and rigid parts fixed.
// Adjacent pixels across an occlusion need not be neighbors in this graph.
function relaxHidden(
  scene: Reconstruction,
  index: number,
  rest: SurfaceMesh,
  fitted: SurfaceMesh,
  weights: Float32Array,
  raster: PhotoRaster,
) {
  const count = weights.length
  const object = scene.objects[index]
  const { width, height, depth, ids } = raster
  const projected = projector(scene.original, scene.aspect).coordinates(fitted, object.origin)
  const delta = new Float32Array(count * 3)
  const hidden: number[] = []
  for (let i = 0; i < count; i++) {
    const j = i * 3
    for (let k = j; k < j + 3; k++) delta[k] = fitted.xyz[k] - rest.xyz[k]
    if (weights[i] < 0.06 || rest.xyz[j + 1] < object.height * 0.025) continue
    const z = projected[j + 2]
    const x = Math.floor(((1 + projected[j] / z) * width) / 2)
    const y = Math.floor(((1 - projected[j + 1] / z) * height) / 2)
    if (z > 0 && x >= 0 && x < width && y >= 0 && y < height) {
      const pixel = y * width + x
      if (ids[pixel] === index + 1 && z - depth[pixel] < 0.015 * object.height) continue
    }
    hidden.push(i)
  }
  if (!hidden.length) return

  // Surface nets produces consistently wound triangles for the closed volume
  // first. Each directed edge contributes one neighbor. The appended rigid
  // geometry has separate indices and never participates in relaxation.
  const edges = rest.indices
  const degree = new Uint32Array(count)
  const offsets = new Uint32Array(count + 1)
  for (let k = 0; k < edges.length && edges[k] < count; k++) degree[edges[k]]++
  for (let i = 0; i < count; i++) offsets[i + 1] = offsets[i] + degree[i]
  const neighbors = new Uint32Array(offsets[count])
  for (let k = 0; k < neighbors.length; k++) {
    const i = edges[k]
    neighbors[offsets[i] + --degree[i]] = 3 * edges[k % 3 === 2 ? k - 2 : k + 1]
  }
  // Bound the diffusion radius to roughly sqrt(290) edges. Distant hidden
  // patches retain their coarse alignment when no closer anchor exists.
  for (let pass = 0; pass < 290; pass++) {
    for (const i of hidden) {
      let x = 0,
        y = 0,
        z = 0
      for (let k = offsets[i]; k < offsets[i + 1]; k++) {
        const j = neighbors[k]
        x += delta[j]
        y += delta[j + 1]
        z += delta[j + 2]
      }
      const scale = 1 / Math.max(1, offsets[i + 1] - offsets[i])
      delta[3 * i] = x * scale
      delta[3 * i + 1] = y * scale
      delta[3 * i + 2] = z * scale
    }
  }
  for (const i of hidden)
    for (let k = i * 3; k < i * 3 + 3; k++) fitted.xyz[k] = rest.xyz[k] + delta[k]
}

export function fitInstances(
  scene: Reconstruction,
  base: SurfaceMesh[],
  before: PhotoRaster,
  target: Uint8Array,
  weights: Float32Array[],
) {
  const { width: w, height: h } = before
  const camera = projector(scene.original, scene.aspect)
  const positions = scene.objects.map((s) => s.origin)
  const screen = camera.camera.matrixWorld.elements
  let raster = before
  const initial = scores(before, target)
  let current = base

  for (const scale of [0.016, 0.012, 0.009, 0.007, 0.005, 0.003, 0.002]) {
    const radius = Math.max(3, Math.round(scale * Math.max(w, h)))
    const proposal = current.map((mesh, index) => {
      const s = scene.objects[index]
      const obj = raster.objects[index]
      if (
        !weights[index].length ||
        !obj.box ||
        s.surface ||
        obj.visible < Math.max(800, radius ** 2 * 9) ||
        initial[index] < 0.42 ||
        obj.visible > 0.15 * w * h ||
        Math.min(obj.box.width * w, obj.box.height * h) < 2 * radius
      )
        return mesh
      const sample = flow(raster, target, index + 1, radius)
      const xy = camera.coordinates(mesh, s.origin)
      const xyz = mesh.xyz.slice()
      for (let j = 0; j < weights[index].length * 3; j += 3) {
        const z = xy[j + 2]
        if (z <= 0.025) continue
        const u = ((1 + xy[j] / z) * w) / 2,
          v = ((1 - xy[j + 1] / z) * h) / 2
        // Lock support contacts. Suppress the unreliable field where the
        // silhouette is clipped at the border of the photograph.
        const margin = Math.min(u, w - u, v, h - v)
        const fade =
          weights[index][j / 3] *
          clamp(margin / radius - 0.5, 0, 1) *
          clamp((base[index].xyz[j + 1] / s.height - 0.025) * 12, 0, 1)
        if (!fade) continue
        const factor = (fade * z) / (scene.focal * h)
        const dx = sample(u, v, 0) * factor,
          dy = -sample(u, v, 1) * factor
        for (let k = 0; k < 3; k++) xyz[j + k] += screen[k] * dx + screen[4 + k] * dy
      }
      return { xyz, indices: mesh.indices }
    })
    if (proposal.every((m, i) => m === current[i])) continue
    const trial = visibility(scene, positions, scene.original, w, h, proposal)
    const previous = scores(raster, target),
      next = scores(trial, target)
    current = proposal.map((mesh, i) => {
      if (mesh === current[i] || next[i] <= previous[i] + 0.00025) return current[i]
      return mesh
    })
    raster = visibility(scene, positions, scene.original, w, h, current)
  }
  if (current !== base) {
    current.forEach((mesh, i) => {
      if (mesh !== base[i]) relaxHidden(scene, i, base[i], mesh, weights[i], raster)
    })
    raster = visibility(scene, positions, scene.original, w, h, current)
  }
  return { current, raster }
}
