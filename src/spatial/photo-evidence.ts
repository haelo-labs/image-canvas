import { keepsSubject } from './occlusion.ts'
import { surface } from '../document/composite.ts'
import type { ImageDocument } from '../document/model.ts'
import { fitSubject } from './fit.ts'
import type { Reconstruction, Subject } from './model.ts'
import { meshBounds } from './projection.ts'
import { visibility } from './visibility.ts'

type Pixels = Pick<ImageData, 'data' | 'width' | 'height'>
export type SourcePhoto = HTMLCanvasElement | Pixels

// Work exclusively from the visible composition. When no canvas was supplied,
// only an unmodified single full-frame raster has unambiguous registration.
function readPhoto(doc?: ImageDocument, photo?: SourcePhoto): Pixels | undefined {
  let image: HTMLCanvasElement | ImageBitmap
  if (photo) {
    if ('data' in photo) return photo
    image = photo
  } else {
    const layer = doc?.layers[0]
    if (
      !doc ||
      !layer ||
      doc.layers.length !== 1 ||
      !layer.visible ||
      layer.opacity !== 1 ||
      layer.light ||
      layer.shadow ||
      layer.x ||
      layer.y ||
      layer.width !== doc.width ||
      layer.height !== doc.height ||
      typeof document === 'undefined'
    )
      return
    image = layer.image
  }
  if (!image.width || !image.height) return
  const factor = Math.min(1, 448 / Math.max(image.width, image.height))
  const width = Math.round(image.width * factor),
    height = Math.round(image.height * factor)
  if (Math.min(width, height) < 32) return
  try {
    const context = surface(width, height)
    context.drawImage(image, 0, 0, width, height)
    return context.getImageData(0, 0, width, height)
  } catch {
    // RGB evidence is optional. A discarded or inaccessible canvas cannot
    // justify modifying either the observations or the estimated geometry.
    return
  }
}

interface Contour {
  area: number
  visible: number
  count: number
  aligned: number
  loss: number
  sides: { total: number; shifts: number[] }[]
}
function contour({ area, visible }: { area: number; visible: number }): Contour {
  return {
    area,
    visible,
    count: 0,
    aligned: 0,
    loss: 0,
    sides: Array.from({ length: 4 }, () => ({ total: 0, shifts: [] })),
  }
}

export function photoEvidence(scene: Reconstruction, doc?: ImageDocument, photo?: SourcePhoto) {
  const pixels = readPhoto(doc, photo)
  if (!pixels) return
  const { width: w, height: h, data } = pixels
  if (
    !Number.isSafeInteger(w) ||
    !Number.isSafeInteger(h) ||
    data.length !== w * h * 4 ||
    Math.min(w, h) < 32 ||
    Math.abs(w / h / scene.aspect - 1) > 0.02
  )
    return
  const factor = Math.min(1, 448 / Math.max(w, h))
  const width = Math.round(w * factor),
    height = Math.round(h * factor)
  if (Math.min(width, height) < 32) return
  const n = width * height
  const rgb = new Uint8Array(3 * n)
  for (let y = 0; y < height; y++) {
    const row = w * Math.floor(((y + 0.5) * h) / height)
    for (let x = 0; x < width; x++) {
      const i = 4 * (row + Math.floor(((x + 0.5) * w) / width))
      if (data[i + 3] < 250) return
      const k = 3 * (y * width + x)
      rgb[k] = data[i]
      rgb[k + 1] = data[i + 1]
      rgb[k + 2] = data[i + 2]
    }
  }

  // Color differences across a two-pixel neighborhood retain equal-luma
  // boundaries. A local maximum must also beat its competing edges. Busy
  // texture, a weak gradient or another foreground subject is inconclusive.
  function contrast(i: number, step: number) {
    let sum = 0
    for (let c = 0; c < 3; c++) {
      const k = 3 * i + c,
        d = 3 * step
      const delta = rgb[k] + rgb[k + d] - rgb[k - d] - rgb[k - 2 * d]
      sum += delta * delta
    }
    return Math.sqrt(sum / 12)
  }
  const horizontal = new Float32Array(n),
    vertical = new Float32Array(n)
  let edges = 0
  for (let y = 2; y < height - 1; y++)
    for (let x = 2; x < width - 1; x++) {
      const i = y * width + x
      horizontal[i] = contrast(i, 1)
      vertical[i] = contrast(i, width)
      if (Math.max(horizontal[i], vertical[i]) > 25) edges++
    }
  if (edges < 24 || edges > n * 0.52) return

  const radii = scene.objects.map((s) =>
    Math.min(10, Math.max(3, Math.round(0.08 * Math.min(width * s.box.width, height * s.box.height)))),
  )
  function sample(objects: Subject[]) {
    const {
      ids,
      depth,
      masks,
      objects: stats,
    } = visibility(
      { ...scene, objects },
      objects.map((s) => s.origin),
      scene.original,
      width,
      height,
    )
    const training = stats.map(contour),
      validation = stats.map(contour)
    // Each scanline provides at most one exterior crossing per side of a
    // subject. Alternate spatial blocks stay out of the fit entirely.
    function scan(start: number, step: number, size: number, line: number) {
      const axis = step === 1 ? 1 : 0
      const profile = step === 1 ? horizontal : vertical
      const set = Math.floor(line / 4) % 2 ? training : validation
      const seen = new Uint32Array(2)
      for (let j = 1, i = start + step; j < size; j++, i += step) {
        const a = ids[i - step],
          b = ids[i]
        if (a === b) continue
        const high = depth[i - step] < depth[i] ? 1 : 0
        const k = (high ? a : b) - 1,
          background = high ? b : a
        // A foreground silhouette often borders another object, e.g. a
        // person against a wall. Attribute the edge only to the nearer
        // surface and exclude intersections and nearly coplanar contacts.
        if (
          background &&
          (Math.min(depth[i - step], depth[i]) > 0.94 * Math.max(depth[i - step], depth[i]) ||
            masks[high ? i : i - step] & (1 << k))
        )
          continue
        if (seen[high] & (1 << k)) continue
        seen[high] |= 1 << k
        const side = axis + 2 * high
        const edge = objects[k].observation?.edges[side]
        if (edge && edge !== 'visible') continue
        const radius = radii[k]
        if (j < radius + 2 || j >= size - radius - 1) continue
        let peak = 0,
          shift = 0,
          foreign = false
        for (let offset = -radius; offset <= radius; offset++) {
          const index = i + offset * step
          if (ids[index] && ids[index] !== k + 1 && ids[index] !== background) foreign = true
          const v = profile[index]
          if (v > peak) {
            peak = v
            shift = offset
          }
        }
        if (foreign) continue
        const result = set[k],
          bucket = result.sides[side]
        bucket.total++
        result.count++
        let competing = 0
        for (let offset = -radius; offset <= radius; offset++)
          if (Math.abs(offset - shift) > 2) competing = Math.max(competing, profile[i + offset * step])
        if (peak < 25 || competing > peak * 0.72) {
          result.loss += radius
          continue
        }
        if (Math.abs(shift) <= 1) result.aligned++
        result.loss += Math.abs(shift)
        bucket.shifts.push(shift)
      }
    }
    for (let y = 2; y < height - 2; y++) scan(y * width, 1, width, y)
    for (let x = 2; x < width - 2; x++) scan(x, width, height, x)
    return { training, validation }
  }

  function propose(s: Subject, stats: Contour) {
    if (
      stats.count < 24 ||
      s.surface ||
      s.observation?.visibility === 'inferred' ||
      ['floor', 'ceiling', 'platform', 'terrain'].includes(s.kind)
    )
      return s
    let supported = 0
    const shifts = stats.sides.map(({ total, shifts }, j) => {
      if (shifts.length < Math.max(6, total * 0.55)) return 0
      shifts.sort((a, b) => a - b)
      const value = shifts[shifts.length >> 1]
      if (shifts.filter((v) => Math.abs(v - value) <= 1).length < 0.7 * shifts.length) return 0
      supported++
      return value / (j % 2 ? width : height)
    })
    if (supported < 2 || shifts.every((v) => !v)) return s
    const r = meshBounds(scene.original, scene.aspect, s, s.origin)
    if (!r) return s
    const [t, l, b, right] = shifts
    const box = { x: r.x + l, y: r.y + t, width: r.width + right - l, height: r.height + b - t }
    if (Math.abs(box.width / r.width - 1) > 0.12 || Math.abs(box.height / r.height - 1) > 0.12) return s
    const next = fitSubject(scene, { ...s, box })
    if (Math.abs(next.height / s.height - 1) > 0.15 || Math.abs(next.width / s.width - 1) > 0.15) return s
    return { ...next, box: s.box }
  }

  const before = sample(scene.objects)
  let reference = before.validation
  function refine() {
    const candidates = scene.objects.map((s, i) => propose(s, before.training[i]))
    if (candidates.every((s, i) => s === scene.objects[i])) return scene
    const trial = sample(candidates).validation
    const objects = scene.objects.map((s, i) => {
      const a = before.validation[i],
        b = trial[i]
      if (
        a.count < 20 ||
        b.count < a.count * 0.8 ||
        b.aligned < b.count * 0.4 ||
        b.aligned / b.count < a.aligned / a.count + 0.1 ||
        b.loss / b.count > (0.85 * a.loss) / a.count
      )
        return s
      return candidates[i]
    })
    if (objects.every((s, i) => s === scene.objects[i])) return scene
    const check = sample(objects).validation
    if (!preserves(check)) return scene
    reference = check
    return { ...scene, objects }
  }
  function preserves(after: Contour[]) {
    return reference.every((a, i) => {
      if (!keepsSubject(scene.objects[i], a, after[i])) return false
      if (a.count < 20 || a.aligned < a.count * 0.5) return true
      const b = after[i]
      return (
        b.count >= 0.7 * a.count &&
        b.aligned / b.count >= a.aligned / a.count - 0.18 &&
        b.loss / b.count <= a.loss / a.count + 1.15
      )
    })
  }
  return { refine, accepts: (trial: Reconstruction) => preserves(sample(trial.objects).validation) }
}
