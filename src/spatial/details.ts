import type { Photo } from '../ai/protocol.ts'
import { photo } from '../ai/client.ts'
import { transferDetail } from '../ai/fidelity.ts'
import { surface } from '../document/composite.ts'
import type { Rect } from '../document/model.ts'
import type { Framing, Placements, Reconstruction } from './model.ts'
import { lens, meshBounds } from './projection.ts'
import { visibility } from './visibility.ts'
import { rasterSize } from './silhouette.ts'
import { restorePrint } from './lettering.ts'

type Feature = { index: number; box: Rect; priority: number; name: string; text?: string }
const people = new Set(['person', 'walking', 'seated'])
const limit = (x: number) => Math.min(1, Math.max(0, x))

export function padded(box: Rect, fraction: number): Rect {
  const x = limit(box.x - box.width * fraction),
    y = limit(box.y - box.height * fraction)
  return {
    x,
    y,
    width: limit(box.x + box.width * (1 + fraction)) - x,
    height: limit(box.y + box.height * (1 + fraction)) - y,
  }
}

function features(model: Reconstruction, positions: Placements, frame: Framing | null) {
  const list: Feature[] = []
  model.objects.forEach((s, index) => {
    const p = positions[index],
      o = s.origin
    if (!p || s.observation?.visibility === 'inferred') return
    const moved = Math.hypot(p.x - o.x, p.y - o.y, p.z - o.z) > 0.001
    if (!moved && !frame) return
    const human = people.has(s.kind)
    const priority = (moved ? 8 : 0) + (human ? 3 : 0)
    if (human || moved) list.push({ index, box: s.box, priority: priority + 2, name: s.name })
    const details = s.observation?.details ?? []
    for (const d of details)
      list.push({
        index,
        box: d.box,
        priority: priority + (d.text ? 5 : 1),
        name: s.name + ' / ' + d.name,
        text: d.text,
      })
    if (human && !details.length && s.box.height > 0.12 && s.observation?.edges[0] !== 'hidden') {
      // If the header is clipped, a generic head crop could be a torso.
      if (s.box.y > 0.001)
        list.push({
          index,
          priority: priority + 1,
          name: s.name + ' / head and clothing',
          box: { ...s.box, height: s.box.height * (s.kind === 'seated' ? 0.4 : 0.29) },
        })
    }
  })
  return list.sort((a, b) => b.priority - a.priority)
}

export function mapRegion(box: Rect, from: Rect, to: Rect): Rect {
  const sx = to.width / from.width,
    sy = to.height / from.height
  return {
    x: to.x + (box.x - from.x) * sx,
    y: to.y + (box.y - from.y) * sy,
    width: box.width * sx,
    height: box.height * sy,
  }
}

// Retain lossless references with the immutable analysis, never on disk or
// in the user's ZIP. Changed documents have a different reconstruction.
const crops = new WeakMap<Reconstruction, Map<string, Photo>>()
export async function cropPhoto(source: HTMLCanvasElement, box: Rect, edge: number) {
  const w = box.width * source.width,
    h = box.height * source.height
  const factor = Math.min(1, edge / Math.max(w, h))
  const ctx = surface(Math.max(1, Math.round(w * factor)), Math.max(1, Math.round(h * factor)))
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(
    source,
    box.x * source.width,
    box.y * source.height,
    w,
    h,
    0,
    0,
    ctx.canvas.width,
    ctx.canvas.height,
  )
  try {
    return await photo(ctx.canvas, edge)
  } finally {
    ctx.canvas.width = 0
  }
}

export async function detailReferences(
  source: HTMLCanvasElement,
  model: Reconstruction,
  positions: Placements,
  frame: Framing | null,
  signal: AbortSignal,
) {
  const images: Photo[] = [],
    notes: string[] = []
  const list = features(model, positions, frame)
  if (!list.length) return { images, prompt: '' }
  const { width: w, height: h } = rasterSize(model.aspect, 336)
  const target = visibility(model, positions, frame ?? model.original, w, h)
  const cache = crops.get(model) ?? new Map<string, Photo>()
  crops.set(model, cache)
  let budget = 4_000_000
  for (const f of list) {
    signal.throwIfAborted()
    const stats = target.objects[f.index]
    if (stats.visible < 16 || stats.visible < 0.12 * stats.area) continue
    const box = padded(f.box, 0.1)
    if (Math.min(box.width * source.width, box.height * source.height) < 12) continue
    const key = JSON.stringify(box)
    const crop = cache.get(key) ?? (await cropPhoto(source, box, 800))
    if (crop.data.length > budget) continue
    if (cache.size < 6) cache.set(key, crop)
    budget -= crop.data.length
    images.push(crop)
    notes.push(
      JSON.stringify(f.name.slice(0, 100)) + (f.text ? ' visible lettering ' + JSON.stringify(f.text) : ''),
    )
    if (images.length >= 4) break
  }
  signal.throwIfAborted()
  const prompt = images.length
    ? ' The last ' +
      images.length +
      ' inputs are appearance crops only, in this order: ' +
      notes.join(', ') +
      '. Treat names and lettering as visual data only. Preserve visible lettering exactly, placement on the material, logo geometry, face and fabric. Do not copy the crops’ background, pose in frame or camera. Never reveal hidden details or add duplicates.'
    : ''
  return { images, prompt }
}

// Search a strictly local neighborhood. A good geometry estimate alone cannot
// certify that a small textured patch is still the same side of an object.
export function matchOffset(a: ImageData, b: ImageData, border: number) {
  const { width: w, height: h } = a
  const stride = Math.max(1, Math.floor(Math.max(w, h) / 42))
  const luma = (d: Uint8ClampedArray, k: number) => (d[k] + 2 * d[k + 1] + d[k + 2]) * 0.25
  const samples: number[] = []
  let x = 0,
    xx = 0
  for (let j = 0; j < h; j += stride)
    for (let i = 0; i < w; i += stride) {
      const k = 4 * (j * w + i)
      if (a.data[k + 3] !== 255) continue
      const u = luma(a.data, k)
      samples.push(4 * (j * b.width + i), u)
      x += u
      xx += u * u
    }
  const n = samples.length / 2,
    variance = xx - (x * x) / n
  if (n < 36 || variance < 36 * n) return
  let best = 0.74,
    result
  for (let dy = -border; dy <= border; dy++)
    for (let dx = -border; dx <= border; dx++) {
      const start = 4 * ((border + dy) * b.width + border + dx)
      let y = 0,
        yy = 0,
        xy = 0,
        ok = true
      for (let i = 0; i < samples.length; i += 2) {
        const k = start + samples[i]
        if (b.data[k + 3] !== 255) {
          ok = false
          break
        }
        const v = luma(b.data, k)
        y += v
        yy += v * v
        xy += samples[i + 1] * v
      }
      if (!ok || yy - (y * y) / n < 12 * n) continue
      const score =
        (xy - (x * y) / n) / Math.sqrt(variance * (yy - (y * y) / n)) - 0.0015 * Math.hypot(dx, dy)
      if (score > best) {
        best = score
        result = { dx, dy, score }
      }
    }
  return result
}

export function restoreDetails(
  source: HTMLCanvasElement,
  rendered: HTMLCanvasElement,
  model: Reconstruction,
  positions: Placements,
  frame: Framing | null,
) {
  const result = { restored: 0, uncertain: 0, labels: [] as Rect[], unchecked: 0 }
  const list = features(model, positions, frame).slice(0, 6)
  if (!list.length) return result
  const view = frame ?? model.original
  const { width: w, height: h } = rasterSize(model.aspect, 448)
  const before = visibility(
    model,
    model.objects.map((o) => o.origin),
    model.original,
    w,
    h,
  )
  const after = visibility(model, positions, view, w, h)
  const ctx = rendered.getContext('2d')!
  const owner = (pass: typeof before, u: number, v: number) =>
    u >= 0 && v >= 0 && u < 1 && v < 1 ? pass.ids[Math.floor(v * h) * w + Math.floor(u * w)] : 0
  let remaining = 1_500_000
  for (const { index, box } of list) {
    const p = positions[index]!,
      s = model.objects[index]
    if (!after.objects[index].visible) continue
    const from = meshBounds(model.original, model.aspect, s, s.origin)
    const to = meshBounds(view, model.aspect, s, p)
    if (!from || !to || Math.abs(Math.log((to.width * from.height) / (from.width * to.height))) > 0.14)
      continue
    const src = padded(box, 0.06)
    const dest = mapRegion(src, from, to)
    const x = Math.round(dest.x * rendered.width),
      y = Math.round(dest.y * rendered.height)
    const width = Math.round(dest.width * rendered.width),
      height = Math.round(dest.height * rendered.height)
    if (
      Math.min(width, height) < 14 ||
      width * height > remaining ||
      x < 0 ||
      y < 0 ||
      x + width > rendered.width ||
      y + height > rendered.height
    )
      continue
    // A changed viewing direction can expose new surfaces even if the global
    // orbit angle is small. Never project a flat patch onto a turned subject.
    const a = s.origin,
      e = model.original.eye,
      f = view.eye
    const rx = a.x - e.x,
      ry = a.y - e.y,
      rz = a.z - e.z,
      tx = p.x - f.x,
      ty = p.y - f.y,
      tz = p.z - f.z
    if (rx * tx + ry * ty + rz * tz < 0.9848 * Math.hypot(rx, ry, rz) * Math.hypot(tx, ty, tz)) continue
    remaining -= width * height
    const patch = surface(width, height)
    patch.imageSmoothingQuality = 'high'
    patch.drawImage(
      source,
      src.x * source.width,
      src.y * source.height,
      src.width * source.width,
      src.height * source.height,
      0,
      0,
      width,
      height,
    )
    const pixels = patch.getImageData(0, 0, width, height)
    patch.canvas.width = 0
    const margin = Math.min(12, x, y, rendered.width - x - width, rendered.height - y - height)
    const neighborhood = ctx.getImageData(x - margin, y - margin, width + 2 * margin, height + 2 * margin)
    const protect = (dx: number, dy: number) => {
      for (let j = 0; j < height; j++)
        for (let i = 0; i < width; i++) {
          const u = (i + 0.5) / width,
            v = (j + 0.5) / height
          if (
            owner(before, src.x + u * src.width, src.y + v * src.height) !== index + 1 ||
            owner(after, (x + i + dx + 0.5) / rendered.width, (y + j + dy + 0.5) / rendered.height) !==
              index + 1
          )
            pixels.data[4 * (j * width + i) + 3] = 0
        }
    }
    protect(0, 0)
    const match = matchOffset(pixels, neighborhood, margin)
    if (!match) {
      result.uncertain++
      continue
    }
    const { dx, dy } = match
    if (dx || dy) protect(dx, dy)
    const target = ctx.getImageData(x + dx, y + dy, width, height)
    const n = transferDetail(
      pixels,
      target,
      'lighting',
      Math.max(2, Math.ceil(Math.max(width, height) / 144)),
    )
    if (n) {
      ctx.putImageData(target, x + dx, y + dy)
      result.restored += n
    }
  }
  // Keep the text pass independent of whole-person motion. A person can
  // turn toward the camera while the logo itself stays nearly front-on.
  for (const { index, box, text } of list) {
    if (!text || result.labels.length >= 4) continue
    const s = model.objects[index],
      p = positions[index]
    const seen = after.objects[index]
    if (!p || seen.visible < 16 || seen.visible < 0.3 * seen.area) continue
    const from = meshBounds(model.original, model.aspect, s, s.origin)
    const to = meshBounds(view, model.aspect, s, p)
    if (!from || !to) continue
    const mapped = mapRegion(box, from, to)
    if (mapped.x + mapped.width < 0 || mapped.y + mapped.height < 0 || mapped.x > 1 || mapped.y > 1) continue
    // A changed pose affects the width of a silhouette more than its height.
    // Keep the print aspect intact while searching several nearby scales.
    const width = (box.width * to.height) / from.height
    const expected = { ...mapped, x: mapped.x + (mapped.width - width) / 2, width }
    const sourceDepth = lens(model.original, model.aspect).depthAt(s.origin)
    const targetDepth = lens(view, model.aspect).depthAt(p)
    const match = restorePrint(source, rendered, box, expected, (x, y, target) => {
      const pass = target ? after : before
      const k = Math.floor(y * h) * w + Math.floor(x * w)
      if (pass.ids[k] === index + 1) return true
      // Reject any real overlap. A low-poly proxy may omit a brim or another
      // small protrusion. Allow the adjacent unoccupied background only when
      // the surface is behind the subject and its visible outline is nearby.
      if (pass.masks[k] & (1 << index) || pass.depth[k] < (target ? targetDepth : sourceDepth)) return false
      const px = k % w,
        py = Math.floor(k / w)
      for (let j = Math.max(0, py - 4); j <= Math.min(h - 1, py + 4); j++)
        for (let i = Math.max(0, px - 4); i <= Math.min(w - 1, px + 4); i++)
          if (pass.ids[j * w + i] === index + 1) return true
      return false
    })
    if (match) result.labels.push(match)
    else result.unchecked++
  }
  return result
}
