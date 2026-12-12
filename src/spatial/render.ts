import { refineScene, type estimateDepth } from './depth.ts'
import { generate, photo } from '../ai/client.ts'
import type { Change } from '../ai/edit.ts'
import type { Photo, RequestData } from '../ai/protocol.ts'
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

export async function analyze(
  doc: ImageDocument,
  image: HTMLCanvasElement,
  signal: AbortSignal,
  depth?: typeof estimateDepth,
) {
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
  // Run locally in parallel with the existing scene request. Never block
  // a successful analysis on a missing model, slow device or cache failure.
  const worker = new AbortController()
  const pending = depth?.(image, AbortSignal.any([signal, worker.signal])).catch(() => undefined)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const input = await photo(image, 1280, true)
    signal.throwIfAborted()
    const { text } = await generate({ task: 'scene', prompt: reconstructPrompt, images: [input] }, signal)
    signal.throwIfAborted()
    const scene = reconstruct(text, doc)
    timer = setTimeout(() => worker.abort(), 4500)
    const field = await pending
    signal.throwIfAborted()
    const model = field ? refineScene(scene, field) : scene
    cache.set(doc, model)
    return model
  } finally {
    clearTimeout(timer)
    worker.abort()
  }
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

// The locked camera stays in world coordinates. Translate it into a short
// photographic direction and a few visible landmarks for the image model.
export function reframePrompt(model: Reconstruction, positions: Placements, frame: Framing) {
  const shot = shotProjection(frame, model.aspect)
  const angle = Math.round(Math.abs(shot.azimuth))
  const side = shot.azimuth < 0 ? 'left' : 'right'
  const lines = [
    angle
      ? `Take a new photo of this same scene from ${angle} degrees around to the photographer's ${side}, looking back at the scene.`
      : 'Take a new photo of this same scene with the following framing.',
  ]
  if (angle >= 150) lines.push('Show the scene from behind.')
  else if (angle > 5)
    lines.push(
      `Reveal the ${side} sides of the surroundings and change the perspective of the ground and background.`,
    )
  if (Math.abs(shot.elevation) >= 1)
    lines.push(
      `Look ${shot.elevation > 0 ? 'down' : 'up'} at a ${Math.round(Math.abs(shot.elevation))} degree angle.`,
    )

  const { eye, target } = frame
  const distance = Math.hypot(eye.x - target.x, eye.y - target.y, eye.z - target.z)
  const scale = (-model.original.target.z * frame.focal) / (distance * model.focal)
  if (Math.abs(scale - 1) > 0.04)
    lines.push(`Frame the scene at ${Math.round(scale * 100)}% of its original magnification.`)
  const aim = shot.project(model.original.target)
  const location = (x: number, y: number) => `${Math.round(x * 100)}% across and ${Math.round(y * 100)}% down`
  if (aim && (Math.abs(aim.x - 0.5) > 0.025 || Math.abs(aim.y - model.horizon) > 0.025))
    lines.push(`The original point of focus now falls ${location(aim.x, aim.y)} the frame.`)
  lines.push('Keep the subjects facing the same way in the world.')

  const moves = changes(model, positions)
  const anchors = model.objects
    .flatMap((s, i) => {
      const p = positions[i]
      if (!p || moves.some((m) => m.object === s)) return []
      const center = shot.project({ ...p, y: p.y + s.height / 2 })
      if (!center || center.x < 0 || center.x > 1 || center.y < 0 || center.y > 1) return []
      const shift = Math.hypot(center.x - s.box.x - s.box.width / 2, center.y - s.box.y - s.box.height / 2)
      return [{ subject: s, center, score: shift * Math.sqrt(s.box.width * s.box.height) }]
    })
    .sort((a, b) => b.score - a.score)
  const background = anchors.find((a) => !['person', 'walking', 'seated'].includes(a.subject.kind))
  const other = anchors.find((a) => a !== background)
  for (const anchor of [background, other]) {
    if (!anchor) continue
    const { subject, center } = anchor
    lines.push(`In this view "${subject.name}" appears ${location(center.x, center.y)} the frame.`)
  }
  for (const move of moves) {
    const name = JSON.stringify(move.object.name)
    if (move.action === 'remove') lines.push(`Remove ${name} and fill in the background.`)
    else {
      const point = shot.project(move.position)
      const box = shot.bounds(move.object, move.position)
      lines.push(
        point && box
          ? `Move ${name} so its base is ${location(point.x, point.y)} the frame, about ${Math.round((box[2] - box[0]) / 10)}% of frame height tall.`
          : `Leave ${name} outside the frame.`,
      )
    }
  }
  return lines.join(' ')
}

// Flag a copied background only when a substantial camera move was asked
// for and there is enough texture outside the edited subjects to compare.
// Keep the returned photo available to compare, without replaying the job.
export function retainedBackground(source: HTMLCanvasElement, output: HTMLCanvasElement, view?: View) {
  const skip: Rect[] = []
  if (view) {
    const { model, positions, frame } = view
    const shot = shotProjection(frame, model.aspect)
    if (
      Math.abs(shot.azimuth) < 5 &&
      Math.abs(shot.elevation) < 5 &&
      Math.abs(frame.focal / model.focal - 1) < 0.1 &&
      Math.hypot(frame.eye.x, frame.eye.y, frame.eye.z) < 0.5
    )
      return false
    model.objects.forEach((s, i) => {
      const p = positions[i]
      if (p && p.x === s.origin.x && p.z === s.origin.z && !['person', 'walking', 'seated'].includes(s.kind)) return
      skip.push(s.box)
      const r = p && shot.bounds(s, p)
      if (r) skip.push({ x: r[1] / 1000, y: r[0] / 1000, width: (r[3] - r[1]) / 1000, height: (r[2] - r[0]) / 1000 })
    })
  }
  const n = 96
  const sample = (image: HTMLCanvasElement) => {
    const ctx = surface(n, n)
    ctx.drawImage(image, 0, 0, n, n)
    return ctx.getImageData(0, 0, n, n).data
  }
  const a = sample(source),
    b = sample(output)
  const difference = (one: Uint8ClampedArray, i: number, two: Uint8ClampedArray, j: number) =>
    Math.abs(one[i] - two[j]) + Math.abs(one[i + 1] - two[j + 1]) + Math.abs(one[i + 2] - two[j + 2])
  let features = 0,
    matched = 0
  for (let y = 1; y < n; y++)
    for (let x = 1; x < n; x++) {
      const i = 4 * (y * n + x)
      if (Math.max(difference(a, i, a, i - 4), difference(a, i, a, i - 4 * n)) < 55) continue
      if (skip.some((r) => x / n >= r.x && x / n <= r.x + r.width && y / n >= r.y && y / n <= r.y + r.height))
        continue
      features++
      if (difference(a, i, b, i) < 32) matched++
    }
  return features >= 100 && matched / features > 0.9
}

// Expose newly visible surfaces, uncertain silhouette edges and the old and
// new locations of edits as seen by the requested camera.
function uncovered(projection: HTMLCanvasElement, view: View) {
  const { width, height } = projection
  const gap = surface(width, height)
  const pixels = projection.getContext('2d')!.getImageData(0, 0, width, height)
  let missing = 0
  for (let i = 3; i < pixels.data.length; i += 4) {
    const unknown = pixels.data[i] !== 255
    pixels.data[i] = unknown ? 255 : 0
    if (unknown) missing++
  }
  gap.putImageData(pixels, 0, 0)
  const shot = shotProjection(view.frame, view.model.aspect)
  let visibleEdit = false
  for (const edit of changes(view.model, view.positions)) {
    const locations = edit.action === 'move' ? [edit.object.origin, edit.position] : [edit.object.origin]
    for (const point of locations) {
      const rect = shot.bounds(edit.object, point)
      if (!rect) continue
      const [top, left, bottom, right] = rect.map((v) => v / 1000)
      if (bottom <= top || right <= left) continue
      visibleEdit = true
      const dx = (right - left) * 0.09,
        dy = (bottom - top) * 0.07
      gap.fillRect(
        (left - dx) * width,
        (top - dy) * height,
        (right - left + 2 * dx) * width,
        (bottom - top + 3 * dy) * height,
      )
    }
  }
  if (!missing && !visibleEdit) return { missing, marks: null }
  const blend = surface(width, height)
  blend.filter = 'blur(' + Math.max(2, Math.round(Math.min(width, height) * 0.006)) + 'px)'
  for (let i = 0; i < 5; i++) blend.drawImage(gap.canvas, 0, 0)
  blend.filter = 'none'
  blend.drawImage(gap.canvas, 0, 0)
  return { missing, marks: blend.canvas }
}

async function maskedRequest(
  frame: ReturnType<typeof renderFrame>,
  source: HTMLCanvasElement,
  marks: HTMLCanvasElement,
  guide: HTMLCanvasElement,
  prompt: string,
) {
  const { width, height, size, x, y } = frame
  function fit(input: HTMLCanvasElement, mask = false) {
    const ctx = surface(width, height)
    if (!mask) {
      ctx.fillStyle = '#bcbcc5'
      ctx.fillRect(0, 0, width, height)
    }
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
  return { frame, marks, request: { task: 'mask' as const, prompt, images } }
}

export async function renderSpatial(
  doc: ImageDocument,
  source: HTMLCanvasElement,
  model: Reconstruction,
  positions: Placements,
  guide: HTMLCanvasElement | undefined,
  signal: AbortSignal,
  framing: Framing | null = null,
): Promise<Change> {
  signal.throwIfAborted()
  const frame = renderFrame(doc)
  if (framing) {
    const view = { model, positions, frame: framing }
    const direction = reframePrompt(model, positions, framing)
    if (model.field && guide) {
      if (guide.width !== frame.size.width || guide.height !== frame.size.height)
        throw new Error('The camera preview changed size. Set the frame again.')
      const { missing, marks } = uncovered(guide, view)
      // A tight crop may already be complete. An extreme orbit might
      // expose almost nothing of the original, leaving no useful anchors.
      if (!marks) return saveResult(doc, source, guide, signal, true, true, view)
      if (missing < guide.width * guide.height * 0.82) {
        const prompt =
          'Complete the first photo from its existing camera. The second image is the mask. Fill every missing gray area and repair warped edges within the mask. Continue straight lines, surfaces, shadows and textures in the perspective of image 1. Image 3 is the original from a different angle for identity and details only. Do not copy its viewpoint. The first image already shows this requested camera change: ' +
          direction
        const masked = await maskedRequest(frame, guide, marks, source, prompt)
        return renderResult(doc, source, masked.request, signal, { ...masked, projection: guide }, view)
      }
    }
    return renderView(doc, source, direction, signal, [], view)
  }
  const moves = changes(model, positions)
  if (!moves.length) throw new Error('Change the scene or framing before rendering.')
  if (!guide) throw new Error('The placement guide is missing. Reopen Spatial edit.')
  const masked = await maskedRequest(
    frame,
    source,
    region(frame.size, moves),
    guide,
    spatialPrompt(model, moves, frame.box),
  )
  return renderResult(doc, source, masked.request, signal, masked)
}

type View = { model: Reconstruction; positions: Placements; frame: Framing }

// Reframe the real composite in one image edit. Only user attachments may
// add other images. Neither a gray proxy nor a contact sheet is a source.
export async function renderView(
  doc: ImageDocument,
  source: HTMLCanvasElement,
  prompt: string,
  signal: AbortSignal,
  references: Photo[] = [],
  view?: View,
): Promise<Change> {
  signal.throwIfAborted()
  const large = source.width * source.height > 1_500_000
  const image = await photo(source, 2048, large || references.length > 0)
  return renderResult(
    doc,
    source,
    {
      task: 'image',
      prompt,
      images: [image, ...references],
      size: large ? '2K' : '1K',
      ratio: matchedRatio(source),
    },
    signal,
    undefined,
    view,
  )
}

// Keep repairs to silhouettes intact if the image still agrees with the
// measured view. A model that recomposed the scene can only fill the gaps.
function matchesProjection(projection: HTMLCanvasElement, output: HTMLCanvasElement, marks: HTMLCanvasElement) {
  const size = 192
  const stride = 4 * size
  const sample = (image: HTMLCanvasElement) => {
    const ctx = surface(size, size)
    ctx.drawImage(image, 0, 0, size, size)
    return ctx.getImageData(0, 0, size, size).data
  }
  const a = sample(projection),
    b = sample(output),
    mask = sample(marks)
  let known = 0,
    mismatch = 0,
    edges = 0,
    lost = 0
  const edge = (i: number, j: number) =>
    Math.abs(a[i] - a[j]) + Math.abs(a[i + 1] - a[j + 1]) + Math.abs(a[i + 2] - a[j + 2]) > 80
  for (let i = 0; i < a.length; i += 4) {
    if (mask[i + 3] || a[i + 3] < 255) continue
    known++
    const different = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 72
    if (different) mismatch++
    if ((i % stride && edge(i, i - 4)) || (i >= stride && edge(i, i - stride))) {
      edges++
      if (different) lost++
    }
  }
  return known > 500 && mismatch < known * 0.07 && (edges < 50 || lost < edges * 0.38)
}

async function renderResult(
  doc: ImageDocument,
  source: HTMLCanvasElement,
  request: RequestData,
  signal: AbortSignal,
  masked?: Awaited<ReturnType<typeof maskedRequest>> & { projection?: HTMLCanvasElement },
  view?: View,
): Promise<Change> {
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
      if (masked.projection) {
        const viewImage = surface(frame.size.width, frame.size.height)
        viewImage.drawImage(output, -frame.x, -frame.y, frame.width, frame.height)
        if (!matchesProjection(masked.projection, viewImage.canvas, marks)) {
          viewImage.globalCompositeOperation = 'destination-in'
          viewImage.drawImage(marks, 0, 0)
          viewImage.globalCompositeOperation = 'destination-over'
          viewImage.drawImage(masked.projection, 0, 0)
        }
        return await saveResult(doc, source, viewImage.canvas, signal, true, true, view)
      }
      const patch = clip(output, marks, frame)
      const pixels = doc.layers.reduce((n, l) => n + l.image.width * l.image.height, 0)
      merge =
        doc.layers.length === 1 ||
        doc.layers.length >= MAX_LAYERS ||
        pixels + patch.width * patch.height > MAX_TOTAL_PIXELS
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
    return await saveResult(doc, source, canvas, signal, !masked, merge, view)
  } finally {
    output.close()
  }
}

async function saveResult(
  doc: ImageDocument,
  source: HTMLCanvasElement,
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  framing: boolean,
  merge: boolean,
  view?: View,
): Promise<Change> {
  const unchanged = framing && retainedBackground(source, canvas, view)
  const image = await createImageBitmap(canvas)
  if (signal.aborted) {
    image.close()
    signal.throwIfAborted()
  }
  const layer = {
    id: doc.layers.length === 1 ? doc.layers[0].id : crypto.randomUUID(),
    name: framing ? 'Reframed photo' : doc.layers.length === 1 ? doc.layers[0].name : 'Spatial render',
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
    label: unchanged
      ? 'The background appears to have kept the original angle.'
      : framing
        ? 'Photo reframed. Undo restores the previous view.'
        : merge && doc.layers.length > 1
          ? 'Spatial photo rendered. Undo restores the original layers.'
          : 'Spatial edit applied',
  }
}
