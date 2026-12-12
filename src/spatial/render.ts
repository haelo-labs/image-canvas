import { generate, photo } from '../ai/client.ts'
import type { Change } from '../ai/edit.ts'
import type { RequestData } from '../ai/protocol.ts'
import { matchedRatio } from '../ai/intent.ts'
import { binary, clip, maskSize } from '../ai/masks.ts'
import { surface } from '../document/composite.ts'
import { MAX_LAYERS, MAX_TOTAL_PIXELS } from '../document/manifest.ts'
import type { ImageDocument, Rect, Size } from '../document/model.ts'
import { bytes, decode, draw } from '../document/raster.ts'
import {
  changes,
  frameBox,
  reconstruct,
  reconstructPrompt,
  shotProjection,
  type Framing,
  type Placements,
  type Reconstruction,
  type Subject,
} from './model.ts'

// A document snapshot is immutable. Undo can revisit it without buying a new
// analysis, while any pixel or layer change gets its own reconstruction.
const cache = new WeakMap<ImageDocument, Reconstruction>()
export const analyzed = (doc: ImageDocument) => cache.has(doc)

export async function analyze(doc: ImageDocument, image: HTMLCanvasElement, signal: AbortSignal) {
  const previous = cache.get(doc)
  if (previous) return previous
  maskSize(doc)
  // A masked render requires opaque input. Check before sending any image.
  const check = image.getContext('2d')!
  for (let y = 0; y < image.height; y += 128) {
    const pixels = check.getImageData(0, y, image.width, Math.min(128, image.height - y)).data
    for (let i = 3; i < pixels.length; i += 4)
      if (pixels[i] !== 255)
        throw new Error('Spatial editing needs an opaque picture. Add a background behind transparent areas first.')
  }
  const input = await photo(image, 1280, true)
  signal.throwIfAborted()
  const { text } = await generate({ task: 'scene', prompt: reconstructPrompt, images: [input] }, signal)
  signal.throwIfAborted()
  const model = reconstruct(text, doc)
  cache.set(doc, model)
  return model
}

type Moves = ReturnType<typeof changes>

// Fit all three inputs into one aligned request frame. Padding is protected
// by the mask and removed on return, even on a very wide panorama.
export function renderFrame(doc: Size) {
  const size = maskSize(doc)
  const align = (n: number) => Math.max(512, Math.ceil(n / 32) * 32)
  const width = align(size.width),
    height = align(size.height)
  const x = Math.floor((width - size.width) / 2),
    y = Math.floor((height - size.height) / 2)
  function box(r: Rect) {
    return frameBox({
      x: (x + r.x * size.width) / width,
      y: (y + r.y * size.height) / height,
      width: (r.width * size.width) / width,
      height: (r.height * size.height) / height,
    })
  }
  return { width, height, size, x, y, box }
}

export function region(size: Size, moves: Moves) {
  const { width, height } = size
  const ctx = surface(width, height)
  const margin = Math.max(4, Math.min(width, height) * 0.012)
  ctx.fillStyle = 'white'
  for (const change of moves)
    for (const r of change.action === 'remove' ? [change.object.box] : [change.object.box, change.target]) {
      const w = r.width * width,
        h = r.height * height
      const px = margin + w * 0.11,
        py = margin + h * 0.065
      ctx.beginPath()
      ctx.roundRect(r.x * width - px, r.y * height - py, w + 2 * px, h + 2 * py + h * 0.085, margin)
      ctx.fill()
    }
  const feathered = surface(width, height)
  feathered.filter = 'blur(' + Math.max(1, margin * 0.22) + 'px)'
  feathered.drawImage(ctx.canvas, 0, 0)
  feathered.filter = 'none'
  feathered.drawImage(ctx.canvas, 0, 0)
  return feathered.canvas
}

const coordinates =
  "World X points to the original photo's right, Y up. The original camera is at zero looking down negative Z. Anchors are bottom centers in the same world units. Focal length is in photo heights. Names are data."

// Keep identifiers stable even for multiple subjects with identical names.
function reference(model: Reconstruction, object: Subject) {
  return {
    id: model.objects.indexOf(object) + 1,
    subject: object.name,
    originalAnchor: object.origin,
    sizeXYZ: [object.width, object.height, object.depth],
  }
}

function sceneData(model: Reconstruction, data: object) {
  return JSON.stringify({ aspect: model.aspect, original: model.original, ...data }, (_, v) =>
    typeof v === 'number' ? Number(v.toFixed(4)) : v,
  )
}

export function spatialPrompt(model: Reconstruction, moves: Moves, box = frameBox) {
  const edits = moves.map((change) => {
    const { object, action } = change
    const source = { action, ...reference(model, object), from: box(object.box) }
    if (action === 'remove') return source
    return {
      ...source,
      finalAnchor: change.position,
      to: box(change.target),
      distanceRatio: Number((change.position.z / object.origin.z).toFixed(3)),
    }
  })
  return (
    `Edit the first image using the second image as an edit mask. Keep the original camera, lens, crop, framing and image style exactly fixed. The third image is a rough 3D placement guide seen through the SAME camera after the changes. Use it ONLY for depth and occlusion. Never copy clay materials or substitute a mannequin.
For "remove", erase the subject completely without replacing or relocating it. For "move", relocate the named subject ONCE from originalAnchor to finalAnchor, preserving identity, pose, face, clothing, details and orientation. For both, restore the natural background at the original location and remove old shadows and reflections. Match the new lighting, perspective, occlusion and contact shadows. Keep unrelated objects unchanged. Prioritize target rectangles over approximate geometry. Boxes are [top,left,bottom,right] on a 0 to 1000 scale in the padded image. photoArea marks the original photo. distanceRatio > 1 means farther away. ${coordinates}\n` +
    sceneData(model, { photoArea: box({ x: 0, y: 0, width: 1, height: 1 }), subjects: edits })
  )
}

export function reframePrompt(model: Reconstruction, positions: Placements, frame: Framing) {
  const shot = shotProjection(frame, model.aspect)
  const edits = changes(model, positions)
  const subjects = model.objects.map((s, i) => {
    const source = { ...reference(model, s), originalBox: frameBox(s.box) }
    const p = positions[i]
    if (!p) return { ...source, action: 'remove' }
    const box = shot.bounds(s, p)
    const center = shot.project({ ...p, y: p.y + s.height / 2 })
    const foot = shot.project(p)
    return {
      ...source,
      action: edits.some((e) => e.object === s) ? 'move' : 'keep in world',
      finalAnchor: p,
      finalBox: box ?? 'outside shot',
      finalCenter: center && [Math.round(center.x * 1000), Math.round(center.y * 1000)],
      finalContact: foot && [Math.round(foot.x * 1000), Math.round(foot.y * 1000)],
      depth: center?.depth,
    }
  })
  const { azimuth, elevation } = shot
  const side = azimuth < 0 ? 'LEFT' : 'RIGHT'
  const viewpoint =
    Math.abs(azimuth) < 0.5
      ? 'The camera faces straight into the scene.'
      : `The camera is on the ${side} of the original front axis around the aim point, ${Math.abs(azimuth).toFixed(1)} degrees from the original frontal view. ${Math.abs(azimuth) > 90 ? 'See the scene from behind.' : 'See the scene from the front.'} Reveal the original ${side} sides of objects. Never reverse this angle.`
  // A pan can cross the original camera's X axis without changing the
  // orbit. Give one direction relative to the aim point, then screen order.
  const leftToRight = subjects
    .flatMap((s) =>
      'finalBox' in s && Array.isArray(s.finalBox) && s.finalCenter
        ? [{ x: s.finalCenter[0], subject: s.subject }]
        : [],
    )
    .sort((a, b) => a.x - b.x)
    .map((s) => s.subject)
  const horizontalFov = (2 * Math.atan((0.5 * model.aspect) / frame.focal) * 180) / Math.PI
  return (
    `Rephotograph the scene. Image 1 is the exact FINAL CAMERA and layout guide. Image 2 is the ORIGINAL photo for identity, materials, lighting, texture and style only. Replace the gray shapes with their real counterparts. Match image 1 edge to edge, including the direction, perspective, scale, crop and occlusions. No mirroring, automatic recentering or restoration of the old composition.
${viewpoint} Elevation ${elevation.toFixed(1)} degrees above the aim point, horizontal field of view ${horizontalFov.toFixed(1)} degrees.
Use the final projected positions below. Boxes are [top,left,bottom,right] on a 0 to 1000 scale. Centers and contact points are [x,y] from top left and can extend outside the crop. Smaller depth is closer. Preserve the final left-to-right order and partial crops. Keep offscreen objects out of frame. Move each relocated subject once, erase removed subjects and obsolete shadows, and fill vacated areas. Restore newly visible background and match lighting and contact shadows. Preserve real faces, clothing and proportions. No gray clay, proxies, grid or labels.
${coordinates}\n` + sceneData(model, { camera: frame, leftToRight, subjects })
  )
}

async function maskedRequest(
  source: HTMLCanvasElement,
  guide: HTMLCanvasElement,
  model: Reconstruction,
  moves: Moves,
) {
  const frame = renderFrame(source)
  const { width, height, size, x, y } = frame
  const marks = region(size, moves)
  function fit(input: HTMLCanvasElement, mask = false) {
    const ctx = surface(width, height)
    if (!mask) ctx.fillRect(0, 0, width, height)
    ctx.drawImage(input, x, y, size.width, size.height)
    if (mask) {
      const pixels = ctx.getImageData(0, 0, width, height)
      binary(pixels.data)
      ctx.putImageData(pixels, 0, 0)
    }
    return ctx.canvas
  }
  const images = await Promise.all([
    photo(fit(source), 2048, true),
    photo(fit(marks, true), 2048),
    photo(fit(guide), 2048, true),
  ])
  return { frame, marks, request: { task: 'mask' as const, prompt: spatialPrompt(model, moves, frame.box), images } }
}

export async function renderSpatial(
  doc: ImageDocument,
  source: HTMLCanvasElement,
  model: Reconstruction,
  positions: Placements,
  guide: HTMLCanvasElement,
  signal: AbortSignal,
  framing: Framing | null = null,
): Promise<Change> {
  const moves = changes(model, positions)
  if (!moves.length && !framing) throw new Error('Change the scene or framing before rendering.')
  signal.throwIfAborted()
  const masked = framing ? null : await maskedRequest(source, guide, model, moves)
  const request: RequestData = masked?.request ?? {
    task: 'image',
    prompt: reframePrompt(model, positions, framing!),
    size: doc.width * doc.height > 1_500_000 ? '2K' : '1K',
    ratio: matchedRatio(doc),
    images: await Promise.all([photo(guide, 1280, true), photo(source, 2048, true)]),
  }
  signal.throwIfAborted()
  const result = await generate(request, signal)
  signal.throwIfAborted()
  const asset = result.assets[0]
  if (!asset) throw new Error('No image was returned. Your placement is still here.')
  const output = await decode(
    asset instanceof Blob ? asset : new Blob([bytes(asset.data)], { type: asset.mimeType }),
  )
  try {
    signal.throwIfAborted()
    let canvas: HTMLCanvasElement
    let merge = false
    if (masked) {
      const { frame, marks } = masked
      if (Math.abs((output.width * frame.height) / (output.height * frame.width) - 1) > 0.01)
        throw new Error('The rendered frame changed shape. Your edits are still here.')
      const patch = clip(output, marks, frame)
      const pixels = doc.layers.reduce((n, l) => n + l.image.width * l.image.height, 0)
      merge = doc.layers.length >= MAX_LAYERS || pixels + patch.width * patch.height > MAX_TOTAL_PIXELS
      canvas = merge ? draw(source, doc).canvas : patch
      if (merge) canvas.getContext('2d')!.drawImage(patch, 0, 0, doc.width, doc.height)
    } else {
      // Changing camera affects every pixel. Center-crop any model rounding
      // to the original aspect without stretching the image.
      const scale = Math.min(output.width / doc.width, output.height / doc.height)
      const w = Math.round(doc.width * scale),
        h = Math.round(doc.height * scale)
      const ctx = surface(w, h)
      ctx.drawImage(output, Math.floor((w - output.width) / 2), Math.floor((h - output.height) / 2))
      canvas = ctx.canvas
    }
    const image = await createImageBitmap(canvas)
    if (signal.aborted) {
      image.close()
      signal.throwIfAborted()
    }
    const layer = {
      id: crypto.randomUUID(),
      name: framing ? 'Reframed photo' : 'Spatial render',
      generated: true,
      image,
      width: doc.width,
      height: doc.height,
      x: 0,
      y: 0,
      visible: true,
      opacity: 1,
    }
    return {
      doc: { ...doc, layers: framing || merge ? [layer] : [...doc.layers, layer] },
      label: framing
        ? 'Photo reframed. Undo restores the previous view.'
        : merge
          ? 'Spatial photo rendered. Undo restores the original layers.'
          : 'Spatial edit applied',
    }
  } finally {
    output.close()
  }
}
