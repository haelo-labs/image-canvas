import { layerMask, surface } from '../document/composite.ts'
import { lightSide } from '../document/lighting.ts'
import { paintable, type ImageDocument, type Layer } from '../document/model.ts'
import { bytes, decode } from '../document/raster.ts'
import { paint } from '../document/shadow.ts'
import { generate, photo } from './client.ts'
import { binary, maskFrame } from './masks.ts'

const prompt =
  'Relight only the subjects in the white mask. Image 1 shows the complete final composition.' +
  ' Their new positions, sizes, silhouettes and depth order are final. Match the surrounding light direction,' +
  ' shadows on the subjects, reflected color, highlights and material response to the entire scene.' +
  ' Keep the exact camera, identity, pose, details and edges. Do not move, redraw, add or remove objects.'

// Convert the model's RGB change to an overlay, choosing the least opacity
// that can reproduce it. Cap large changes so a redrawn face or shifted
// outline cannot replace the original. Identical pixels stay transparent.
function correction(base: ImageData, result: ImageData) {
  const a = base.data,
    b = result.data
  for (let i = 0; i < a.length; i += 4) {
    let opacity = 0
    for (let c = i; c < i + 3; c++) {
      const delta = b[c] - a[c]
      if (Math.abs(delta) > 3) opacity = Math.max(opacity, delta / (delta > 0 ? 255 - a[c] : -a[c]))
    }
    if (opacity) {
      for (let c = i; c < i + 3; c++) b[c] = a[c] + (b[c] - a[c]) / opacity
    }
    b[i + 3] = 255 * Math.min(opacity, 0.45) * (b[i + 3] / 255)
  }
  return result
}

// Project only the visible lighting difference back into each source's
// coordinates. Downsampling removes texture, leaving the original detail,
// alpha, dimensions and hidden pixels under the control of the layer.
function project(doc: ImageDocument, layer: Layer, changes: HTMLCanvasElement) {
  const coverage = layerMask(doc, [layer.id], changes)
  const ctx = coverage.getContext('2d')!
  ctx.resetTransform()
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-in'
  ctx.drawImage(changes, 0, 0)
  const field = surface(lightSide, lightSide)
  const sx = changes.width / doc.width,
    sy = changes.height / doc.height
  field.imageSmoothingQuality = 'high'
  field.drawImage(
    coverage,
    layer.x * sx,
    layer.y * sy,
    layer.width * sx,
    layer.height * sy,
    0,
    0,
    lightSide,
    lightSide,
  )
  coverage.width = 0
  const pixels = field.getImageData(0, 0, lightSide, lightSide).data
  if (!pixels.some((v, i) => i % 4 === 3 && v > 0)) return layer
  return { ...layer, light: { ...layer.light, field: btoa(String.fromCharCode(...pixels)) } }
}

export async function relight(doc: ImageDocument, ids: string[], signal: AbortSignal): Promise<ImageDocument> {
  signal.throwIfAborted()
  const targets = doc.layers.filter((l) => ids.includes(l.id) && paintable(l) && !l.svg)
  if (!targets.length || doc.layers.length < 2) return doc

  // One bounded, aligned frame for every placement in the batch, including
  // panoramas and 24 MP originals. Transparent gutters get a neutral matte.
  const scale = Math.min(1, 1024 / Math.max(doc.width, doc.height))
  const { width, height, size, x, y } = maskFrame({
    width: Math.max(1, Math.round(doc.width * scale)),
    height: Math.max(1, Math.round(doc.height * scale)),
  })
  const mask = surface(width, height)
  const visible = layerMask(
    doc,
    targets.map((l) => l.id),
    size,
  )
  mask.drawImage(visible, x, y)
  visible.width = 0
  const marks = mask.getImageData(0, 0, width, height)
  if (!marks.data.some((v, i) => i % 4 === 3 && v > 0)) return doc
  binary(marks.data)
  mask.putImageData(marks, 0, 0)

  const base = surface(width, height)
  base.save()
  base.translate(x, y)
  base.scale(size.width / doc.width, size.height / doc.height)
  base.beginPath()
  base.rect(0, 0, doc.width, doc.height)
  base.clip()
  for (const layer of doc.layers) if (paintable(layer)) paint(base, layer, doc)
  base.restore()
  base.globalCompositeOperation = 'destination-over'
  base.fillStyle = '#808080'
  base.fillRect(0, 0, width, height)
  const images = await Promise.all([photo(base.canvas, 1024, true), photo(mask.canvas)])
  const {
    assets: [asset],
  } = await generate({ task: 'mask', prompt, images }, signal)
  signal.throwIfAborted()
  const result = await decode(
    asset instanceof Blob ? asset : new Blob([bytes(asset.data)], { type: asset.mimeType }),
  )
  try {
    signal.throwIfAborted()
    if (Math.abs((result.width * height) / (result.height * width) - 1) > 0.01)
      throw new Error('Lighting returned a different frame.')
    const output = surface(size.width, size.height)
    output.drawImage(result, -x, -y, width, height)
    const changes = correction(
      base.getImageData(x, y, size.width, size.height),
      output.getImageData(0, 0, size.width, size.height),
    )
    output.putImageData(changes, 0, 0)
    return { ...doc, layers: doc.layers.map((l) => (targets.includes(l) ? project(doc, l, output.canvas) : l)) }
  } finally {
    result.close()
  }
}
