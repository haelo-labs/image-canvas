import { artwork } from './lighting.ts'
import type { ImageDocument, Layer } from './model.ts'

// Manual and locally estimated lights share the same document coordinates.
export type Shadow = { lightX: number; lightY: number; strength: number; automatic?: boolean }

export function projection(layer: Layer, doc: ImageDocument) {
  if (!layer.shadow) return
  const { lightX, lightY, strength } = layer.shadow
  const x = (layer.x + layer.width / 2) / doc.width - lightX
  const y = (layer.y + layer.height / 2) / doc.height - lightY
  const reach = Math.min(layer.width, layer.height, doc.width / 2, doc.height / 2) * 0.12
  if (layer.shadow.automatic)
    return { x: x * reach, y: reach * (0.18 + 0.6 * y), blur: Math.max(1, reach * 0.32), strength }
  const distance = Math.max(0.5, Math.hypot(x, y))
  return { x: (x * reach) / distance, y: (y * reach) / distance, blur: Math.max(1, reach * 0.45), strength }
}

export function paint(ctx: CanvasRenderingContext2D, layer: Layer, doc: ImageDocument, shadowOnly = false) {
  const offset = projection(layer, doc)
  ctx.save()
  ctx.globalAlpha = layer.opacity
  // For an SVG export, render the shadow separately from the editable artwork.
  const onSurface = offset && layer.shadow?.automatic && !shadowOnly
  const shift = shadowOnly || onSurface ? doc.width + Math.abs(layer.x) + layer.width : 0
  if (offset) {
    // Let automatic shadows darken the underlying artwork without filling
    // transparent areas or painting over objects higher in the stack.
    if (onSurface) ctx.globalCompositeOperation = 'source-atop'
    // Canvas shadow parameters are in device pixels, even in a scaled preview.
    const { a, d } = ctx.getTransform()
    ctx.shadowColor = 'rgba(0,0,0,' + offset.strength + ')'
    ctx.shadowBlur = offset.blur * a
    ctx.shadowOffsetX = (offset.x + shift) * a
    ctx.shadowOffsetY = offset.y * d
  }
  ctx.drawImage(artwork(layer), layer.x - shift, layer.y, layer.width, layer.height)
  ctx.restore()
  if (onSurface) {
    ctx.save()
    ctx.globalAlpha = layer.opacity
    ctx.drawImage(artwork(layer), layer.x, layer.y, layer.width, layer.height)
    ctx.restore()
  }
}
