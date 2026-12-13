import type { Rect } from '../document/model.ts'
import { surface } from '../document/composite.ts'

type Pixels = Pick<ImageData, 'width' | 'height' | 'data'>
const clamp = (x: number) => Math.max(0, Math.min(1, x))

// Box-filtered luminance lets individual strokes change while the lines of
// type, margins and material still register. Work on small local crops only.
function integral({ width, height, data }: Pixels) {
  const pitch = width + 1
  const sums = new Float64Array(pitch * (height + 1))
  for (let y = 0; y < height; y++) {
    let v = 0
    for (let x = 0; x < width; x++) {
      const k = (y * width + x) * 4
      v += (data[k] + data[k + 1] * 2 + data[k + 2]) / 4
      const i = (y + 1) * pitch + x + 1
      sums[i] = v + sums[i - pitch]
    }
  }
  return (x: number, y: number, w: number, h: number) => {
    const i = y * pitch + x,
      j = i + h * pitch
    return (sums[j + w] - sums[j] - sums[i + w] + sums[i]) / (w * h)
  }
}

// The reference includes a margin around the lettering. Compare both the ink
// pattern and the surrounding surface. Refuse ambiguous, clipped and blank hits.
export function locatePrint(source: Pixels, search: Pixels) {
  const { width: w, height: h } = source
  if (Math.min(w, h) < 14 || Math.max(search.width, search.height) > 384) return
  const a = integral(source),
    b = integral(search)
  const grid = 10
  function sample(patch: ReturnType<typeof integral>, width: number, height: number) {
    const sw = Math.max(2, Math.round(width / grid)),
      sh = Math.max(2, Math.round(height / grid))
    const dx = Array.from({ length: grid }, (_, i) => Math.round((i * (width - sw)) / (grid - 1)))
    const dy = Array.from({ length: grid }, (_, i) => Math.round((i * (height - sh)) / (grid - 1)))
    return (u: number, v: number, x: number, y: number) => patch(x + dx[u], y + dy[v], sw, sh)
  }
  const read = sample(a, w, h)
  const ref = new Float64Array(grid * grid)
  let sx = 0,
    xx = 0
  for (let j = 0, k = 0; j < grid; j++)
    for (let i = 0; i < grid; i++, k++) {
      const v = (ref[k] = read(i, j, 0, 0))
      sx += v
      xx += v * v
    }
  const n = ref.length
  const variance = (xx - (sx * sx) / n) / n
  if (variance < 85) return
  const hits: (Rect & { score: number })[] = []
  let best = 0
  for (const factor of [0.72, 0.82, 0.91, 1, 1.1, 1.21, 1.33]) {
    const width = Math.round(w * factor),
      height = Math.round(h * factor)
    const target = sample(b, width, height)
    const stride = Math.max(1, Math.floor(Math.min(width, height) / 17))
    for (let y = 0; y <= search.height - height; y += stride)
      for (let x = 0; x <= search.width - width; x += stride) {
        let sy = 0,
          yy = 0,
          xy = 0,
          wrong = 0
        for (let j = 0, k = 0; j < grid; j++)
          for (let i = 0; i < grid; i++, k++) {
            const v = target(i, j, x, y)
            sy += v
            yy += v * v
            xy += v * ref[k]
            if (Math.abs(ref[k] - v) > 54) wrong++
          }
        const contrast = (yy - (sy * sy) / n) / n
        if (wrong > 10 || contrast < variance * 0.2 || contrast > variance * 4 || Math.abs(sx - sy) > n * 30)
          continue
        const score = (xy - (sx * sy) / n) / n / Math.sqrt(variance * contrast)
        if (score >= Math.max(0.52, best - 0.13)) {
          best = Math.max(score, best)
          hits.push({ x, y, width, height, score })
        }
      }
  }
  const top = hits.sort((a, b) => b.score - a.score)[0]
  if (!top || top.score < 0.68) return
  const center = (r: Rect) => [r.x + r.width / 2, r.y + r.height / 2]
  const [x, y] = center(top)
  const ambiguous = hits.some((r) => {
    const [u, v] = center(r)
    return r.score > top.score - 0.075 && Math.hypot((u - x) / w, (v - y) / h) > 0.38
  })
  if (!ambiguous) return top
}

function crop(canvas: HTMLCanvasElement, r: Rect, width: number, height: number) {
  const ctx = surface(width, height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(
    canvas,
    r.x * canvas.width,
    r.y * canvas.height,
    r.width * canvas.width,
    r.height * canvas.height,
    0,
    0,
    width,
    height,
  )
  const data = ctx.getImageData(0, 0, width, height)
  ctx.canvas.width = 0
  return data
}

// A model may preserve the underlying clothing and substitute nonsense text.
// Transfer original pixels only when the printed region itself can be registered.
// Large global camera motion is permissible, large local deformation is not.
export function restorePrint(
  source: HTMLCanvasElement,
  output: HTMLCanvasElement,
  label: Rect,
  expected: Rect,
  owner: (x: number, y: number, target: boolean) => boolean,
) {
  const rect = {
    x: label.x - 0.25 * label.width,
    y: label.y - 0.25 * label.height,
    width: 1.5 * label.width,
    height: 1.5 * label.height,
  }
  if (rect.x < 0 || rect.y < 0 || rect.x + rect.width > 1 || rect.y + rect.height > 1) return
  const w = 1.5 * expected.width * output.width,
    h = 1.5 * expected.height * output.height
  const factor = Math.min(1, 56 / Math.max(w, h))
  if (Math.min(w, h) * factor < 14 || Math.max(w, h) > 600) return
  const sx = expected.x * output.width + w / 3,
    sy = expected.y * output.height + h / 3
  const dx = Math.min(154 / factor, 2.4 * w),
    dy = Math.min(154 / factor, 2.4 * h)
  const x = Math.max(0, Math.floor(sx - dx)),
    y = Math.max(0, Math.floor(sy - dy))
  const width = Math.min(output.width - x, Math.ceil(sx + dx) - x),
    height = Math.min(output.height - y, Math.ceil(sy + dy) - y)
  if (width < w * 0.8 || height < h * 0.8) return
  const search = {
    x: x / output.width,
    y: y / output.height,
    width: width / output.width,
    height: height / output.height,
  }
  const a = crop(source, rect, Math.round(w * factor), Math.round(h * factor))
  const b = crop(output, search, Math.round(width * factor), Math.round(height * factor))
  const m = locatePrint(a, b)
  if (!m) return
  const left = x + Math.round((m.x * width) / b.width),
    top = y + Math.round((m.y * height) / b.height)
  const rw = Math.min(output.width - left, Math.round((m.width * width) / b.width))
  const rh = Math.min(output.height - top, Math.round((m.height * height) / b.height))
  const ctx = output.getContext('2d')!
  const from = crop(source, rect, rw, rh),
    to = ctx.getImageData(left, top, rw, rh)
  const rgb = [0, 0, 0],
    other = [0, 0, 0]
  let n = 0,
    conflict = 0
  for (let j = 0, k = 0; j < rh; j++)
    for (let i = 0; i < rw; i++, k += 4) {
      const u = (i + 0.5) / rw,
        v = (j + 0.5) / rh
      if (from.data[k + 3] !== 255 || to.data[k + 3] !== 255) return
      if (
        !owner(rect.x + u * rect.width, rect.y + v * rect.height, false) ||
        !owner((left + i + 0.5) / output.width, (top + j + 0.5) / output.height, true)
      ) {
        // Occlusion in the print itself invalidates the match. Clip margins
        // individually so blending never covers an unrelated foreground.
        if (Math.min(u, 1 - u, v, 1 - v) > 0.16) return
        from.data[k + 3] = 0
        continue
      }
      if (Math.min(u, 1 - u, v, 1 - v) > 0.16) continue
      let d = 0
      for (let c = 0; c < 3; c++) {
        rgb[c] += from.data[k + c]
        other[c] += to.data[k + c]
        d += Math.abs(from.data[k + c] - to.data[k + c])
      }
      if (d > 165) conflict++
      n++
    }
  if (n < rw * rh * 0.2 || conflict > 0.18 * n) return
  const gain = rgb.map((v, i) => (other[i] + 9 * n) / (v + 9 * n))
  if (gain.some((v) => v < 0.6 || v > 1.55)) return
  for (let j = 0, k = 0; j < rh; j++)
    for (let i = 0; i < rw; i++, k += 4) {
      if (!from.data[k + 3]) continue
      const u = (i + 0.5) / rw,
        v = (j + 0.5) / rh
      const weight = clamp(7 * Math.min(u, 1 - u, v, 1 - v))
      for (let c = 0; c < 3; c++)
        to.data[k + c] += weight * ((from.data[k + c] + 9) * gain[c] - 9 - to.data[k + c])
    }
  ctx.putImageData(to, left, top)
  return {
    x: (left + rw / 6) / output.width,
    y: (top + rh / 6) / output.height,
    width: (rw * 2) / 3 / output.width,
    height: (rh * 2) / 3 / output.height,
  }
}
