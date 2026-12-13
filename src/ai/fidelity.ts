import { surface } from '../document/composite.ts'
import { artwork } from '../document/lighting.ts'
import type { Layer, Rect, Size } from '../document/model.ts'
import { workingSize } from '../document/photo.ts'
import { matchLabel, plateLabels, rememberLabels, restoreLabel } from './labels.ts'

type Mode = 'separation' | 'lighting'
type Pixels = Pick<ImageData, 'data' | 'width' | 'height'>
const clamp = (x: number) => Math.min(1, Math.max(0, x))

// Accumulate both native and low-frequency luminance statistics. Fine strokes
// may be absent from a preview while their surroundings still register well.
function samples(a: Pixels, b: Pixels, step: number) {
  const { width, height } = a
  const cells = []
  for (let y = 0; y < height; y += step)
    for (let x = 0; x < width; x += step) {
      const right = Math.min(width, x + step),
        bottom = Math.min(height, y + step)
      const rgb = [0, 0, 0, 0, 0, 0]
      let xx = 0,
        xy = 0,
        yy = 0,
        n = 0
      for (let j = y; j < bottom; j++)
        for (let i = (j * width + x) * 4; i < (j * width + right) * 4; i += 4) {
          if (a.data[i + 3] !== 255 || b.data[i + 3] !== 255) continue
          const u = (a.data[i] + 2 * a.data[i + 1] + a.data[i + 2]) / 4
          const v = (b.data[i] + 2 * b.data[i + 1] + b.data[i + 2]) / 4
          xx += u * u
          xy += u * v
          yy += v * v
          for (let c = 0; c < 3; c++) {
            rgb[c] += a.data[i + c]
            rgb[c + 3] += b.data[i + c]
          }
          n++
        }
      for (let k = 0; k < 6; k++) rgb[k] /= n || 1
      const u = (rgb[0] + 2 * rgb[1] + rgb[2]) / 4
      const v = (rgb[3] + 2 * rgb[4] + rgb[5]) / 4
      cells.push({
        valid: n === (right - x) * (bottom - y),
        u,
        v,
        xx: xx / (n || 1),
        xy: xy / (n || 1),
        yy: yy / (n || 1),
        rgb,
        weight: 0,
        gain: [0, 0, 0],
      })
    }
  return cells
}

// A very small printed stroke can be absent altogether from a low-resolution
// render. In that case the stroke itself cannot match. Require strong
// registration on all sides and a consistent underlying color instead.
function missingDetail(
  cells: ReturnType<typeof samples>,
  x: number,
  y: number,
  w: number,
  h: number,
  mode: Mode,
) {
  if (x < 5 || y < 5 || x + 5 >= w || y + 5 >= h) return
  const outside = [0, 0, 0, 0, 0, 0],
    inside = [0, 0, 0, 0, 0, 0]
  let xx = 0,
    xy = 0,
    yy = 0,
    n = 0
  const sides = [0, 0, 0, 0]
  for (let dy = -5; dy <= 5; dy++)
    for (let dx = -5; dx <= 5; dx++) {
      const cell = cells[(y + dy) * w + x + dx]
      if (!cell.valid) return
      const distance = Math.max(Math.abs(dx), Math.abs(dy))
      if (distance <= 1) {
        for (let q = 0; q < 6; q++) inside[q] += cell.rgb[q] / 9
      }
      if (distance < 3) continue
      for (let q = 0; q < 6; q++) outside[q] += cell.rgb[q]
      xx += cell.u ** 2
      xy += cell.u * cell.v
      yy += cell.v ** 2
      n++
    }
  const sx = (outside[0] + 2 * outside[1] + outside[2]) / 4
  const sy = (outside[3] + 2 * outside[4] + outside[5]) / 4
  const variance = xx - (sx * sx) / n,
    rendered = yy - (sy * sy) / n
  if (variance < 100 * n || rendered < 36 * n || xy - (sx * sy) / n < 0.9 * Math.sqrt(variance * rendered))
    return
  const cell = cells[y * w + x]
  for (let q = 0; q < 3; q++) {
    const from = outside[q] / n,
      to = outside[q + 3] / n
    const gain = (to + 9) / (from + 9)
    if (gain < 0.3 || gain > 2.8 || (mode === 'separation' && Math.abs(from - to) > 15)) return
    if (Math.abs((inside[q] + 9) * gain - 9 - inside[q + 3]) > 36) return
  }
  // Require evidence on opposite sides, not just a single neighboring edge.
  for (let j = -5; j <= 5; j++) {
    const ring = [
      cells[(y - 5) * w + x + j],
      cells[(y + 5) * w + x + j],
      cells[(y + j) * w + x - 5],
      cells[(y + j) * w + x + 5],
    ]
    for (let q = 0; q < 4; q++) sides[q] += (ring[q].u - sx / n) * (ring[q].v - sy / n)
  }
  if (sides.some((covariance) => covariance < 11 * 36)) return
  for (let q = 0; q < 3; q++) cell.gain[q] = (outside[q + 3] + 9 * n) / (outside[q] + 9 * n)
  cell.weight = 0.92
}

function registration(a: Pixels, b: Pixels, step: number, mode: Mode) {
  const w = Math.ceil(a.width / step),
    h = Math.ceil(a.height / step)
  const cells = samples(a, b, step)
  for (let k = 0; k < cells.length; k++) {
    const center = cells[k]
    if (!center.valid) continue
    const x = k % w,
      y = Math.floor(k / w)
    const rgb = [0, 0, 0, 0, 0, 0]
    let n = 0,
      xx = 0,
      xy = 0,
      yy = 0,
      sx = 0,
      sy = 0,
      sxx = 0,
      sxy = 0,
      syy = 0
    let edge = false
    for (let j = Math.max(0, y - 2); j <= Math.min(y + 2, h - 1); j++)
      for (let i = Math.max(0, x - 2); i <= Math.min(x + 2, w - 1); i++) {
        const c = cells[j * w + i]
        if (!c.valid) {
          // Keep the generated edge and a one-cell safety band at all
          // cutouts and occlusions. Partly covered samples never vote.
          if (Math.abs(i - x) <= 1 && Math.abs(j - y) <= 1) edge = true
          continue
        }
        sx += c.u
        sy += c.v
        sxx += c.u * c.u
        sxy += c.u * c.v
        syy += c.v * c.v
        xx += c.xx
        xy += c.xy
        yy += c.yy
        for (let q = 0; q < 6; q++) rgb[q] += c.rgb[q]
        n++
      }
    if (edge || n < 6) continue
    const variance = Math.max(0, xx / n - (sx / n) ** 2)
    const rendered = Math.max(0, yy / n - (sy / n) ** 2)
    const native = (xy / n - (sx * sy) / n ** 2) / Math.max(1, Math.sqrt(variance * rendered))
    const smooth =
      (sxy - (sx * sy) / n) /
      Math.max(1, Math.sqrt(Math.max(0, sxx - (sx * sx) / n) * Math.max(0, syy - (sy * sy) / n)))
    // Strong negative fine-scale correlation indicates displaced edges, even
    // when the broader blocks agree. Never copy a doubly exposed outline.
    const texture = Math.max(
      clamp((native - 0.53) / 0.31),
      clamp((smooth - 0.78) / 0.17) * clamp((native - 0.1) / 0.38),
    )
    let error = 0,
      residual = 0
    for (let q = 0; q < 3; q++) {
      const from = rgb[q] / n,
        to = rgb[q + 3] / n
      const gain = Math.max(0.3, Math.min(2.8, (to + 9) / (from + 9)))
      center.gain[q] = gain
      error = Math.max(error, Math.abs(to - from))
      const expected = mode === 'lighting' ? (center.rgb[q] + 9) * gain - 9 : center.rgb[q]
      residual = Math.max(residual, Math.abs(expected - center.rgb[q + 3]))
    }
    if (mode === 'separation') {
      // Uniform paint is safe only when the generated color is already close.
      const uniform =
        clamp((10 - Math.max(Math.sqrt(variance), Math.sqrt(rendered))) / 6) * clamp((12 - error) / 7)
      center.weight = Math.max(texture, uniform) * clamp((31 - error) / 16) * clamp((46 - residual) / 22)
    } else {
      center.weight = texture * clamp((49 - residual) / 25) * clamp((Math.sqrt(variance) - 2) / 4)
    }
    if (center.weight < 0.92 && variance > 100 && rendered < 0.6 * variance)
      missingDetail(cells, x, y, w, h, mode)
  }
  return { w, h, cells }
}

// Both buffers refer to the same pixel grid. Modify RGB only, preserving the
// model's hidden fill and soft alpha. For light, apply the new local irradiance
// to the current source texture. Bilinear weights feather unreliable patches.
export function transferDetail(source: Pixels, generated: Pixels, mode: Mode, step = 4) {
  const { width, height, data } = generated
  if (width !== source.width || height !== source.height || !Number.isInteger(step) || step < 1)
    throw new Error('Detail transfer needs registered images.')
  const { cells, w, h } = registration(source, generated, step, mode)
  let changed = 0
  for (let y = 0; y < height; y++) {
    const v = Math.max(0, (y + 0.5) / step - 0.5)
    const top = Math.floor(v),
      bottom = Math.min(top + 1, h - 1),
      fy = v - top
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      if (data[i + 3] !== 255 || source.data[i + 3] !== 255) continue
      const u = Math.max(0, (x + 0.5) / step - 0.5)
      const left = Math.floor(u),
        right = Math.min(left + 1, w - 1),
        fx = u - left
      const a = cells[top * w + left],
        b = cells[top * w + right]
      const c = cells[bottom * w + left],
        d = cells[bottom * w + right]
      const wa = a.weight * (1 - fx) * (1 - fy),
        wb = b.weight * fx * (1 - fy)
      const wc = c.weight * (1 - fx) * fy,
        wd = d.weight * fx * fy
      const weight = wa + wb + wc + wd
      if (weight < 0.01) continue
      let differs = false
      for (let q = 0; q < 3; q++) {
        const old = data[i + q],
          original = source.data[i + q]
        const gain =
          mode === 'lighting'
            ? (wa * a.gain[q] + wb * b.gain[q] + wc * c.gain[q] + wd * d.gain[q]) / weight
            : 1
        data[i + q] = old + weight * ((original + 9) * gain - 9 - old)
        if (old !== data[i + q]) differs = true
      }
      if (differs) changed++
    }
  }
  return changed
}

function area(s: Size) {
  return s.width * s.height
}

// Use the accepted artwork, including all previous edits. Reading an earlier
// upload here could silently undo a retouch. Restrict temporary comparisons to
// overlapping tiles, including the halo needed by registration and blending.
export async function recoverArtwork(
  source: Layer,
  part: Layer,
  mode: Mode,
  signal: AbortSignal,
  extra = 0,
  above: Layer[] = [],
) {
  const size =
    mode === 'lighting'
      ? source.image
      : workingSize(
          {
            width: Math.max(1, Math.round((part.width * source.image.width) / source.width)),
            height: Math.max(1, Math.round((part.height * source.image.height) / source.height)),
          },
          undefined,
          area(part.image) + extra,
        )
  const target = mode === 'separation' && area(part.image) >= area(size) ? part.image : size
  const { width, height } = target
  const sx = width / part.width,
    sy = height / part.height
  const original = artwork(source)
  const step = Math.max(4, Math.min(12, Math.round(Math.max(width, height) / 440)))
  const tile = step * Math.floor(512 / step),
    pad = step * 6
  const a = surface(tile + pad * 2, tile + pad * 2)
  const b = surface(a.canvas.width, a.canvas.height)
  let out: CanvasRenderingContext2D | undefined
  function read(left: number, top: number, w: number, h: number) {
    a.globalCompositeOperation = 'copy'
    a.drawImage(
      original,
      (source.x - part.x) * sx - left,
      (source.y - part.y) * sy - top,
      source.width * sx,
      source.height * sy,
    )
    a.globalCompositeOperation = 'destination-out'
    for (const l of above)
      a.drawImage(l.image, (l.x - part.x) * sx - left, (l.y - part.y) * sy - top, l.width * sx, l.height * sy)
    b.globalCompositeOperation = 'copy'
    b.drawImage(part.image, -left, -top, width, height)
    return { src: a.getImageData(0, 0, w, h), dst: b.getImageData(0, 0, w, h) }
  }
  function output() {
    if (!out) {
      out = surface(width, height)
      out.drawImage(part.image, 0, 0, width, height)
    }
    return out
  }
  try {
    let count = 0,
      overlap = 0,
      union = 0
    for (let y = 0; y < height; y += tile)
      for (let x = 0; x < width; x += tile) {
        signal.throwIfAborted()
        const left = Math.max(0, x - pad),
          top = Math.max(0, y - pad)
        const w = Math.min(width, x + tile + pad) - left
        const h = Math.min(height, y + tile + pad) - top
        const { src, dst } = read(left, top, w, h)
        let changed = transferDetail(src, dst, mode, step)
        if (mode === 'lighting') {
          // Lighting alone cannot move a contour or fill a transparent hole.
          for (let i = 3; i < src.data.length; i += 4) {
            const from = src.data[i],
              to = dst.data[i]
            overlap += Math.min(from, to)
            union += Math.max(from, to)
            if (from === to) continue
            if (from > 0 && !to) {
              for (let q = i - 3; q < i; q++) dst.data[q] = src.data[q]
            }
            dst.data[i] = from
            changed++
          }
        }
        if (
          changed ||
          (mode === 'lighting' && (width !== part.image.width || height !== part.image.height))
        ) {
          output().putImageData(
            dst,
            left,
            top,
            x - left,
            y - top,
            Math.min(width - x, tile),
            Math.min(height - y, tile),
          )
        }
        if (++count % 8 === 0) await new Promise((resolve) => setTimeout(resolve, 0))
      }
    if (union && overlap < 0.88 * union)
      throw new Error('The lighting changed a subject outline. Try a smaller adjustment.')
    signal.throwIfAborted()
    const retained: Rect[] = []
    for (const label of plateLabels(source.image, source, part)) {
      const x = Math.floor(label.x * width),
        y = Math.floor(label.y * height)
      const right = Math.ceil((label.x + label.width) * width),
        bottom = Math.ceil((label.y + label.height) * height)
      const margin = Math.min(32, Math.max(12, Math.ceil(Math.max(right - x, bottom - y) / 2)))
      const left = Math.max(0, x - margin),
        top = Math.max(0, y - margin)
      const w = Math.min(width, right + margin) - left,
        h = Math.min(height, bottom + margin) - top
      if (w > a.canvas.width || h > a.canvas.height) continue
      const box = { x: x - left, y: y - top, width: right - x, height: bottom - y }
      const { src, dst } = read(left, top, w, h)
      const match = matchLabel(src, dst, box, mode)
      if (!match) continue
      const ctx = output()
      const result = ctx.getImageData(left, top, w, h)
      restoreLabel(src, result, box, match)
      ctx.putImageData(result, left, top)
      retained.push({ ...label, x: label.x + match.dx / width, y: label.y + match.dy / height })
    }
    if (!out) return
    const image = await createImageBitmap(out.canvas)
    rememberLabels(image, retained)
    return image
  } finally {
    a.canvas.width = b.canvas.width = 0
    if (out) out.canvas.width = 0
  }
}
