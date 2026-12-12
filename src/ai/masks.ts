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
