import { artwork } from './lighting.ts'
import type { ImageDocument, Layer } from './model.ts'

// A document-space point light chosen by the user. This is a graphic effect,
// independent of the model's estimates of the photographed environment.
export type Shadow = { lightX: number; lightY: number; strength: number }

export function projection(layer: Layer, doc: ImageDocument) {
  if (!layer.shadow) return
  const { lightX, lightY, strength } = layer.shadow
  const x = (layer.x + layer.width / 2) / doc.width - lightX
  const y = (layer.y + layer.height / 2) / doc.height - lightY
  const reach = Math.min(layer.width, layer.height, doc.width / 2, doc.height / 2) * 0.12
  const distance = Math.max(0.5, Math.hypot(x, y))
  return { x: (x * reach) / distance, y: (y * reach) / distance, blur: Math.max(1, reach * 0.45), strength }
}

export function paint(ctx: CanvasRenderingContext2D, layer: Layer, doc: ImageDocument, shadowOnly = false) {
  const offset = projection(layer, doc)
  ctx.save()
  ctx.globalAlpha = layer.opacity
  // For an SVG export, render the shadow separately from the editable artwork.
  const shift = shadowOnly ? doc.width + Math.abs(layer.x) + layer.width : 0
  if (offset) {
    ctx.shadowColor = 'rgba(0,0,0,' + offset.strength + ')'
    ctx.shadowBlur = offset.blur
    ctx.shadowOffsetX = offset.x + shift
    ctx.shadowOffsetY = offset.y
  }
  ctx.drawImage(artwork(layer), layer.x - shift, layer.y, layer.width, layer.height)
  ctx.restore()
}
