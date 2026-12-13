import { lens } from './lens.ts'
import type { Framing, Placements, Reconstruction } from './model.ts'
import { visibility } from './visibility.ts'

type Pixels = Pick<ImageData, 'data' | 'width' | 'height'>
const radius = 4
const diameter = 2 * radius + 1
const area = diameter ** 2
const median = (a: number[]) => a.sort((a, b) => a - b)[Math.floor(a.length / 2)]

function luma(image: Pixels) {
  const values = new Float32Array(image.width * image.height)
  for (let i = 0; i < values.length; i++) {
    const k = 4 * i
    values[i] = 0.299 * image.data[k] + 0.587 * image.data[k + 1] + 0.114 * image.data[k + 2]
  }
  return values
}

// Centered, normalized intensity correlation. Reject uniform patches and
// straight edges that can slide in either direction without changing score.
function template(source: Float32Array, width: number, i: number) {
  const patch = new Float32Array(area)
  let sum = 0,
    variance = 0,
    xx = 0,
    xy = 0,
    yy = 0,
    k = 0
  for (let y = -radius; y <= radius; y++)
    for (let x = -radius; x <= radius; x++) {
      const p = i + y * width + x,
        value = source[p]
      patch[k++] = value
      sum += value
      variance += value * value
      if (x === radius || y === radius) continue
      const dx = source[p + 1] - value,
        dy = source[p + width] - value
      xx += dx * dx
      xy += dx * dy
      yy += dy * dy
    }
  variance -= (sum * sum) / area
  if (variance < area * 11 * 11 || xx * yy - xy * xy < 0.03 * (xx + yy) ** 2) return
  for (let i = 0; i < area; i++) patch[i] -= sum / area
  return function score(target: Float32Array, i: number) {
    let cross = 0,
      sum = 0,
      energy = 0,
      k = 0
    for (let y = -radius; y <= radius; y++) {
      const start = i + y * width - radius
      for (let j = start; j < start + diameter; j++) {
        const v = target[j]
        cross += patch[k++] * v
        sum += v
        energy += v * v
      }
    }
    energy -= (sum * sum) / area
    return energy < area * 7 * 7 ? -1 : cross / Math.sqrt(energy * variance)
  }
}

interface Match {
  x: number
  y: number
  fraction: number
  error: number
}
function summarize(matches: Match[], min: number) {
  if (matches.length < min) return
  const fraction = median(matches.map((m) => m.fraction))
  const consistent = matches.filter((m) => Math.abs(m.fraction - fraction) < 0.22)
  if (consistent.length < Math.max(min, 0.7 * matches.length)) return
  const span = (values: number[]) => Math.max(...values) - Math.min(...values)
  // Several adjacent matches within a single logo aren't a camera estimate.
  if (Math.hypot(span(consistent.map((m) => m.x)), span(consistent.map((m) => m.y))) < (min > 3 ? 55 : 18))
    return
  return { fraction, matches: consistent.length, medianErrorPx: median(consistent.map((m) => m.error)) }
}

// A confidence-gated local check, never an instruction to retry. Estimate
// displacement only where the same surface is visible in both shots. A
// generated view can have no surviving texture matches. That is inconclusive.
export function assessMotion(
  source: Pixels,
  output: Pixels,
  model: Reconstruction,
  positions: Placements,
  frame: Framing | null,
) {
  const { width: w, height: h } = source
  if (w !== output.width || h !== output.height || Math.max(w, h) > 512 || Math.min(w, h) < 24) return
  if ([source, output].some((p) => p.data.length !== w * h * 4)) return
  const { original, objects, aspect } = model
  const target = frame ?? original
  const origins = objects.map((s) => s.origin)
  const before = visibility(model, origins, original, w, h)
  const after = visibility(model, positions, target, w, h)
  const from = lens(original, aspect),
    to = lens(target, aspect)
  const sourceValues = luma(source),
    targetValues = luma(output)
  const camera: Match[] = []
  const edits = objects.map(() => ({ matches: [] as Match[], stale: 0, available: 0 }))
  const offsets = [-w * radius, -radius, radius, w * radius]
  const inside = (x: number, y: number) => x >= radius && x < w - radius && y >= radius && y < h - radius
  const stride = Math.max(10, Math.round(Math.max(w, h) / 24))
  for (let y = radius; y < h - radius; y += stride)
    for (let x = radius; x < w - radius; x += stride) {
      const i = y * w + x,
        id = before.ids[i]
      if (!id || offsets.some((d) => before.ids[i + d] !== id)) continue
      const index = id - 1,
        origin = origins[index],
        p = positions[index]
      const moved = !p || Math.hypot(p.x - origin.x, p.y - origin.y, p.z - origin.z) >= 0.001
      if (!moved && (!frame || ['person', 'walking', 'seated'].includes(objects[index].kind))) continue
      const score = template(sourceValues, w, i)
      if (!score) continue
      const edit = edits[index]
      if (!frame && moved && after.ids[i] !== id) {
        edit.available++
        if (score(targetValues, i) > 0.95) edit.stale++
      }
      if (!p) continue
      const world = from.unproject((x + 0.5) / w, (y + 0.5) / h, before.depth[i])
      const q = to.project({
        x: world.x + p.x - origin.x,
        y: world.y + p.y - origin.y,
        z: world.z + p.z - origin.z,
      })
      if (!q) continue
      const X = Math.floor(q.x * w),
        Y = Math.floor(q.y * h),
        j = Y * w + X
      const dx = X - x,
        dy = Y - y,
        distance = Math.hypot(dx, dy)
      if (
        distance < 10 ||
        !inside(X, Y) ||
        after.ids[j] !== id ||
        offsets.some((d) => after.ids[j + d] !== id) ||
        Math.abs(after.depth[j] / q.depth - 1) > 0.045
      )
        continue
      // Search the expected trajectory including the old position, wrong-way
      // movement and overshoot. Preserve the runner-up to reject repetitions.
      let best = -1,
        next = -1,
        mx = 0,
        my = 0
      const steps = Math.min(48, Math.ceil(distance / 5))
      for (let s = -Math.ceil(steps * 0.5); s <= steps * 1.5; s++) {
        const cx = x + Math.round((dx * s) / steps),
          cy = y + Math.round((dy * s) / steps)
        for (let v = cy - 2; v <= cy + 2; v++)
          for (let u = cx - 2; u <= cx + 2; u++) {
            if (!inside(u, v)) continue
            const rank = score(targetValues, v * w + u)
            if (rank < 0.65) continue
            const distinct = (mx - u) ** 2 + (my - v) ** 2 >= 25
            if (rank > best) {
              if (distinct) next = Math.max(next, best)
              best = rank
              mx = u
              my = v
            } else if (distinct) next = Math.max(next, rank)
          }
      }
      if (best < 0.82 || best - next < 0.075) continue
      const fraction = ((mx - x) * dx + (my - y) * dy) / (distance * distance)
      const collection = moved ? edit.matches : camera
      collection.push({ x, y, fraction, error: Math.hypot(mx - X, my - Y) })
    }
  const motion = summarize(camera, 6)
  const subjects = edits.map((e) => summarize(e.matches, 3))
  const stale = edits.findIndex((e) => e.stale >= 4 && e.stale >= 0.75 * e.available)
  const warning =
    motion && motion.fraction < -0.15
      ? 'The background appears to move in the opposite direction.'
      : motion && motion.fraction < 0.65
        ? 'The camera appears to have moved less than requested.'
        : motion && motion.fraction > 1.32
          ? 'The camera appears to have moved too far.'
          : stale >= 0
            ? 'Part of an edited subject may remain in its original location.'
            : subjects.some((m) => m && Math.abs(1 - m.fraction) > 0.35)
              ? 'A subject may have missed its saved position.'
              : undefined
  return { camera: motion, subjects, warning }
}
