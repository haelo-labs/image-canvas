import type { Rect, Size } from '../document/model.ts'

// A successful photographic match identifies a region on one immutable
// bitmap. Read its current pixels on each use. Never retain a copy of an old
// label, guess its text or carry it over an edit that touched the region.
const labels = new WeakMap<ImageBitmap, Rect[]>()

export function rememberLabels(image: ImageBitmap, boxes: readonly Rect[]) {
  const valid = boxes
    .filter(
      (b) =>
        b.x >= 0 &&
        b.y >= 0 &&
        b.width > 0 &&
        b.height > 0 &&
        b.x + b.width <= 1.000001 &&
        b.y + b.height <= 1.000001,
    )
    .slice(0, 8)
  if (valid.length)
    labels.set(
      image,
      valid.map((box) => ({ ...box })),
    )
  else labels.delete(image)
}

export function plateLabels(image: ImageBitmap, from: Rect, to: Rect, exclude?: Rect) {
  const result: Rect[] = []
  for (const b of labels.get(image) ?? []) {
    const x = from.x + from.width * b.x,
      y = from.y + from.height * b.y
    const width = b.width * from.width,
      height = b.height * from.height
    if (
      exclude &&
      x < exclude.x + exclude.width &&
      y < exclude.y + exclude.height &&
      x + width > exclude.x &&
      y + height > exclude.y
    )
      continue
    if (x < to.x || y < to.y || x + width > to.x + to.width || y + height > to.y + to.height) continue
    result.push({
      x: (x - to.x) / to.width,
      y: (y - to.y) / to.height,
      width: width / to.width,
      height: height / to.height,
    })
  }
  return result
}

type Pixels = Size & { data: Uint8ClampedArray }
type Mode = 'separation' | 'lighting'
const luma = (d: Uint8ClampedArray, i: number) => (d[i] + 2 * d[i + 1] + d[i + 2]) * 0.25

// Match the material surrounding the label, excluding the lettering itself.
// A sharply rendered but misspelled logo can have just as much local contrast
// as its source. Its strokes are therefore poor evidence of registration.
export function matchLabel(a: Pixels, b: Pixels, box: Rect, mode: Mode) {
  const { width: w, height: h } = a
  if (w !== b.width || h !== b.height || box.width < 3 || box.height < 3) return
  const right = box.x + box.width,
    bottom = box.y + box.height
  const stride = Math.max(1, Math.floor(Math.max(w, h) / 72))
  const ring: number[] = []
  for (let y = 0; y < h; y += stride)
    for (let x = 0; x < w; x += stride) {
      if (x >= box.x - 2 && x < right + 2 && y >= box.y - 2 && y < bottom + 2) continue
      const i = (y * w + x) * 4
      if (a.data[i + 3] === 255) ring.push(i)
    }
  if (ring.length < 48) return
  let best = 0.78,
    match
  for (let dy = -4; dy <= 4; dy++)
    for (let dx = -4; dx <= 4; dx++) {
      if (box.x + dx < 0 || box.y + dy < 0 || right + dx > w || bottom + dy > h) continue
      const offset = (dy * w + dx) * 4
      const rgb = [0, 0, 0, 0, 0, 0]
      let n = 0,
        xx = 0,
        xy = 0,
        yy = 0,
        sides = 0
      for (const i of ring) {
        const x = (i / 4) % w,
          y = Math.floor(i / 4 / w)
        const j = i + offset
        if (x + dx < 0 || x + dx >= w || j < 0 || j >= b.data.length || b.data[j + 3] !== 255) continue
        const u = luma(a.data, i),
          v = luma(b.data, j)
        xx += u * u
        xy += u * v
        yy += v * v
        for (let c = 0; c < 3; c++) {
          rgb[c] += a.data[i + c]
          rgb[c + 3] += b.data[j + c]
        }
        sides |= (x < box.x ? 1 : x >= right ? 2 : 0) | (y < box.y ? 4 : y >= bottom ? 8 : 0)
        n++
      }
      if (n < Math.max(48, ring.length * 0.6) || ((sides & 3) !== 3 && (sides & 12) !== 12)) continue
      const sx = (rgb[0] + 2 * rgb[1] + rgb[2]) / 4,
        sy = (rgb[3] + 2 * rgb[4] + rgb[5]) / 4
      const va = xx - (sx * sx) / n,
        vb = yy - (sy * sy) / n
      if (va < 64 * n || vb < 25 * n) continue
      const score = (xy - (sx * sy) / n) / Math.sqrt(va * vb) - 0.009 * Math.hypot(dx, dy)
      if (score <= best) continue
      const gain = [0, 1, 2].map((c) => (rgb[c + 3] + 9 * n) / (rgb[c] + 9 * n))
      if (mode === 'separation' && gain.some((_, c) => Math.abs(rgb[c] - rgb[c + 3]) > 21 * n)) continue
      if (gain.some((v) => v < 0.25 || v > 2.8)) continue
      best = score
      match = { dx, dy, gain: mode === 'lighting' ? gain : [1, 1, 1] }
    }
  if (!match) return
  const offset = (match.dy * w + match.dx) * 4
  const difference = [0, 0, 0]
  for (let y = box.y; y < bottom; y++)
    for (let x = box.x; x < right; x++) {
      const i = (y * w + x) * 4,
        j = i + offset
      // Source alpha has already had all higher layers subtracted.
      if (a.data[i + 3] !== 255 || a.data[j + 3] !== 255 || b.data[j + 3] !== 255) return
      for (let c = 0; c < 3; c++) difference[c] += (a.data[i + c] + 9) * match.gain[c] - 9 - b.data[j + c]
    }
  if (difference.some((v) => Math.abs(v) > 40 * box.width * box.height)) return
  return match
}

export function restoreLabel(
  a: Pixels,
  out: Pixels,
  box: Rect,
  match: NonNullable<ReturnType<typeof matchLabel>>,
) {
  const { width: w, height: h } = a
  const { dx, dy, gain } = match
  const right = box.x + box.width,
    bottom = box.y + box.height
  const feather = 4
  for (let y = Math.max(0, box.y - feather); y < Math.min(h, bottom + feather); y++)
    for (let x = Math.max(0, box.x - feather); x < Math.min(w, right + feather); x++) {
      if (x + dx < 0 || x + dx >= w || y + dy < 0 || y + dy >= h) continue
      const i = (y * w + x) * 4,
        j = i + (dy * w + dx) * 4
      if (a.data[i + 3] !== 255 || a.data[j + 3] !== 255 || out.data[j + 3] !== 255) continue
      const mix = 1 - Math.max(0, box.x - x, x + 1 - right, box.y - y, y + 1 - bottom) / feather
      for (let c = 0; c < 3; c++) {
        const adjusted = (a.data[i + c] + 9) * gain[c] - 9
        out.data[j + c] += (adjusted - out.data[j + c]) * mix
      }
    }
}
