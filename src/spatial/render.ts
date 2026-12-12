import { generate, photo } from '../ai/client.ts'
import type { Change } from '../ai/edit.ts'
import type { Asset, Photo, RequestData } from '../ai/protocol.ts'
import { matchedRatio } from '../ai/intent.ts'
import { binary, clip, maskSize } from '../ai/masks.ts'
import { surface } from '../document/composite.ts'
import { MAX_LAYERS, MAX_TOTAL_PIXELS } from '../document/manifest.ts'
import type { ImageDocument, Rect, Size } from '../document/model.ts'
import { bytes, decode, draw } from '../document/raster.ts'
import { refineScene } from './depth.ts'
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

async function applyMap(layout: Reconstruction, asset: Asset | Blob, signal: AbortSignal) {
  let bitmap: ImageBitmap
  try {
    bitmap = await decode(asset instanceof Blob ? asset : new Blob([bytes(asset.data)], { type: asset.mimeType }))
  } catch {
    return layout
  }
  try {
    signal.throwIfAborted()
    const scale = Math.min(1, 768 / Math.max(bitmap.width, bitmap.height))
    const width = Math.round(bitmap.width * scale)
    const height = Math.round(bitmap.height * scale)
    if (Math.min(width, height) < 32) return layout
    const ctx = draw(bitmap, { width, height })
    return refineScene(layout, ctx.getImageData(0, 0, width, height))
  } finally {
    bitmap.close()
  }
}

export async function analyze(doc: ImageDocument, image: HTMLCanvasElement, signal: AbortSignal) {
  signal.throwIfAborted()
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
  const input = await photo(image, 2048, true)
  signal.throwIfAborted()
  const { text, assets } = await generate({ task: 'scene', prompt: reconstructPrompt, images: [input] }, signal)
  signal.throwIfAborted()
  const layout = reconstruct(text, doc)
  const model = assets[0] ? await applyMap(layout, assets[0], signal) : layout
  signal.throwIfAborted()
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

// The guide already encodes perspective, scale and occlusion. Use screen
// coordinates only to disambiguate look-alikes and multiple destinations.
function describeEdits(
  model: Reconstruction,
  moves: Moves,
  from: (box: Rect) => number[],
  to: (move: Extract<Moves[number], { action: 'move' }>) => number[] | undefined,
) {
  if (!moves.length) return ''
  const center = ([top, left, bottom, right]: number[]) =>
    Math.round((left + right) / 20) + '% across and ' + Math.round((top + bottom) / 20) + '% down'
  const multiple = moves.filter((m) => m.action === 'move').length > 1
  const lines = moves.map((move) => {
    const { object } = move
    const similar = model.objects.some(
      (o) => o !== object && (o.name === object.name || o.kind === object.kind || (isPerson(o) && isPerson(object))),
    )
    const name = JSON.stringify(object.name) + (similar ? ' (originally ' + center(from(object.box)) + ')' : '')
    if (move.action === 'remove') return 'Remove ' + name + ' and its shadow.'
    const destination = to(move)
    if (!destination) return 'Leave ' + name + ' outside the frame.'
    return (
      'Move ' +
      name +
      ' to the position and scale shown' +
      (multiple || similar ? ' near ' + center(destination) : '') +
      '.'
    )
  })
  return ' ' + lines.join(' ') + ' Fill the old locations and match lighting and shadows.'
}

function isPerson(s: Subject) {
  return ['walking', 'person', 'seated'].includes(s.kind)
}

export function spatialPrompt(model: Reconstruction, moves: Moves, box = frameBox) {
  return (
    'Edit image 1 within the mask in image 2. Keep the camera fixed. Use image 3 only for final positions, scale, depth and occlusion. Preserve the appearance of image 1.' +
    describeEdits(model, moves, box, (m) => box(m.target))
  )
}

// Name a stationary landmark only when the shot actually faces its front.
// Side views, an off-center object and a subject moved into frame are
// poor evidence for "put the camera directly in front of this".
function frontLandmark(
  model: Reconstruction,
  positions: Placements,
  frame: Framing,
  shot: ReturnType<typeof shotProjection>,
) {
  if (shot.elevation > 45) return
  let best: Subject | undefined
  let score = Infinity
  let runnerUp = Infinity
  model.objects.forEach((s, i) => {
    if (!s.hasFront || ['tree', 'conifer', 'sphere', 'terrain'].includes(s.kind)) return
    if (model.objects.some((other, j) => j !== i && positions[j] && other.name === s.name)) return
    const p = positions[i]
    if (!p || p.x !== s.origin.x || p.y !== s.origin.y || p.z !== s.origin.z) return
    const center = shot.project({ ...p, y: p.y + s.height / 2 })
    if (!center || Math.abs(center.x - 0.5) > 0.09 || Math.abs(center.y - 0.5) > 0.35) return
    const facing = Math.atan2(frame.eye.x - p.x, frame.eye.z - p.z)
    if (Math.cos(facing - s.yaw) < Math.cos(Math.PI / 15)) return
    const size = (Math.max(s.width / model.aspect, s.height) * frame.focal) / center.depth
    if (size < 0.12 || size > 1.8) return
    // Avoid naming an occluded subject. Depth and projected bounds are
    // sufficient for a conservative check without rendering a second view.
    const bounds = shot.bounds(s, p)
    if (!bounds) return
    const [top, left, bottom, right] = bounds
    const area = (right - left) * (bottom - top)
    let covered = 0
    positions.forEach((q, j) => {
      if (!q || i === j) return
      const other = model.objects[j]
      const point = shot.project({ ...q, y: q.y + other.height / 2 })
      if (!point || point.depth >= center.depth) return
      const box = shot.bounds(other, q)
      if (!box) return
      const overlapX = Math.max(0, Math.min(right, box[3]) - Math.max(left, box[1]))
      const overlapY = Math.max(0, Math.min(bottom, box[2]) - Math.max(top, box[0]))
      covered += overlapX * overlapY
    })
    if (covered >= area * 0.5) return
    const rank = Math.abs(center.x - 0.5) + 0.18 * Math.abs(center.y - 0.5)
    if (rank < score) {
      runnerUp = score
      best = s
      score = rank
    } else runnerUp = Math.min(rank, runnerUp)
  })
  return runnerUp - score > 0.03 ? best : undefined
}

// The saved camera is the authority for the shot. A short directional cue
// helps distinguish a camera orbit from rotating the foreground subject.
export function reframePrompt(model: Reconstruction, positions: Placements, frame: Framing) {
  const shot = shotProjection(frame, model.aspect)
  const focus = frontLandmark(model, positions, frame, shot)
  const angle = Math.round(Math.abs(shot.azimuth))
  const side = shot.azimuth < 0 ? 'left' : 'right'
  const viewpoint =
    angle >= 175 ? ' from behind' : angle ? ' from ' + angle + " degrees to the photographer's " + side : ''
  return (
    'Reframe the photo in image 1' +
    viewpoint +
    (focus ? ' with the camera directly in front of ' + JSON.stringify(focus.name) : '') +
    '. Match the camera angle and crop in image 2, including the background. Use the gray scene for layout only. Keep the style and identities from image 1.' +
    describeEdits(model, changes(model, positions), frameBox, (m) => shot.bounds(m.object, m.position))
  )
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
  signal.throwIfAborted()
  if (!guide?.width || !guide.height) throw new Error('The placement guide is missing. Reopen Spatial edit.')
  if (framing)
    return renderView(
      doc,
      source,
      reframePrompt(model, positions, framing),
      signal,
      [await photo(guide, 1280, true)],
      {
        model,
        positions,
        frame: framing,
      },
    )
  const moves = changes(model, positions)
  if (!moves.length) throw new Error('Change the scene or framing before rendering.')
  const masked = await maskedRequest(source, guide, model, moves)
  return renderResult(doc, source, masked.request, signal, masked)
}

type View = { model: Reconstruction; positions: Placements; frame: Framing }

// The composite always comes first. Spatial edits supply the saved camera
// view as a layout reference. Chat edits only include user attachments.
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
  const image = await photo(source, 2048, large || (!view && references.length > 0))
  return renderResult(
    doc,
    source,
    {
      task: 'reframe',
      prompt,
      images: [image, ...references],
      size: '2K',
      ratio: matchedRatio(source),
    },
    signal,
    undefined,
    view,
  )
}

async function renderResult(
  doc: ImageDocument,
  source: HTMLCanvasElement,
  request: RequestData,
  signal: AbortSignal,
  masked?: Awaited<ReturnType<typeof maskedRequest>>,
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
    const framing = !masked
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
  } finally {
    output.close()
  }
}
