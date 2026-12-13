import { surface } from '../document/composite.ts'
import { draw } from '../document/raster.ts'
import type { Rect, Size } from '../document/model.ts'

export function maskSize({ width, height }: Size) {
  const ratio = Math.max(width / height, height / width)
  if (ratio > 8) throw new Error('Masks need an aspect ratio between 1:8 and 8:1.')
  // An area-only cap can still exceed the 2K budget after partial tiles are
  // counted. Bound the long edge and leave the document itself untouched.
  const long = Math.min(2048, Math.max(width, height, Math.ceil(512 * Math.sqrt(ratio))))
  const short = Math.ceil(long * Math.min(width, height) / Math.max(width, height))
  return width >= height ? { width: long, height: short } : { width: short, height: long }
}

// Align the request to model tiles and protect any padding in the mask.
export function maskFrame(size: Size) {
  const align = (n: number) => Math.max(512, Math.ceil(n / 32) * 32)
  const width = align(size.width), height = align(size.height)
  const x = Math.floor((width - size.width) / 2), y = Math.floor((height - size.height) / 2)
  return { width, height, size, x, y }
}

export function binary(data: Uint8ClampedArray) {
  let any = false
  for (let i = 0; i < data.length; i += 4) {
    const value = data[i + 3] ? 255 : 0
    if (value) any = true
    data[i] = data[i + 1] = data[i + 2] = value
    data[i + 3] = 255
  }
  if (!any) throw new Error('Mark the area to edit first.')
}

export function maskPair(base: HTMLCanvasElement, marks: HTMLCanvasElement, isolate = false) {
  const size = maskSize(base)
  const { width, height } = size
  const scene = surface(width, height)
  if (isolate) {
    scene.fillStyle = '#808080'
    scene.fillRect(0, 0, width, height)
  }
  scene.drawImage(base, 0, 0, width, height)
  if (!isolate) {
    const data = scene.getImageData(0, 0, width, height).data
    for (let i = 3; i < data.length; i += 4)
      if (data[i] !== 255)
        throw new Error('Painting needs an opaque image. Add a background or edit an individual layer.')
  }
  const mask = draw(marks, size)
  const pixels = mask.getImageData(0, 0, width, height)
  binary(pixels.data)
  mask.putImageData(pixels, 0, 0)
  return [scene.canvas, mask.canvas]
}

export function guide(base: HTMLCanvasElement, marks: HTMLCanvasElement) {
  const ctx = draw(base, base)
  ctx.globalAlpha = 0.68
  ctx.drawImage(marks, 0, 0)
  return ctx.canvas
}

// Reapply the original full-resolution coverage, including fractional edge
// pixels. Nothing generated outside these marks can affect the composition.
export function clip(image: ImageBitmap, mask: HTMLCanvasElement, frame?: Rect) {
  const ctx = frame ? surface(mask.width, mask.height) : draw(image, mask)
  // Register at request scale and crop away any protected padding in one pass.
  if (frame) ctx.drawImage(image, -frame.x, -frame.y, frame.width, frame.height)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(mask, 0, 0)
  return ctx.canvas
}

// The planner sees the composite. Convert its normalized box through the
// layer's placement to native pixels before choosing the model's crop.
export function retouchRegion(box: readonly number[], doc: Size, plate: Rect, size: Size) {
  const [t, l, b, r] = box
  if (box.length !== 4 || !box.every(v => Number.isInteger(v) && v >= 0 && v <= 1000) || t >= b || l >= r)
    return
  const x = Math.max(0, Math.floor((l * doc.width / 1000 - plate.x) * size.width / plate.width))
  const y = Math.max(0, Math.floor((t * doc.height / 1000 - plate.y) * size.height / plate.height))
  const right = Math.min(size.width, Math.ceil((r * doc.width / 1000 - plate.x) * size.width / plate.width))
  const bottom = Math.min(size.height, Math.ceil((b * doc.height / 1000 - plate.y) * size.height / plate.height))
  const width = right - x, height = bottom - y
  if (width <= 0 || height <= 0) return
  const focus = { x, y, width, height }
  function expand(margin: number) {
    const left = Math.max(0, x - margin), top = Math.max(0, y - margin)
    return { x: left, y: top, width: Math.min(size.width, right + margin) - left,
      height: Math.min(size.height, bottom + margin) - top }
  }
  const feather = Math.max(2, Math.ceil(Math.min(width, height) * 0.08))
  const patch = expand(feather)
  const crop = expand(Math.max(128, Math.ceil(Math.max(width, height) * 0.65)))
  return { focus, patch, crop, feather }
}
type Region = NonNullable<ReturnType<typeof retouchRegion>>

// On an isolated subject the requested shape can change freely inside the
// patch. Reject a shifted or reposed silhouette where it would join the old
// one. Compare alpha at a bounded scale with all edited pixels excluded.
export function sameOutside(source: HTMLCanvasElement | ImageBitmap, rendered: ImageBitmap, patch: Rect) {
  const scale = Math.min(1, 512 / Math.max(source.width, source.height))
  const width = Math.max(1, Math.round(source.width * scale))
  const height = Math.max(1, Math.round(source.height * scale))
  function alpha(image: HTMLCanvasElement | ImageBitmap) {
    const ctx = draw(image, { width, height })
    ctx.clearRect(patch.x * width / source.width, patch.y * height / source.height,
      patch.width * width / source.width, patch.height * height / source.height)
    const pixels = ctx.getImageData(0, 0, width, height).data
    ctx.canvas.width = 0
    return pixels
  }
  const a = alpha(source), b = alpha(rendered)
  let overlap = 0, total = 0
  for (let i = 3; i < a.length; i += 4) {
    overlap += Math.min(a[i], b[i])
    total += Math.max(a[i], b[i])
  }
  return overlap >= 0.87 * total
}

// Sample the subimage directly. Grey padding is protected in the binary mask
// and stripped when mapping the response back into native plate coordinates.
export function retouchInputs(source: HTMLCanvasElement | ImageBitmap, region: Region, isolated: boolean) {
  const { crop, patch } = region
  const edge = Math.max(crop.width, crop.height)
  const scale = Math.min(2048, Math.max(512, edge)) / edge
  const size = { width: Math.max(1, Math.round(crop.width * scale)), height: Math.max(1, Math.round(crop.height * scale)) }
  const frame = maskFrame(size)
  const scene = surface(frame.width, frame.height), mask = surface(frame.width, frame.height)
  const drawCrop = (ctx: CanvasRenderingContext2D) => ctx.drawImage(source, crop.x, crop.y, crop.width, crop.height,
    frame.x, frame.y, size.width, size.height)
  drawCrop(scene)
  const sx = size.width / crop.width, sy = size.height / crop.height
  mask.fillRect(frame.x + (patch.x - crop.x) * sx, frame.y + (patch.y - crop.y) * sy,
    patch.width * sx, patch.height * sy)
  if (isolated) {
    mask.globalCompositeOperation = 'destination-in'
    drawCrop(mask)
  }
  const pixels = mask.getImageData(0, 0, frame.width, frame.height)
  binary(pixels.data)
  if (!isolated) {
    const data = scene.getImageData(0, 0, frame.width, frame.height).data
    for (let i = 3; i < data.length; i += 4)
      if (pixels.data[i - 1] && data[i] !== 255)
        throw new Error('This area includes transparency. Select the subject or add a background first.')
  }
  scene.globalCompositeOperation = 'destination-over'
  scene.fillStyle = '#808080'
  scene.fillRect(0, 0, frame.width, frame.height)
  mask.putImageData(pixels, 0, 0)
  return { frame, pair: [scene.canvas, mask.canvas] }
}

// A fixed outline uses source-atop. For garment removal on an isolated plate,
// interpolate premultiplied RGBA so erasing part of its silhouette is possible.
export function retouch(
  source: HTMLCanvasElement | ImageBitmap, rendered: ImageBitmap, region: Region,
  frame?: ReturnType<typeof maskFrame>, overlay = false,
) {
  const { patch, crop, focus, feather } = region
  const { x, y, width, height } = patch
  const mask = surface(width, height), replacement = surface(width, height)
  for (const horizontal of [true, false]) {
    const length = horizontal ? width : height
    const start = horizontal ? focus.x - x : focus.y - y
    const end = start + (horizontal ? focus.width : focus.height)
    const gradient = mask.createLinearGradient(0, 0, horizontal ? width : 0, horizontal ? 0 : height)
    gradient.addColorStop(0, 'rgba(0,0,0,' + (1 - start / feather) + ')')
    gradient.addColorStop(start / length, 'black')
    gradient.addColorStop(end / length, 'black')
    gradient.addColorStop(1, 'rgba(0,0,0,' + (1 - (length - end) / feather) + ')')
    mask.fillStyle = gradient
    mask.fillRect(0, 0, width, height)
    mask.globalCompositeOperation = 'destination-in'
  }
  if (frame) replacement.drawImage(rendered, frame.x, frame.y, frame.size.width, frame.size.height,
    crop.x - x, crop.y - y, crop.width, crop.height)
  else replacement.drawImage(rendered, -x, -y, source.width, source.height)
  replacement.globalCompositeOperation = 'destination-in'
  replacement.drawImage(mask.canvas, 0, 0)
  if (overlay) {
    mask.canvas.width = 0
    return replacement.canvas
  }
  const result = draw(source, source)
  if (frame) result.globalCompositeOperation = 'source-atop'
  else {
    result.globalCompositeOperation = 'destination-out'
    result.drawImage(mask.canvas, x, y)
    result.globalCompositeOperation = 'lighter'
  }
  result.drawImage(replacement.canvas, x, y)
  replacement.canvas.width = mask.canvas.width = 0
  return result.canvas
}
