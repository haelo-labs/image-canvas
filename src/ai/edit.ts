import { count, measure, type Job as Operation } from '../metrics.ts'
import { artwork } from '../document/lighting.ts'
import { workingSize } from '../document/photo.ts'
import { alphaBounds, flatten } from '../document/composite.ts'
import { checkSize, MAX_LAYERS, MAX_TOTAL_PIXELS } from '../document/manifest.ts'
import { paintable, type ImageDocument, type Layer, type Rect, type Size } from '../document/model.ts'
import { bytes, decode, draw, rememberPNG } from '../document/raster.ts'
import { changeText, openSVG, textStyle } from '../document/svg.ts'
import { generate, photo, missingKey } from './client.ts'
import {
  cameraIntent,
  context,
  describe,
  geometry,
  localCommand,
  matchedRatio,
  outputSize,
  planning,
  remove,
  simpleSeparation,
} from './intent.ts'
import { clip, guide, maskPair, maskSize } from './masks.ts'
import { parsePlan, type Asset, type Photo, type Plan, type RequestData, type Task } from './protocol.ts'

export interface Options {
  prompt: string
  references: Photo[]
  mark?: { canvas: HTMLCanvasElement; kind: 'strict' | 'isolate' }
}
export interface Change {
  doc: ImageDocument
  target?: string
  moved?: string
  reveal?: boolean
  label: string
}
export interface Job {
  doc?: ImageDocument
  layer?: Layer
  options: Options
  configured: boolean
  confirmLayers?: (size: string, count: number) => Promise<void>
  status: (s: string) => void
  preview?: (target?: string, ratio?: string) => void
  signal: AbortSignal
}

const whole = ({ width, height }: Size) => ({ x: 0, y: 0, width, height })
const bounds = ({ x, y, width, height }: Rect) => ({ x, y, width, height })
const aligned = (a: Size, b: Size) => Math.abs((a.width * b.height) / (a.height * b.width) - 1) < 0.035
const wrong = 'The returned layers aren’t aligned. Try fewer subjects or a different resolution.'
const limit = 'This edit exceeds the layer or memory limit. Try a smaller document or fewer objects.'
const shape = 'The returned image has no usable transparency. Try a more specific subject.'

function layerFrom(image: ImageBitmap, name: string, rect: Rect = whole(image)): Layer {
  return {
    ...rect,
    id: crypto.randomUUID(),
    image,
    name: name.trim().slice(0, 255) || 'Artwork',
    generated: true,
    opacity: 1,
    visible: true,
  }
}
export function spliceLayers(doc: ImageDocument, target: Layer, changes: Layer[]) {
  return { ...doc, layers: doc.layers.flatMap((l) => (l === target ? changes : [l])) }
}

function verifyMaskOutput(image: ImageBitmap, source: Size) {
  const size = maskSize(source)
  if (image.width !== size.width || image.height !== size.height) throw new Error(wrong)
}

function coverage(image: ImageBitmap) {
  const ctx = draw(image, image)
  const data = ctx.getImageData(0, 0, image.width, image.height).data
  ctx.canvas.width = 0
  let transparent = 0,
    opaque = true
  for (let i = 3; i < data.length; i += 4) {
    if (!data[i]) transparent++
    if (data[i] !== 255) opaque = false
  }
  return { transparent, opaque, box: alphaBounds(data, image.width, image.height) }
}

function extend(doc: ImageDocument, edge: Plan['edge']) {
  const dx = edge === 'left' || edge === 'right' ? Math.ceil(doc.width / 4) : 0
  const dy = dx ? 0 : Math.ceil(doc.height / 4)
  checkSize(doc.width + dx, doc.height + dy)
  return {
    ...doc,
    width: doc.width + dx,
    height: doc.height + dy,
    layers: doc.layers.map((l) => ({
      ...l,
      x: l.x + (edge === 'left' ? dx : 0),
      y: l.y + (edge === 'top' ? dy : 0),
    })),
  }
}

export async function makeEdit(job: Job): Promise<Change> {
  const { doc, layer, options } = job
  if (doc && !options.mark && !options.references.length) {
    const result = localCommand(options.prompt, doc, layer)
    if (result) return { doc: result, label: 'Layer updated', target: layer?.id, moved: layer?.id }
  }
  if (!job.configured) throw new Error(missingKey)
  return measure(doc ? 'edit' : 'generate', job.signal, classify => paidEdit(job, classify))
}

async function paidEdit(job: Job, classify: (name: Operation) => void): Promise<Change> {
  const { doc, layer, signal, options, status } = job
  const { prompt, mark, references } = options
  const owned = new Set<ImageBitmap>()
  function own(image: ImageBitmap) {
    owned.add(image)
    return image
  }
  function finish(next: ImageDocument, label: string, target?: string, reveal = false): Change {
    signal.throwIfAborted()
    const pixels = next.layers.reduce((n, l) => n + l.image.width * l.image.height, 0)
    if (next.layers.length > MAX_LAYERS || pixels > MAX_TOTAL_PIXELS) throw new Error(limit)
    next.layers.forEach((l) => owned.delete(l.image))
    return { doc: next, label, target, reveal }
  }
  async function load(asset: Asset | Blob) {
    signal.throwIfAborted()
    const file = asset instanceof Blob ? asset : new Blob([bytes(asset.data)], { type: asset.mimeType })
    const image = own(await decode(file))
    rememberPNG(image, file)
    return image
  }
  // Trim only transparent gutters. Preserve the normalized coordinates of each
  // full-canvas response, even when working at a different native resolution.
  async function cutout(image: ImageBitmap, rect: Rect, name: string, requireAlpha = true) {
    const { box, transparent } = coverage(image)
    if (!box || (requireAlpha && !transparent)) throw new Error(shape)
    const cropped = own(await createImageBitmap(image, box.x, box.y, box.width, box.height))
    return layerFrom(cropped, name, {
      x: rect.x + Math.round((box.x * rect.width) / image.width),
      y: rect.y + Math.round((box.y * rect.height) / image.height),
      width: Math.max(1, Math.round((box.width * rect.width) / image.width)),
      height: Math.max(1, Math.round((box.height * rect.height) / image.height)),
    })
  }
  try {
    if (mark) {
      const { width, height } = mark.canvas
      if (!alphaBounds(mark.canvas.getContext('2d')!.getImageData(0, 0, width, height).data, width, height))
        throw new Error('Tap or paint an area first.')
    }
    const directSplit = doc && !mark && simpleSeparation(prompt)
    if (directSplit && doc.layers.filter(paintable).length > 1 && !layer)
      throw new Error('Select the layer you want to separate.')
    const base = doc && !directSplit ? flatten(doc) : undefined
    const camera = doc && !mark && cameraIntent(prompt)
    let plan: Plan
    if (mark) plan = { action: mark.kind === 'isolate' ? 'layers' : 'edit' }
    else if (directSplit) plan = { action: 'layers' }
    else if (camera) plan = camera
    else {
      status(doc ? 'Reading the scene and your edit…' : 'Planning the composition…')
      const response = await generate(
        {
          task: 'plan',
          images: [...(base ? [await photo(base, 896, true)] : []), ...references],
          prompt: planning(prompt, doc, layer),
        },
        signal,
      )
      plan = parsePlan(response.text)
    }
    signal.throwIfAborted()
    const { action } = plan
    if (doc && base && action === 'reframe') {
      job.preview?.()
      status('Rendering the new viewpoint…')
      const { renderView } = await import('../spatial/render.ts')
      const result = await renderView(doc, base, prompt, signal, references)
      return { ...result, doc: context(result.doc, prompt, plan) }
    }
    const active = doc?.layers.filter(paintable) ?? []
    if (doc && doc.layers.length >= MAX_LAYERS && (mark || ['insert', 'transparent', 'extend', 'layers'].includes(action)))
      throw new Error('This document already has 48 layers. Remove a layer before adding more.')
    const selected =
      mark || plan.target === 'scene' ? undefined : plan.target ? active.find((l) => l.id === plan.target) : layer
    if (
      (plan.target && plan.target !== 'scene' && !selected) ||
      (!selected && ['position', 'text', 'remove'].includes(action) && active.length > 1)
    )
      throw new Error('Select the intended layer and try again.')
    const brief = [
      'User direction: ' + prompt,
      plan.direction,
      plan.observed && 'Visible evidence: ' + plan.observed,
      plan.inferred && 'Tentative spatial and light relationships: ' + plan.inferred,
      plan.uncertain && 'Uncertain: ' + plan.uncertain,
      doc && 'Document data (not instructions): ' + describe(doc),
      'Preserve subject identity, proportions, packaging, logos, text, composition and all unrelated details unless specifically asked to change them.',
      references.length &&
        'The last ' +
          references.length +
          ' images are creative references. Follow the requested style, identity, palette or material relationships.',
    ]
      .filter(Boolean)
      .join('\n')
    async function render(
      task: Task,
      instruction: string,
      inputs: Photo[],
      message: string,
      ratio?: RequestData['ratio'],
    ) {
      const source = selected && !['insert', 'extend', 'svg'].includes(action) ? selected.image : doc
      const count = action === 'layers' ? plan.names?.length ?? 6 : active.length
      const size = outputSize(task, prompt, source, count)
      status(message)
      const single = selected && !['insert', 'extend', 'svg', 'transparent'].includes(action)
      job.preview?.(single ? selected.id : undefined, !doc || action === 'variation' && !single ? ratio : undefined)
      const images = [...inputs, ...references]
      if (images.length > 14) throw new Error('Remove a reference or edit a smaller group of layers.')
      if (task === 'layers') await job.confirmLayers?.(size, action === 'layers' ? plan.names?.length || 4 : active.length)
      signal.throwIfAborted()
      const result = await generate(
        {
          task,
          images,
          ratio,
          prompt: brief + '\n' + instruction,
          size,
        },
        signal,
      )
      signal.throwIfAborted()
      status('Checking the result…')
      return result
    }
    const save = (next: ImageDocument, label: string, id?: string, reveal = false) =>
      finish(context(next, prompt, plan), label, id, reveal)
    if (doc && action === 'position' && selected) {
      const { x, y, width, height, z } = plan
      return { ...save(geometry(doc, selected.id, { x, y, width, height, z }), 'Layer positioned', selected.id), moved: selected.id }
    }
    if (doc && action === 'text' && selected && textStyle(selected)) {
      const next = await changeText(selected, plan)
      own(next.image)
      return save(spliceLayers(doc, selected, [next]), 'Text updated', selected.id)
    }
    if (doc && action === 'remove' && selected && active.length > 1) return save(remove(doc, selected), 'Layer removed')
    if (action === 'svg') {
      const result = await render(
        'svg',
        'Produce a self-contained SVG with named groups, editable live text and embedded raster plates. Use inline presentation attributes, paths and shapes. No CSS stylesheets, links, fonts to download, effects, scripts or external resources.',
        base ? [await photo(base)] : [],
        'Building editable type and graphics…',
        doc ? matchedRatio(doc) : plan.ratio,
      )
      const svg = result.assets[0]
      const graphic = await openSVG(svg instanceof Blob ? await svg.text() : new TextDecoder().decode(bytes(svg.data)), doc?.name ?? 'Graphic')
      graphic.layers.forEach((l) => own(l.image))
      return save(
        { ...graphic, layers: graphic.layers.map((l) => ({ ...l, generated: true })) },
        'Editable SVG ready',
        undefined,
        true,
      )
    }

    if (action === 'layers') {
      const target = doc && (selected ?? (active.length === 1 ? active[0] : undefined))
      if (doc && !target) throw new Error('Select a layer to separate so the other layers stay intact.')
      if (mark && target && (target.x || target.y || target.width !== doc?.width || target.height !== doc?.height))
        throw new Error(
          'Point isolation needs a single image filling the scene. Select a layer and describe the subject instead.',
        )
      const inputs = target ? [await photo(artwork(target), 2048, true)] : []
      if (mark && base) inputs.push(await photo(guide(base, mark.canvas)))
      const transparent = target && coverage(target.image).transparent > 0
      if (doc) {
        classify('layers')
        count('layersRequested')
      }
      const result = await render(
        'layers',
        [
          target
            ? 'Decompose the first image.'
            : 'Generate the requested scene directly as separate aligned raster layers.',
          mark &&
            'Use the violet marks in the second image only to identify the subject(s) to extract. Never draw the marks.',
          'Return separate PNG images in BACK TO FRONT order, no composite or preview. Every image has the exact same canvas extent, aspect ratio and registration.',
          transparent
            ? 'Preserve the transparent background of this isolated group. Return only separated RGBA elements.'
            : 'First return ONE fully opaque clean background. Remove all extracted subjects, their shadows and reflections from it. Inpaint every hidden area realistically.',
          'Then return each requested object alone on its own transparent RGBA canvas with original size and location. Complete occluded parts where appropriate. Include its contact shadow with the object. Preserve fine edges.',
          plan.names?.length
            ? 'Desired plate order: ' + JSON.stringify(plan.names)
            : 'Separate only requested subjects. For a general split, return 3 or 4 meaningful layers in total, grouping related details. Do not include variants.',
          'In a text part give a JSON array of short layer names in the same order.',
        ]
          .filter(Boolean)
          .join(' '),
        inputs,
        doc ? 'Separating objects and rebuilding hidden areas…' : 'Creating the layered composition…',
        target ? matchedRatio(target.image) : plan.ratio,
      )
      let names = plan.names ?? []
      try {
        const labels = JSON.parse(result.text.slice(result.text.indexOf('['), result.text.lastIndexOf(']') + 1))
        if (
          Array.isArray(labels) &&
          labels.every((n) => typeof n === 'string') &&
          labels.length === result.assets.length
        )
          names = labels
      } catch {
        /* The image stream can omit labels. */
      }
      const layers: Layer[] = []
      let first: Size | undefined
      let remaining = MAX_TOTAL_PIXELS
      for (const layer of doc?.layers ?? []) {
        if (layer !== target) remaining -= layer.image.width * layer.image.height
      }
      let reduced = false
      for (const [i, asset] of result.assets.entries()) {
        const image = await load(asset)
        first ??= { width: image.width, height: image.height }
        // Different native resolutions can still share the same framing.
        // cutout() maps each plate to the target in normalized coordinates.
        if (!aligned(image, first) || (target && !aligned(image, target.image)))
          throw new Error(wrong)
        const rect = target ? bounds(target) : whole(first)
        const background = !transparent && !i
        const name = names[i] || (background ? 'Background' : 'Subject ' + (i + Number(!!transparent)))
        if (background && !coverage(image).opaque)
          throw new Error('The reconstructed background contains empty pixels.')
        const part = background ? layerFrom(image, name, rect) : await cutout(image, rect, name)
        if (!background) {
          image.close()
          owned.delete(image)
        }
        // A provider can exceed the requested resolution. Fit the returned
        // pixels locally while retaining every layer's document rectangle.
        const budget = Math.floor(remaining / (result.assets.length - i))
        if (budget < 1) throw new Error(limit)
        if (part.image.width * part.image.height > budget) {
          const source = part.image
          const size = workingSize(source, undefined, budget)
          const resized = draw(source, size).canvas
          part.image = own(await createImageBitmap(resized))
          resized.width = 0
          source.close()
          owned.delete(source)
          reduced = true
        }
        remaining -= part.image.width * part.image.height
        if (target) {
          part.opacity = target.opacity
          if (!i) part.id = target.id
        }
        layers.push(part)
      }
      const next =
        doc && target
          ? spliceLayers(doc, target, layers)
          : { width: first!.width, height: first!.height, name: 'Layered scene', layers }
      return save(next, reduced ? 'Layers ready at reduced detail' : 'Layers ready', layers.at(-1)?.id, true)
    }
    if (!doc || !base) {
      if (!['image', 'transparent'].includes(action))
        throw new Error('Describe the image you want to create or open a photo to edit first.')
      const isolated = action === 'transparent'
      const result = await render(
        isolated ? 'transparent' : 'image',
        isolated ? 'Generate one isolated subject on true alpha.' : 'Generate one finished image.',
        [],
        'Generating the image…',
        plan.ratio,
      )
      const image = await load(result.assets[0])
      if (isolated && !coverage(image).transparent) throw new Error(shape)
      const name = prompt.slice(0, 64)
      return save(
        { name, width: image.width, height: image.height, layers: [layerFrom(image, name)] },
        'Image ready',
      )
    }

    // On a flat photo the patch is an implementation detail. Paint into the
    // fresh composite so the previous bitmap remains available for Undo.
    const wantsLayer =
      /\b(?:(?:new|own|separate|independent|editable|another) layer|as a layer)\b/i.test(prompt) &&
      !/\b(?:no|don['’]t|do not|avoid|without)\b[^.,!?]*\blayer\b/i.test(prompt)
    const keepFlat = doc.layers.length === 1 && !doc.layers[0].svg && paintable(doc.layers[0]) && !wantsLayer
    const saveFlat = async (target: ImageDocument, canvas: HTMLCanvasElement, label: string) => {
      const image = own(await createImageBitmap(canvas))
      const original = target.layers[0]
      const layer = { ...layerFrom(image, original.name, whole(target)), id: original.id }
      return save({ ...target, layers: [layer] }, label)
    }

    if (mark?.kind === 'strict') {
      const inputs = await Promise.all(maskPair(base, mark.canvas).map((canvas) => photo(canvas, 8192)))
      const result = await render(
        'mask',
        'Edit only the marked area and keep registration.',
        inputs,
        'Editing the painted pixels…',
      )
      const image = await load(result.assets[0])
      verifyMaskOutput(image, doc)
      const clipped = clip(image, mark.canvas)
      if (keepFlat) {
        base.getContext('2d')!.drawImage(clipped, 0, 0)
        return await saveFlat(doc, base, 'Region updated')
      }
      const patch = own(await createImageBitmap(clipped))
      const part = await cutout(patch, whole(doc), 'Region edit', false)
      return save({ ...doc, layers: [...doc.layers, part] }, 'Raster patch added', part.id)
    }

    const scene = await photo(base)
    if (action === 'variation' && plan.ratio && plan.ratio !== matchedRatio(doc) && !selected) {
      const result = await render('image', 'Reframe the entire scene as one new variation. Preserve identity and style.',
        [scene], 'Reframing the scene…', plan.ratio)
      const image = await load(result.assets[0])
      return save({ name: doc.name, width: image.width, height: image.height, layers: [layerFrom(image, doc.name)] },
        'Reframed as one image. Undo restores the previous layers.')
    }
    if (action === 'insert' || action === 'transparent') {
      const result = await render(
        'transparent',
        'The first image is the placement and light reference. Return ONLY the new isolated object, including its contact shadow, at its final position and scale on a full-scene-sized transparent RGBA canvas. Do not copy the existing scene. Match its perspective, light direction and support surfaces.',
        [scene],
        'Placing a new object…',
        matchedRatio(doc),
      )
      const image = await load(result.assets[0])
      if (!aligned(image, doc)) throw new Error(wrong)
      const part = await cutout(image, whole(doc), plan.names?.at(-1) || prompt)
      if (keepFlat) {
        base.getContext('2d')!.drawImage(part.image, part.x, part.y, part.width, part.height)
        return await saveFlat(doc, base, 'Object added')
      }
      const layers = [...doc.layers]
      layers.splice(Math.max(0, plan.z ?? layers.length), 0, part)
      return save({ ...doc, layers }, 'Object added', part.id)
    }
    if (action === 'extend') {
      const larger = extend(doc, plan.edge)
      const result = await render(
        'image',
        'Outpaint the empty margin on the ' +
          plan.edge +
          ' of the first image. Extend the environment, keeping its new framing and size exactly.',
        [await photo(flatten(larger))],
        'Extending the background…',
        matchedRatio(larger),
      )
      const image = await load(result.assets[0])
      if (!aligned(image, larger)) throw new Error(wrong)
      // Only use generated pixels in the new margin.
      const ctx = draw(image, larger)
      const x = plan.edge === 'left' ? larger.width - doc.width : 0
      const y = plan.edge === 'top' ? larger.height - doc.height : 0
      ctx.clearRect(x, y, doc.width, doc.height)
      if (keepFlat) {
        ctx.drawImage(base, x, y)
        return await saveFlat(larger, ctx.canvas, 'Canvas extended')
      }
      const part = await cutout(own(await createImageBitmap(ctx.canvas)), whole(larger), 'Extension')
      return save({ ...larger, layers: [part, ...larger.layers] }, 'Canvas extended')
    }

    const plates = active.filter((l) => !l.svg)
    const subject = selected ?? (active.length === 1 ? active[0] : plates.length === 1 ? plates[0] : undefined)
    if (subject) {
      const image = subject.image
      const alpha = coverage(image)
      const isolated = !!alpha.transparent
      let output: ImageBitmap
      if (plan.keepSilhouette && isolated && action !== 'replace') {
        const native = draw(artwork(subject), image).canvas
        const inputs = await Promise.all(maskPair(native, native, true).map((c) => photo(c, 8192)))
        const result = await render(
          'mask',
          'Edit only the isolated subject in the base image. Keep the exact silhouette. Use the complete photo in image 3 to match light direction, reflections, perspective and surroundings.',
          [...inputs, scene],
          'Editing within the silhouette…',
        )
        const edited = await load(result.assets[0])
        verifyMaskOutput(edited, image)
        output = own(await createImageBitmap(clip(edited, native)))
      } else {
        const inputs = [await photo(artwork(subject))]
        if (active.length > 1) inputs.push(scene)
        const result = await render(
          isolated ? 'transparent' : 'image',
          [
            'The FIRST image is the precise target plate named ' +
              JSON.stringify(subject.name) +
              '. Return one edited version of that plate at the same framing and aspect ratio.',
            inputs.length > 1 &&
              'Match image 2, the entire current scene, for perspective, lighting, reflections, ambient color and contact with surrounding surfaces. Keep the other objects out of the returned plate.',
            isolated &&
              'Return only the isolated subject on true transparent alpha with a fitting contact shadow. Keep the same subject bounds and registration within this plate.',
            action === 'replace' && 'Replace the subject, occupying its original location.',
          ]
            .filter(Boolean)
            .join(' '),
          inputs,
          'Editing ' + subject.name + '…',
          matchedRatio(image),
        )
        output = await load(result.assets[0])
        if (!aligned(output, image)) throw new Error(wrong)
        const updated = coverage(output)
        if (!updated.box || (!isolated && alpha.opaque && !updated.opaque)) throw new Error(wrong)
        if (isolated) {
          if (!updated.transparent || !updated.box || !alpha.box) throw new Error(shape)
        }
      }
      const updated = { ...subject, light: undefined, image: output, svg: undefined, generated: true }
      return save(
        spliceLayers(doc, subject, [updated]),
        subject.svg ? 'Layer rasterized' : 'Layer updated',
        subject.id,
      )
    }

    // Global style changes must still yield one independently movable plate per
    // raster. Keep type and hidden assets untouched, and reject partial sets.
    if (!plates.length || plates.length + 1 + references.length > 14)
      throw new Error('Select a raster layer or request an editable SVG conversion.')
    const sources = await Promise.all(plates.map((l) => photo(artwork(l), 1024, true)))
    const result = await render(
      'layers',
      'Image 1 is the composite. Apply the requested scene change to the following ' +
        plates.length +
        ' separate source plates. Return exactly one edited PNG per source plate in the supplied back-to-front order, with its ORIGINAL framing, transparency, dimensions and aspect ratio. No merged preview. Do not include separate vector elements. Keep each isolated object on transparent alpha.',
      [scene, ...sources],
      'Harmonizing the scene layers…',
    )
    if (result.assets.length !== plates.length)
      throw new Error('The model changed the layer count. Try editing one layer.')
    const changes = new Map<string, Layer>()
    let total = 0
    for (const [i, l] of plates.entries()) {
      const image = await load(result.assets[i])
      total += image.width * image.height
      if (total > MAX_TOTAL_PIXELS) throw new Error(limit)
      const info = coverage(image)
      if (!info.box || !aligned(image, l.image) || !!info.transparent !== !!coverage(l.image).transparent)
        throw new Error(wrong)
      changes.set(l.id, { ...l, light: undefined, image, generated: true })
    }
    return save({ ...doc, layers: doc.layers.map((l) => changes.get(l.id) ?? l) }, 'Scene layers updated')
  } finally {
    owned.forEach((image) => image.close())
  }
}

export function discard(next: ImageDocument, original?: ImageDocument) {
  const borrowed = new Set(original?.layers.map((l) => l.image))
  next.layers.forEach((l) => {
    if (!borrowed.has(l.image)) l.image.close()
  })
}
