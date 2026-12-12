import { artwork } from './lighting.ts'
import { strToU8, zipSync } from 'fflate'
import { paint } from './shadow.ts'
import { flatten, surface } from './composite.ts'
import type { ImageDocument, Layer } from './model.ts'
import { asURL, draw, png, providerPNG } from './raster.ts'
import { sanitizeSVG } from './svg.ts'
import { parseManifest } from './manifest.ts'

export function download(blob: Blob, name: string) {
  const link = document.createElement('a')
  link.download = name.replace(/[/\\:*?"<>|]/g, '-')
  link.href = URL.createObjectURL(blob)
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
}

export async function sourcePNG(layer: Layer) {
  const rendered = artwork(layer)
  if (rendered instanceof HTMLCanvasElement) return png(rendered)
  const original = providerPNG(layer.image)
  if (original) return original
  return png(draw(layer.image, layer.image).canvas)
}

export async function archive(doc: ImageDocument) {
  const files: Record<string, Uint8Array> = {}
  const layers = []
  let total = 0
  for (const [i, layer] of doc.layers.entries()) {
    const { id, name, visible, opacity, width, height, x, y, image, svg, generated } = layer
    const file = 'layers/' + i + '.png'
    files[file] = new Uint8Array(await (await sourcePNG({ ...layer, light: undefined })).arrayBuffer())
    if (svg) files[file + '.svg'] = strToU8(svg)
    total += files[file].length + (files[file + '.svg']?.length ?? 0)
    if (total > 99 * 1024 * 1024) throw new Error('This archive would exceed 100 MB. Export individual layers.')
    layers.push({
      id,
      name,
      visible,
      opacity,
      width,
      height,
      x,
      y,
      file,
      generated,
      svg: !!svg,
      light: layer.light,
      shadow: layer.shadow,
      sourceWidth: image.width,
      sourceHeight: image.height,
    })
  }
  const manifest = JSON.stringify({ version: 1, width: doc.width, height: doc.height, name: doc.name, layers })
  parseManifest(manifest)
  files['manifest.json'] = strToU8(manifest)
  const data = zipSync(files, { level: 0 })
  if (data.length > 100 * 1024 * 1024) throw new Error('This archive would exceed 100 MB. Export individual layers.')
  return new Blob([data as Uint8Array<ArrayBuffer>], { type: 'application/zip' })
}

export async function svgExport(doc: ImageDocument) {
  const ns = 'http://www.w3.org/2000/svg'
  const root = document.implementation.createDocument(ns, 'svg').documentElement
  root.setAttribute('width', String(doc.width))
  root.setAttribute('height', String(doc.height))
  root.setAttribute('viewBox', '0 0 ' + doc.width + ' ' + doc.height)
  for (const [i, l] of doc.layers.entries()) {
    if (!l.visible || !l.opacity) continue
    if (l.shadow) {
      const ctx = surface(doc.width, doc.height)
      paint(ctx, l, doc, true)
      const shadow = document.createElementNS(ns, 'image')
      shadow.setAttribute('href', await asURL(await png(ctx.canvas)))
      shadow.setAttribute('width', String(doc.width))
      shadow.setAttribute('height', String(doc.height))
      shadow.setAttribute('data-name', l.name + ' shadow')
      root.append(shadow)
      ctx.canvas.width = 0
    }
    const el = l.svg ? sanitizeSVG(l.svg) : document.createElementNS(ns, 'image')
    if (!l.svg) el.setAttribute('href', await asURL(await sourcePNG(l)))
    for (const node of [el, ...el.querySelectorAll('*')]) {
      if (node.id) node.id = 'layer' + i + '-' + node.id
      for (const attr of Array.from(node.attributes)) {
        if (attr.value.startsWith('url(#')) attr.value = attr.value.replace('url(#', 'url(#layer' + i + '-')
      }
    }
    for (const key of ['x', 'y', 'width', 'height'] as const) el.setAttribute(key, String(l[key]))
    el.setAttribute('data-name', l.name)
    el.setAttribute('preserveAspectRatio', 'none')
    const group = document.createElementNS(ns, 'g')
    group.setAttribute('opacity', String(l.opacity))
    if (l.generated) group.setAttribute('data-source', 'AI-assisted')
    group.append(el)
    root.append(group)
  }
  return new Blob([new XMLSerializer().serializeToString(root)], { type: 'image/svg+xml' })
}

export async function exportFile(doc: ImageDocument, format: string, selected?: Layer, signal?: AbortSignal) {
  function deliver(blob: Blob, name: string) {
    signal?.throwIfAborted()
    download(blob, name)
  }
  switch (format) {
    case 'zip':
      return deliver(await archive(doc), doc.name + '.zip')
    case 'svg':
      return deliver(await svgExport(doc), doc.name + '.svg')
    case 'layer':
      if (selected) return deliver(await sourcePNG(selected), selected.name + '.png')
      return
    default: {
      const l = doc.layers[0]
      const original =
        doc.layers.length === 1 &&
        !l.x &&
        !l.y &&
        !l.light &&
        !l.shadow &&
        l.opacity === 1 &&
        l.visible &&
        l.width === doc.width &&
        l.height === doc.height &&
        l.image.width === l.width &&
        l.image.height === l.height &&
        providerPNG(l.image)
      return deliver(original || (await png(flatten(doc))), doc.name + '.png')
    }
  }
}
