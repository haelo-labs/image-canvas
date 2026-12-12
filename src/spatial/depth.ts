import { clamp } from '../canvas/camera.ts'
import { assemble, type Reconstruction, type Subject } from './model.ts'
import { surface } from '../document/composite.ts'

export interface DepthMap {
  width: number
  height: number
  values: Float32Array
}

export async function estimateDepth(image: HTMLCanvasElement, signal: AbortSignal): Promise<DepthMap> {
  const scale = 518 / Math.max(image.width, image.height)
  const side = (n: number) => Math.max(70, 14 * Math.round((n * scale) / 14))
  const width = side(image.width),
    height = side(image.height)
  const ctx = surface(width, height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, 0, 0, width, height)
  const pixels = ctx.getImageData(0, 0, width, height)
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const worker = new Worker(new URL('./depth.worker.ts', import.meta.url), { type: 'module' })
    function stop() {
      worker.terminate()
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }
    function cancel() {
      stop()
      reject(new Error('Depth estimation stopped'))
    }
    const timer = setTimeout(cancel, 20000)
    signal.addEventListener('abort', cancel, { once: true })
    worker.onerror = cancel
    worker.onmessage = ({ data }) => {
      stop()
      if (data.error) reject(new Error(data.error))
      else resolve(data)
    }
    worker.postMessage(pixels, [pixels.data.buffer])
  })
}

export interface Field extends DepthMap {
  // 0 is the fixed environment. A positive value is a one-based subject index.
  owners: Uint8Array
}

// Filter inverse depth locally, retaining jumps at silhouettes. Normalizing
// against robust percentiles prevents isolated outliers from flattening a room.
function normalize({ width, height, values }: DepthMap) {
  if (width < 2 || height < 2 || values.length !== width * height || !values.every(Number.isFinite)) return
  const sorted = values.slice().sort(),
    low = sorted[Math.floor(sorted.length * 0.005)]
  const range = sorted[Math.floor(sorted.length * 0.995)] - low
  if (range < 1e-5) return
  let src = values.map((d) => clamp((d - low) / range, 0, 1))
  let scratch = new Float32Array(src.length)
  for (const step of [1, width, 1, width]) {
    for (let i = 0; i < src.length; i++) {
      const v = src[i]
      let sum = v * 4,
        weight = 4
      for (let j = -3; j <= 3; j++) {
        const k = i + j * step
        if (k < 0 || k >= src.length || (step === 1 && Math.floor(k / width) !== Math.floor(i / width))) continue
        const delta = Math.abs(src[k] - v)
        const w = Math.max(0, 1 - delta / 0.055) * (4 - Math.abs(j))
        sum += src[k] * w
        weight += w
      }
      scratch[i] = sum / weight
    }
    const tmp = src
    src = scratch
    scratch = tmp
  }
  return src
}

// Estimate the object's visible surface from its central pixels. Prefer an
// occupied depth band to a single center pixel (windows, gaps and occluders).
function sample(object: Subject, field: DepthMap) {
  const { width: w, height: h, values } = field
  const { x, y, width, height } = object.box
  const bins = new Uint32Array(51)
  for (let j = Math.floor((y + 0.18 * height) * h); j < (y + 0.82 * height) * h; j++)
    for (let i = Math.floor((x + 0.28 * width) * w); i < (x + 0.72 * width) * w; i++)
      bins[Math.round(values[j * w + i] * 50)]++
  let best = 0,
    score = 0
  for (let k = 0; k < bins.length; k++) {
    const count = bins[k] * 2 + (bins[k - 1] ?? 0) + (bins[k + 1] ?? 0)
    if (count > score) {
      best = k
      score = count
    }
  }
  return best / 50
}

// A flat surface is affine in *inverse* depth under perspective. Fit
// coherent facades to planes so a small disparity error cannot bend windows
// and doorways during a wide orbit. Leave relief and occluders separate.
function straighten(field: Field, objects: Subject[]) {
  const { width, values, owners } = field
  const bins = objects.map((s) => (['building', 'fence', 'pagoda'].includes(s.kind) ? ([] as number[]) : null))
  for (let i = 0; i < values.length; i++) bins[owners[i] - 1]?.push(i)
  for (const pixels of bins) {
    if (!pixels || pixels.length < 100) continue
    let x = 0,
      y = 0,
      z = 0
    for (const i of pixels) {
      x += i % width
      y += Math.floor(i / width)
      z += values[i]
    }
    x /= pixels.length
    y /= pixels.length
    z /= pixels.length
    let xx = 0,
      xy = 0,
      yy = 0,
      xz = 0,
      yz = 0
    for (const i of pixels) {
      const u = (i % width) - x,
        v = Math.floor(i / width) - y,
        d = values[i] - z
      xx += u * u
      xy += u * v
      yy += v * v
      xz += u * d
      yz += v * d
    }
    const det = xx * yy - xy * xy
    if (det <= 0) continue
    const a = (xz * yy - yz * xy) / det,
      b = (yz * xx - xz * xy) / det
    const plane = (i: number) => z + a * ((i % width) - x) + b * (Math.floor(i / width) - y)
    let inliers = 0
    for (const i of pixels) if (Math.abs(values[i] - plane(i)) < 0.035) inliers++
    if (inliers < 0.75 * pixels.length) continue
    for (const i of pixels) {
      const d = plane(i) - values[i]
      values[i] += d * clamp((0.06 - Math.abs(d)) / 0.025, 0, 1)
    }
  }
}

// Fit disparity = a + b * relativeDepth to the semantic anchors. Weak end
// priors keep the fit monotone when the scene contains just one subject.
export function refineScene(scene: Reconstruction, map: DepthMap): Reconstruction {
  const values = normalize(map)
  if (!values) return scene
  const { width, height } = map
  const owners = new Uint8Array(values.length)
  const field = { width, height, values, owners }
  const bands = scene.objects.map((s) => sample(s, field))
  let n = 2,
    sx = 1,
    sy = 1 / 14 + 1 / 3,
    xx = 1,
    xy = 1 / 3
  bands.forEach((v, i) => {
    const s = scene.objects[i]
    const weight = clamp(Math.sqrt(s.box.width * s.box.height) * 3, 0.15, 1)
    const inverse = 1 / -s.origin.z
    n += weight
    sx += v * weight
    sy += inverse * weight
    xx += v * v * weight
    xy += v * inverse * weight
  })
  const slope = clamp((n * xy - sx * sy) / (n * xx - sx * sx), 0.16, 0.33)
  const intercept = clamp((sy - slope * sx) / n, 1 / 20, 1 / 8)
  const distance = (v: number) => 1 / (intercept + slope * v)
  const scores = new Float32Array(values.length).fill(Infinity)
  const objects = scene.objects.map((s, k) => {
    const b = s.box,
      band = bands[k]
    const estimated = distance(band)
    const tolerance = clamp((s.depth / estimated) * 0.35, 0.055, 0.15)
    for (let y = Math.floor(b.y * height); y < (b.y + b.height) * height && y < height; y++)
      for (let x = Math.floor(b.x * width); x < (b.x + b.width) * width && x < width; x++) {
        const i = y * width + x
        const residual = Math.abs(values[i] - band)
        if (residual > tolerance) continue
        const score = residual + 0.025 * Math.sqrt(b.width * b.height)
        if (score < scores[i]) {
          scores[i] = score
          owners[i] = k + 1
        }
      }
    // Move the entire volume along its viewing ray. Its image rectangle,
    // pose, and the original camera stay registered at the original pixels.
    const ratio = clamp(estimated / -s.origin.z, 0.63, 1.65)
    const { x, y, z } = s.origin
    return {
      ...s,
      origin: { x: x * ratio, y: y * ratio, z: z * ratio },
      width: s.width * ratio,
      height: s.height * ratio,
      depth: s.depth * ratio,
    }
  })
  straighten(field, objects)
  for (let i = 0; i < values.length; i++) {
    const k = owners[i] - 1
    // A compact foreground volume has very little depth compared with
    // its camera distance. Suppress ripple across its visible front.
    if (k >= 0 && objects[k].depth < -0.24 * objects[k].origin.z) {
      const d = bands[k] - values[i]
      values[i] += d * 0.8 * clamp((0.08 - Math.abs(d)) / 0.04, 0, 1)
    }
    values[i] = distance(values[i])
  }
  return { ...assemble(scene, objects), field }
}
