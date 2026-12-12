import { surface } from '../document/composite.ts'
import { draw } from '../document/raster.ts'
import type { Size } from '../document/model.ts'

export function maskSize({ width, height }: Size) {
  const ratio = Math.max(width / height, height / width)
  if (ratio > 8) throw new Error('Masks need an aspect ratio between 1:8 and 8:1.')
  const side = Math.sqrt(width * height)
  if (side >= 512 && side <= 2048) return { width, height }
  // Round the short dimension inward so extreme ratios never exceed 8:1.
  const scale = (side < 512 ? 512 : 2048) / side
  const round = side < 512 ? Math.ceil : Math.floor
  const short = round(Math.min(width, height) * scale)
  const long = Math.min(round(Math.max(width, height) * scale), short * 8)
  return width >= height ? { width: long, height: short } : { width: short, height: long }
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
        throw new Error('Strict regions need an opaque scene. Use a scene guide or edit an individual layer.')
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
export function clip(image: ImageBitmap, mask: HTMLCanvasElement) {
  const ctx = draw(image, mask)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(mask, 0, 0)
  return ctx.canvas
}
