import { layerMask, surface } from '../document/composite.ts'
import { fieldSides } from '../document/lighting.ts'
import { paintable, type ImageDocument, type Layer, type Size } from '../document/model.ts'
import { bytes, decode } from '../document/raster.ts'
import { paint } from '../document/shadow.ts'
import { generate, photo } from './client.ts'
import { transferDetail } from './fidelity.ts'
import { binary } from './masks.ts'
import { ratios } from './protocol.ts'

// Image edits use a supported aspect ratio. Fit both references to the same
// frame and crop off the padding on return, even for an arbitrary panorama.
function lightingFrame(doc: Size) {
  const aspect = doc.width / doc.height
  const frames = ratios.map((ratio) => {
    const [w, h] = ratio.split(':').map(Number)
    return { ratio, aspect: w / h, padding: Math.abs(Math.log((aspect * h) / w)) }
  })
  const frame = frames.reduce((a, b) => (a.padding < b.padding ? a : b))
  const edge = Math.min(1024, Math.max(512, doc.width, doc.height))
  const width = Math.round(edge * Math.min(1, frame.aspect))
  const height = Math.round(edge * Math.min(1, 1 / frame.aspect))
  const scale = Math.min(width / doc.width, height / doc.height)
  const size = {
    width: Math.max(1, Math.round(doc.width * scale)),
    height: Math.max(1, Math.round(doc.height * scale)),
  }
  const x = Math.floor((width - size.width) / 2),
    y = Math.floor((height - size.height) / 2)
  return { width, height, size, x, y, ratio: frame.ratio }
}

function instructions(
  doc: ImageDocument,
  targets: Layer[],
  placements: ReadonlyMap<string, ImageDocument>,
  frame: ReturnType<typeof lightingFrame>,
) {
  const { x, y, size, width, height } = frame
  function box(layer: Layer, scene: ImageDocument) {
    return (
      [
        (x + (layer.x * size.width) / doc.width) / width,
        (y + (layer.y * size.height) / doc.height) / height,
        (layer.width * size.width) / doc.width / width,
        (layer.height * size.height) / doc.height / height,
      ]
        .map((n) => Math.round(n * 1000))
        .join(',') +
      ' depth ' +
      scene.layers.indexOf(layer)
    )
  }
  const edits = targets.map((layer) => {
    const previous = placements.get(layer.id)!
    const earlier = previous.layers.find((l) => l.id === layer.id)
    return (earlier ? box(earlier, previous) + ' to ' : '') + box(layer, doc)
  })
  return [
    'Relight the entire scene in image 1. This is the final composition. Keep its exact camera, framing, silhouettes, positions, sizes and occlusion order.',
    'Image 2 identifies the repositioned subjects in white. It is a location guide only. Update lighting on BOTH the subjects and all affected surfaces, including foreground objects and the background outside the white areas.',
    'Make this look like a single coherent picture. Recompute contact and cast shadows, reflections, bounce light, shading, highlights and atmospheric depth for the new layout. Remove obsolete effects at the previous locations.',
    'Keep identity, textures, text, style and unrelated areas unchanged. Do not shift, redraw, add or delete objects. Preserve any gray padding. Return only the finished picture.',
    'Placements already applied, before to after (left,top,width,height on a 0–1000 frame, depth 0 is furthest back):',
    ...edits,
  ].join('\n')
}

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

// Give large receiving surfaces finer shadow detail. Reserve a small field for
// every raster layer and keep the total below 1.4 MiB of base64 in the ZIP.
function fieldSizes(doc: ImageDocument, size: Size) {
  const layers = doc.layers.filter((l) => paintable(l) && !l.svg)
  const minimum = fieldSides[0] ** 2
  let spare = 256 ** 2 * 4 - layers.length * minimum
  const sides = new Map<string, number>()
  layers.sort((a, b) => b.width * b.height - a.width * a.height)
  for (const layer of layers) {
    const edge = Math.max((layer.width * size.width) / doc.width, (layer.height * size.height) / doc.height)
    let side: number = fieldSides[0]
    for (const n of fieldSides) if (n ** 2 - minimum <= spare && n <= edge / 2) side = n
    spare -= side ** 2 - minimum
    sides.set(layer.id, side)
  }
  return sides
}

// Walk front to back once. Each surface receives only the lighting still
// visible through the layers above it. SVG artwork occludes but stays vector.
function distribute(doc: ImageDocument, remaining: CanvasRenderingContext2D): ImageDocument {
  const { width, height } = remaining.canvas
  const sx = width / doc.width,
    sy = height / doc.height
  const sides = fieldSizes(doc, remaining.canvas)
  const coverage = surface(width, height)
  const layers = [...doc.layers]
  remaining.globalCompositeOperation = 'destination-out'
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i]
    if (!paintable(layer)) continue
    const x = layer.x * sx,
      y = layer.y * sy,
      w = layer.width * sx,
      h = layer.height * sy
    const side = sides.get(layer.id)
    if (side) {
      coverage.globalCompositeOperation = 'copy'
      coverage.drawImage(layer.image, x, y, w, h)
      coverage.globalCompositeOperation = 'source-in'
      coverage.drawImage(remaining.canvas, 0, 0)
      const field = surface(side, side)
      field.imageSmoothingQuality = 'high'
      field.drawImage(coverage.canvas, x, y, w, h, 0, 0, side, side)
      const pixels = field.getImageData(0, 0, side, side).data
      field.canvas.width = 0
      if (pixels.some((v, j) => j % 4 === 3 && v > 0)) {
        let data = ''
        for (let j = 0; j < pixels.length; j += 16384) data += String.fromCharCode(...pixels.subarray(j, j + 16384))
        layers[i] = { ...layer, light: { ...layer.light, field: btoa(data) } }
      }
    }
    remaining.globalAlpha = layer.opacity
    remaining.drawImage(layer.image, x, y, w, h)
  }
  coverage.canvas.width = 0
  return { ...doc, layers }
}

// A guide can be empty after reordering behind an opaque layer. Check it
// before asking for a key or quoting a render. No artwork changes here.
export function prepareRelight(doc: ImageDocument, placements: ReadonlyMap<string, ImageDocument>) {
  const targets = doc.layers.filter(l => placements.has(l.id) && paintable(l))
  if (!targets.length || !doc.layers.some(l => paintable(l) && !l.svg)) return

  const frame = lightingFrame(doc)
  const { width, height, size, x, y } = frame
  const guide = surface(width, height)
  const visible = layerMask(
    doc,
    targets.map((l) => l.id),
    size,
  )
  guide.drawImage(visible, x, y)
  visible.width = 0
  const marks = guide.getImageData(0, 0, width, height)
  if (!marks.data.some((v, i) => i % 4 === 3 && v > 0)) return
  binary(marks.data)
  guide.putImageData(marks, 0, 0)

  return (signal: AbortSignal) => renderRelight(doc, frame, guide.canvas, instructions(doc, targets, placements, frame), signal)
}

export async function relight(doc: ImageDocument, placements: ReadonlyMap<string, ImageDocument>, signal: AbortSignal) {
  signal.throwIfAborted()
  const render = prepareRelight(doc, placements)
  return render ? render(signal) : doc
}

async function renderRelight(
  doc: ImageDocument, frame: ReturnType<typeof lightingFrame>, guide: HTMLCanvasElement,
  prompt: string, signal: AbortSignal,
): Promise<ImageDocument> {
  signal.throwIfAborted()
  const { width, height, size, x, y, ratio } = frame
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
  // Ordinary image references, never a strict edit mask. The progress
  // highlight can stay on the subjects while the render reaches the scene.
  // Keep the 1K reference lossless so input compression cannot become a
  // lighting change on otherwise untouched surfaces.
  const images = await Promise.all([photo(base.canvas), photo(guide)])
  const {
    assets: [asset],
  } = await generate(
    { task: 'image', size: '1K', ratio, prompt, images },
    signal,
  )
  signal.throwIfAborted()
  const result = await decode(
    asset instanceof Blob ? asset : new Blob([bytes(asset.data)], { type: asset.mimeType }),
  )
  try {
    signal.throwIfAborted()
    if (Math.abs((result.width * height) / (result.height * width) - 1) > 0.035)
      throw new Error('Lighting returned a different frame.')
    const output = surface(size.width, size.height)
    output.drawImage(result, -x, -y, width, height)
    const source = base.getImageData(x, y, size.width, size.height)
    const rendered = output.getImageData(0, 0, size.width, size.height)
    // Keep fine text and texture out of the color correction field. This
    // preserves detail on the native bitmap even after repeated placements.
    transferDetail(source, rendered, 'lighting')
    const changes = correction(source, rendered)
    output.putImageData(changes, 0, 0)
    return distribute(doc, output)
  } finally {
    result.close()
  }
}
