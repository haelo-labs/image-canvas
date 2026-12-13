import { editRegion, matchLayers, rasterSize } from './silhouette.ts'
import { generate, photo } from '../ai/client.ts'
import type { Change } from '../ai/edit.ts'
import type { Asset, Photo, RequestData } from '../ai/protocol.ts'
import { matchedRatio } from '../ai/intent.ts'
import { binary, clip, maskFrame, maskSize } from '../ai/masks.ts'
import { surface } from '../document/composite.ts'
import { MAX_LAYERS, MAX_TOTAL_PIXELS } from '../document/manifest.ts'
import type { ImageDocument, Rect, Size } from '../document/model.ts'
import { bytes, decode, draw } from '../document/raster.ts'
import {
  reframePrompt,
  spatialPrompt,
  planningPrompt,
  parseDirections,
  type Directions,
} from './instructions.ts'
import { cache, prepared, wantsReview } from './cache.ts'
import {
  cameraChange,
  framingEvidence,
  reframeArea,
  type FramingEvidence,
  type SavedView,
} from './framing.ts'
import { detailReferences, restoreDetails } from './details.ts'
import { rememberLabels } from '../ai/labels.ts'
import { assessMotion } from './fidelity.ts'
import { reprojection, reprojectPixels } from './reprojection.ts'
import { count, measure } from '../metrics.ts'
import { originalOptics } from '../document/optics.ts'
import { refineLayout } from './reconstruction.ts'
export { analyzed } from './cache.ts'
import {
  changes,
  frameBox,
  reconstruct,
  reconstructPrompt,
  shotProjection,
  type Framing,
  type Placements,
  type Reconstruction,
} from './model.ts'

async function decodeMap(asset: Asset | Blob, signal: AbortSignal) {
  let bitmap: ImageBitmap
  try {
    bitmap = await decode(
      asset instanceof Blob ? asset : new Blob([bytes(asset.data)], { type: asset.mimeType }),
    )
  } catch {
    return
  }
  try {
    signal.throwIfAborted()
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height))
    const width = Math.round(bitmap.width * scale)
    const height = Math.round(bitmap.height * scale)
    if (Math.min(width, height) < 32) return
    const ctx = surface(width, height)
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(bitmap, 0, 0, width, height)
    return ctx.getImageData(0, 0, width, height)
  } catch {
    signal.throwIfAborted()
    return
  } finally {
    bitmap.close()
  }
}

export async function analyze(
  doc: ImageDocument,
  image: HTMLCanvasElement,
  signal: AbortSignal,
  status?: (message: string) => void,
) {
  signal.throwIfAborted()
  const previous = cache.get(doc)
  if (previous) return previous
  if (prepared(doc)) {
    const { shanghai } = await import('./sample.ts')
    const scene = matchLayers(doc, shanghai(doc, signal))
    cache.set(doc, scene)
    return scene
  }
  maskSize(doc)
  // A masked render requires opaque input. Check before sending any image.
  const check = image.getContext('2d')!
  for (let y = 0; y < image.height; y += 128) {
    const pixels = check.getImageData(0, y, image.width, Math.min(128, image.height - y)).data
    for (let i = 3; i < pixels.length; i += 4)
      if (pixels[i] !== 255)
        throw new Error(
          'Spatial editing needs an opaque picture. Add a background behind transparent areas first.',
        )
  }
  const input = await photo(image, 2048, true)
  signal.throwIfAborted()
  count('sceneRequested')
  return measure('scene', signal, async () => {
    const highReasoning = wantsReview(doc, 'layout')
    if (highReasoning) status?.('Measuring the scene in detail. This may take a few minutes…')
    const { text, assets } = await generate(
      { task: 'scene', prompt: reconstructPrompt, images: [input], highReasoning },
      signal,
    )
    signal.throwIfAborted()
    const layout = reconstruct(text, doc, originalOptics(doc))
    const pixels = assets[0] ? await decodeMap(assets[0], signal) : undefined
    let model = refineLayout(layout, pixels, signal, doc, image)
    if (highReasoning) {
      status?.('Comparing the fitted scene with your photo…')
      const { reviewLayout } = await import('./review.ts')
      signal.throwIfAborted()
      model = await reviewLayout(model, image, signal, doc)
    }
    signal.throwIfAborted()
    cache.set(doc, model)
    return model
  })
}

type Moves = ReturnType<typeof changes>

// Fit all three inputs into one aligned request frame. Padding is protected
// by the mask and removed on return, even on a very wide panorama.
export function renderFrame(doc: Size) {
  const frame = maskFrame(maskSize(doc))
  const { size, width, height, x, y } = frame
  function box(r: Rect) {
    return frameBox({
      x: (x + r.x * size.width) / width,
      y: (y + r.y * size.height) / height,
      width: (r.width * size.width) / width,
      height: (r.height * size.height) / height,
    })
  }
  return { ...frame, box }
}

// Flag a copied background only when a substantial camera move was asked
// for and there is enough texture outside the edited subjects to compare.
// Keep the returned photo available to compare, without replaying the job.
export function retainedBackground(source: HTMLCanvasElement, output: HTMLCanvasElement, view?: SavedView) {
  const skip: Rect[] = []
  if (view) {
    const { model, positions, frame } = view
    const shot = shotProjection(frame, model.aspect)
    const change = cameraChange(model, frame)
    if (
      Math.abs(change.orbitRightDegrees) < 5 &&
      Math.abs(change.pitchDownChange) < 5 &&
      Math.abs(change.rollClockwiseChange) < 5 &&
      Math.abs(change.focalRatio - 1) < 0.1 &&
      Math.abs((frame.principalX ?? 0.5) - (model.original.principalX ?? 0.5)) < 0.05 &&
      Math.abs(frame.horizon - model.original.horizon) < 0.05 &&
      Math.hypot(...change.eyeRightUpForward) < 0.5
    )
      return false
    model.objects.forEach((s, i) => {
      const p = positions[i]
      if (
        p &&
        p.x === s.origin.x &&
        p.y === s.origin.y &&
        p.z === s.origin.z &&
        !['person', 'walking', 'seated'].includes(s.kind)
      )
        return
      skip.push(s.box)
      const r = p && shot.bounds(s, p)
      if (r)
        skip.push({
          x: r[1] / 1000,
          y: r[0] / 1000,
          width: (r[3] - r[1]) / 1000,
          height: (r[2] - r[0]) / 1000,
        })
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
      // A gradient spans adjacent samples, including one texel of downsampling.
      if (
        skip.some(
          (r) =>
            (x + 1) / n >= r.x &&
            (x - 1) / n <= r.x + r.width &&
            (y + 1) / n >= r.y &&
            (y - 1) / n <= r.y + r.height,
        )
      )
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
  marks: HTMLCanvasElement,
  directions?: Directions,
  evidence?: FramingEvidence,
) {
  const frame = renderFrame(source)
  const { width, height, size, x, y } = frame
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
  return {
    frame,
    marks,
    request: {
      task: 'mask' as const,
      prompt: spatialPrompt(model, moves, frame.box, directions, evidence),
      images,
    },
  }
}

export async function renderSpatial(
  doc: ImageDocument,
  source: HTMLCanvasElement,
  model: Reconstruction,
  positions: Placements,
  { before, after }: { before?: HTMLCanvasElement; after: HTMLCanvasElement },
  signal: AbortSignal,
  framing: Framing | null = null,
  status?: (message: string) => void,
  plan: 'ai' | 'scene' = 'ai',
): Promise<Change> {
  signal.throwIfAborted()
  const moves = changes(model, positions)
  if (!framing && !moves.length) throw new Error('Change the scene or framing before rendering.')
  if (!after?.width || !after.height) throw new Error('The placement guide is missing. Reopen Spatial edit.')
  const marks = framing ? undefined : editRegion(renderFrame(source).size, model, positions)
  signal.throwIfAborted()
  let directions: Directions | undefined
  let evidence: FramingEvidence | undefined
  if (framing || moves.some((m) => m.action === 'move')) {
    evidence = framingEvidence(model, positions, framing)
    const area = framing ? reframeArea(source) : undefined
    let guide: Photo | undefined
    if (plan === 'ai') {
      if (!before?.width || !before.height)
        throw new Error('The original camera view is missing. Reopen Spatial edit.')
      status?.(framing ? 'Planning the new viewpoint…' : 'Planning the new placement…')
      const images = await Promise.all([source, before, after].map((c) => alignedPhoto(c, 1280, true, area)))
      guide = images[2]
      signal.throwIfAborted()
      const highReasoning = wantsReview(doc, 'render')
      const deadline = AbortSignal.timeout(highReasoning ? 90_000 : 45_000)
      const job = AbortSignal.any([signal, deadline])
      try {
        const { text } = await generate(
          {
            task: 'spatialPlan',
            images,
            prompt: (area?.note ?? '') + planningPrompt(model, positions, framing, evidence),
            highReasoning,
          },
          job,
        )
        job.throwIfAborted()
        directions = parseDirections(text, model, moves, !!framing)
      } catch (error) {
        signal.throwIfAborted()
        if (deadline.aborted) throw new Error('Planning timed out. Your spatial edits are still here.')
        throw error
      }
    }
    // On explicit recovery, derive everything from this snapshot. No text
    // from the rejected plan and no additional planner call.
    if (framing) {
      status?.('Rendering the new viewpoint…')
      return renderView(
        doc,
        source,
        reframePrompt(model, positions, framing, directions, evidence),
        signal,
        [guide ?? await alignedPhoto(after, 1280, true, area)],
        {
          model,
          positions,
          frame: framing,
          status,
        },
      )
    }
  }
  status?.('Rendering the scene…')
  const masked = await maskedRequest(source, after, model, moves, marks!, directions, evidence)
  const view = { model, positions, frame: null, status }
  if (evidence) await addReferences(masked.request, source, view, signal)
  return renderResult(doc, source, masked.request, signal, masked, view)
}

type RenderScene = Omit<SavedView, 'frame'> & { frame: Framing | null; status?: (message: string) => void }
type Area = ReturnType<typeof reframeArea>

async function alignedPhoto(input: HTMLCanvasElement, edge: number, compact: boolean, area?: Area) {
  if (!area?.note) return photo(input, edge, compact)
  const size = rasterSize(
    area.outer,
    Math.min(edge, Math.ceil(Math.max(input.width / area.width, input.height / area.height))),
  )
  const ctx = surface(size.width, size.height)
  ctx.fillStyle = '#141414'
  ctx.fillRect(0, 0, size.width, size.height)
  const w = size.width * area.width,
    h = size.height * area.height
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(input, (size.width - w) / 2, (size.height - h) / 2, w, h)
  try {
    return await photo(ctx.canvas, edge, compact)
  } finally {
    ctx.canvas.width = 0
  }
}

function read(canvas: HTMLCanvasElement, size: Size) {
  const ctx = draw(canvas, size)
  try {
    return ctx.getImageData(0, 0, size.width, size.height)
  } finally {
    ctx.canvas.width = 0
  }
}

async function addReferences(
  request: RequestData,
  source: HTMLCanvasElement,
  view: RenderScene,
  signal: AbortSignal,
  area?: Area,
) {
  const { model, positions, frame } = view
  signal.throwIfAborted()
  function append(images: Photo[], prompt: string) {
    if (!images.length || !prompt.trim()) return
    const all = [...request.images, ...images]
    if (
      all.length > 14 ||
      all.reduce((n, p) => n + p.data.length, 0) > 16_000_000 ||
      request.prompt.length + prompt.length > 32000
    )
      return
    request.images = all
    request.prompt += prompt
  }
  if (frame && model.field) {
    const map = reprojection(model, positions, frame, 768, 'reference')
    if (map?.accepted) {
      const pixels = reprojectPixels(map, read(source, rasterSize(model.aspect, 1536)))
      if (pixels) {
        const ctx = surface(map.width, map.height)
        const ref = ctx.createImageData(map.width, map.height)
        ref.data.set(pixels.data)
        ctx.putImageData(ref, 0, 0)
        ctx.globalCompositeOperation = 'destination-over'
        ctx.fillStyle = '#808080'
        ctx.fillRect(0, 0, map.width, map.height)
        const photo = await alignedPhoto(ctx.canvas, 768, true, area)
        ctx.canvas.width = 0
        append(
          [photo],
          ' Image ' +
            (request.images.length + 1) +
            ' is a partial projection of the source into the saved view. Its colored regions support texture and placement only. Flat gray marks missing or newly exposed areas. Complete those areas using surrounding materials and perspective. Never reproduce gray gaps, seams or stretched edges.',
        )
      }
    }
  }
  signal.throwIfAborted()
  const details = await detailReferences(source, model, positions, frame, signal)
  append(details.images, details.prompt)
}

// The composite always comes first. Spatial edits supply the saved camera
// view as a layout reference. Chat edits only include user attachments.
export async function renderView(
  doc: ImageDocument,
  source: HTMLCanvasElement,
  prompt: string,
  signal: AbortSignal,
  references: Photo[] = [],
  view?: SavedView & Pick<RenderScene, 'status'>,
): Promise<Change> {
  signal.throwIfAborted()
  const large = source.width * source.height > 1_500_000
  const area = view ? reframeArea(source) : undefined
  const image = await alignedPhoto(source, 2048, large || (!view && references.length > 0), area)
  const request: RequestData = {
    task: 'reframe',
    prompt: (area?.note ?? '') + prompt,
    images: [image, ...references],
    size: '2K',
    ratio: area?.ratio ?? matchedRatio(source),
  }
  if (view) await addReferences(request, source, view, signal, area)
  return renderResult(doc, source, request, signal, undefined, view)
}

async function renderResult(
  doc: ImageDocument,
  source: HTMLCanvasElement,
  request: RequestData,
  signal: AbortSignal,
  masked?: Awaited<ReturnType<typeof maskedRequest>>,
  view?: RenderScene,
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
    let warning: string | undefined
    let labels: Rect[] = []
    let checkText = false
    // Clip first so local texture transfer cannot modify an unrelated or
    // translucent pixel. Failure to refine a detail must not lose a paid photo.
    const restore = (target: HTMLCanvasElement) => {
      if (!view) return
      try {
        const details = restoreDetails(source, target, view.model, view.positions, view.frame)
        labels = details.labels
        checkText = details.unchecked > 0
      } catch {
        warning = 'Fine details could not be checked.'
      }
    }
    if (masked) {
      const { frame, marks } = masked
      if (Math.abs((output.width * frame.height) / (output.height * frame.width) - 1) > 0.01)
        throw new Error('The rendered frame changed shape. Your edits are still here.')
      const patch = clip(output, marks, frame)
      restore(patch)
      const pixels = doc.layers.reduce((n, l) => n + l.image.width * l.image.height, 0)
      merge =
        doc.layers.length === 1 ||
        doc.layers.length >= MAX_LAYERS ||
        pixels + patch.width * patch.height > MAX_TOTAL_PIXELS
      canvas = merge ? draw(source, doc).canvas : patch
      if (merge) canvas.getContext('2d')!.drawImage(patch, 0, 0, doc.width, doc.height)
    } else {
      // Remove the exact centered padding and model rounding without stretching.
      if (view && Math.abs(output.width / output.height / reframeArea(source).outer - 1) > 0.02)
        warning = 'The returned image shape changed. Check the crop.'
      const scale = Math.min(output.width / doc.width, output.height / doc.height)
      const w = Math.round(doc.width * scale),
        h = Math.round(doc.height * scale)
      const ctx = surface(w, h)
      ctx.drawImage(output, Math.floor((w - output.width) / 2), Math.floor((h - output.height) / 2))
      canvas = ctx.canvas
      restore(canvas)
    }
    const framing = !masked
    if (
      framing &&
      retainedBackground(source, canvas, view?.frame ? { ...view, frame: view.frame } : undefined)
    )
      warning = 'The background appears to have kept the original angle.'
    if (view) {
      const { model, positions, frame } = view
      // Review the actual composite, never an isolated transparent layer.
      const composite = masked && !merge ? draw(source, canvas) : undefined
      composite?.drawImage(canvas, 0, 0)
      const result = composite?.canvas ?? canvas
      try {
        const size = rasterSize(model.aspect, 320)
        const score = assessMotion(read(source, size), read(result, size), model, positions, frame)
        warning ??= score?.warning
      } catch {
        signal.throwIfAborted()
        warning ??= 'The rendered photo could not be verified.'
      }
      try {
        if (wantsReview(doc, 'render')) {
          view.status?.('Checking framing and fine details…')
          const { reviewRender } = await import('./review.ts')
          signal.throwIfAborted()
          const reviewed = await reviewRender(source, result, model, positions, frame, signal)
          warning ??= reviewed
        }
      } catch {
        signal.throwIfAborted()
        warning ??= 'The rendered photo could not be verified.'
      } finally {
        if (composite) composite.canvas.width = 0
      }
      signal.throwIfAborted()
    }
    const image = await createImageBitmap(canvas)
    if (labels.length) rememberLabels(image, labels)
    if (checkText && !warning?.includes('lettering'))
      warning = warning ? warning + ' Check small lettering too.' : 'Check small lettering in the result. Undo restores the previous photo.'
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
      label:
        warning ??
        (framing
          ? 'Photo reframed. Undo restores the previous view.'
          : merge && doc.layers.length > 1
            ? 'Spatial photo rendered. Undo restores the original layers.'
            : 'Spatial edit applied'),
    }
  } finally {
    output.close()
  }
}
