import type { CanvasHistory } from '../canvas/interactions.ts'
import type { Photo } from '../ai/protocol.ts'
import { markSample, prepared } from '../spatial/cache.ts'
import type { ImageDocument, Layer } from './model.ts'
import type { Attach, Read } from './recovery.ts'
import type { OriginalPhoto } from './photo.ts'
import { checkSize, MAX_LAYERS, MAX_TOTAL_PIXELS } from './manifest.ts'
import { draw, png, decode, asURL, bytes, rememberPNG } from './raster.ts'
import { originalOptics, rememberOptics, type Optics } from './optics.ts'
import { sourcePNG } from './export.ts'
import { safeSource } from './svg.ts'

export type Draft = { prompt: string; refs: Photo[] }
export type Workspace = {
  document: ImageDocument
  original?: OriginalPhoto
  generated: boolean
  edited?: boolean
  blank: boolean
  history: CanvasHistory
  draft: Draft
  mark?: { canvas: HTMLCanvasElement; kind: 'strict' | 'isolate' }
  brush: { radius: number; erase: boolean }
}

type Snapshot = {
  version: 1
  current: ImageDocument<string>
  original?: { id: string; name: string; type: string; width: number; height: number; optics?: Optics }
  generated: boolean
  edited?: boolean
  blank: boolean
  sample: boolean
  history: Omit<CanvasHistory, 'original' | 'past' | 'future'> & {
    original: ImageDocument<string>
    past: ImageDocument<string>[]
    future: ImageDocument<string>[]
  }
  prompt: string
  refs: { id: string; mimeType: Photo['mimeType'] }[]
  mark?: { id: string; kind: 'strict' | 'isolate' }
  brush: Workspace['brush']
}

// Write only editor data. Never serialize React state, a form, a connection,
// a pending action or any request/response object.
export function encodeWorkspace(work: Workspace, attach: Attach, redact = (value: string) => value) {
  function encode(doc: ImageDocument): ImageDocument<string> {
    return {
      name: redact(doc.name), width: doc.width, height: doc.height, context: doc.context?.map(redact),
      layers: doc.layers.map(layer => {
        const { id, name, x, y, width, height, opacity, visible, svg, generated, light, shadow } = layer
        return { id, name: redact(name), x, y, width, height, opacity, visible, svg, generated, light, shadow,
          image: attach(layer.image, () => sourcePNG({ ...layer, light: undefined })) }
      }),
    }
  }
  const { original, history, draft, mark, brush } = work
  const snapshot: Snapshot = {
    version: 1, current: encode(work.document), generated: work.generated, edited: work.edited,
    blank: work.blank, sample: prepared(history.original),
    original: original && {
      id: attach(original.file, async () => original.file), name: redact(original.file.name), type: original.file.type,
      width: original.width, height: original.height, optics: originalOptics(history.original),
    },
    history: {
      original: encode(history.original), past: history.past.map(encode), future: history.future.map(encode),
      selected: history.selected, camera: history.camera,
    },
    prompt: redact(draft.prompt),
    refs: draft.refs.map(ref => ({ mimeType: ref.mimeType, id: attach(ref, async () => new Blob([bytes(ref.data)])) })),
    mark: mark && { kind: mark.kind, id: attach(mark, () => png(mark.canvas)) },
    brush: { radius: brush.radius, erase: brush.erase },
  }
  return JSON.stringify(snapshot)
}

export async function decodeWorkspace(text: string, read: Read): Promise<Workspace> {
  const snapshot: Snapshot = JSON.parse(text)
  const { history, mark, original } = snapshot
  if (snapshot.version !== 1 || history.past.length > 20 || history.future.length > 20)
    throw new Error('Unsupported recovery format')
  const images = new Map<string, ImageBitmap>()
  async function restore(doc: ImageDocument<string>): Promise<ImageDocument> {
    checkSize(doc.width, doc.height)
    if (!doc.layers.length || doc.layers.length > MAX_LAYERS) throw new Error('Invalid layer count')
    const layers: Layer[] = []
    let pixels = 0
    for (const layer of doc.layers) {
      let image = images.get(layer.image)
      if (!image) {
        image = await read(layer.image, async data => {
          const blob = data.slice(0, undefined, 'image/png')
          const bitmap = await decode(blob, true)
          rememberPNG(bitmap, blob)
          return bitmap
        })
        images.set(layer.image, image)
      }
      pixels += image.width * image.height
      if (pixels > MAX_TOTAL_PIXELS) throw new Error('Invalid layer size')
      const svg = layer.svg && safeSource(layer.svg, image.width, image.height)
      layers.push({ ...layer, image, svg })
    }
    return { ...doc, layers }
  }
  async function stack(docs: ImageDocument<string>[]) {
    const restored: ImageDocument[] = []
    for (const doc of docs) restored.push(await restore(doc))
    return restored
  }
  try {
    const base = await restore(history.original)
    if (snapshot.sample) markSample(base)
    if (original) rememberOptics(base.layers[0].image, original, original.optics)
    const document = await restore(snapshot.current)
    const refs: Photo[] = []
    for (const { id, mimeType } of snapshot.refs) {
      refs.push(await read(id, async blob => {
        const url = await asURL(blob)
        return { mimeType, data: url.slice(url.indexOf(',') + 1) }
      }))
    }
    let mask: Workspace['mark']
    if (mark) {
      mask = await read(mark.id, async blob => {
        const image = await decode(blob, true)
        try { return { kind: mark.kind, canvas: draw(image, document).canvas } }
        finally { image.close() }
      })
    }
    return {
      document, generated: snapshot.generated, edited: snapshot.edited, blank: snapshot.blank,
      original: original && { width: original.width, height: original.height,
        file: await read(original.id, async blob => new File([blob], original.name, { type: original.type })) },
      draft: { prompt: snapshot.prompt, refs }, mark: mask, brush: snapshot.brush,
      history: { original: base, past: await stack(history.past), future: await stack(history.future),
        camera: history.camera, selected: history.selected },
    }
  } catch (error) {
    images.forEach(image => image.close())
    throw error
  }
}
