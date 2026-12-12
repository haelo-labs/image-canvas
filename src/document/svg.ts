import { alphaBounds, surface } from './composite.ts'
import { checkSize, MAX_LAYERS, MAX_TOTAL_PIXELS } from './manifest.ts'
import { bytes, dimensions } from './raster.ts'
import type { ImageDocument, Layer, Rect } from './model.ts'

const NS = 'http://www.w3.org/2000/svg'
const elements = new Set(
  'svg g path rect circle ellipse line polyline polygon text tspan image defs linearGradient radialGradient stop clipPath title desc'.split(
    ' ',
  ),
)
const styles = new Set(
  'fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-opacity opacity font-family font-weight font-style font-size letter-spacing text-anchor dominant-baseline text-decoration stop-color stop-opacity clip-path clip-rule'.split(
    ' ',
  ),
)
const attributes = new Set(
  'id x y dx dy x1 x2 y1 y2 cx cy r rx ry fx fy width height d points viewBox preserveAspectRatio transform gradientTransform gradientUnits offset rotate textLength lengthAdjust aria-label data-name'.split(
    ' ',
  ),
)
const xml = (node: Element) => new XMLSerializer().serializeToString(node)
const parse = (s: string) => new DOMParser().parseFromString(s, 'image/svg+xml').documentElement
const unsafe = () =>
  new Error('Unsupported or unsafe SVG. Use static shapes, live text and embedded PNG, JPEG or WebP images.')

// Never attach input markup to the live DOM. Rebuild a closed, static subset in
// a separate XML document, including the SVGs read from our own archives.
export function sanitizeSVG(source: string) {
  if (source.length > 64 * 1024 * 1024 || /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source)) throw unsafe()
  const root = parse(source)
  if (root.localName !== 'svg') throw unsafe()
  const clean = document.implementation.createDocument(NS, 'svg')
  let count = 0,
    pixels = 0
  function visit(el: Element, depth: number): Element {
    const tag = el.localName
    if (++count > 5000 || depth > 32 || !elements.has(tag) || (el.namespaceURI && el.namespaceURI !== NS))
      throw unsafe()
    const out = clean.createElementNS(NS, tag)
    function add(name: string, value: string) {
      if (!styles.has(name) && !attributes.has(name)) return
      if (value.length > 500000 || /[\\;{}@]|\/\*|[\u0000-\u0008]/.test(value)) throw unsafe()
      if (/(url|image|var|attr|paint|src)\s*\(/i.test(value) && !/^url\(#[\w.-]+\)$/.test(value)) throw unsafe()
      out.setAttribute(name, value)
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.localName,
        value = attr.value.trim()
      if (/^on/i.test(name)) throw unsafe()
      if (name === 'href') {
        if (tag !== 'image' || !/^data:image\/(png|jpeg|webp);base64,/i.test(value)) throw unsafe()
        const data = bytes(value.slice(value.indexOf(',') + 1))
        const size = dimensions(data)
        checkSize(size.width, size.height)
        pixels += size.width * size.height
        if (pixels > MAX_TOTAL_PIXELS) throw unsafe()
        out.setAttribute('href', value)
      } else if (name === 'style') {
        for (const field of value.split(';')) {
          const key = field.split(':')[0].trim()
          if (styles.has(key)) add(key, field.slice(field.indexOf(':') + 1).trim())
        }
      } else add(name, value)
    }
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 1) out.append(visit(child as Element, depth + 1))
      else if (['text', 'tspan', 'desc', 'title'].includes(tag))
        out.append(clean.createTextNode(child.textContent ?? ''))
    }
    return out
  }
  return visit(root, 0)
}

function frame(root: Element, box: Rect) {
  root.setAttribute('width', String(box.width))
  root.setAttribute('height', String(box.height))
  root.setAttribute('viewBox', [box.x, box.y, box.width, box.height].join(' '))
  root.setAttribute('preserveAspectRatio', 'none')
}

async function render(root: Element, width: number, height: number) {
  checkSize(width, height)
  const url = URL.createObjectURL(new Blob([xml(root)], { type: 'image/svg+xml' }))
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const ctx = surface(width, height)
    ctx.drawImage(img, 0, 0, width, height)
    return ctx
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function rasterize(root: Element, box: Rect) {
  frame(root, box)
  const ctx = await render(root, box.width, box.height)
  const crop = alphaBounds(ctx.getImageData(0, 0, box.width, box.height).data, box.width, box.height)
  if (!crop) return
  const area = { ...crop, x: box.x + crop.x, y: box.y + crop.y }
  const image = await createImageBitmap(ctx.canvas, crop.x, crop.y, crop.width, crop.height)
  ctx.canvas.width = 0
  frame(root, area)
  return { ...area, image, svg: xml(root) }
}

export async function openSVG(source: string, name: string): Promise<ImageDocument> {
  const root = sanitizeSVG(source)
  const view = root.getAttribute('viewBox')?.trim().split(/[ ,]+/).map(Number)
  const length = (key: string, fallback?: number) => {
    const s = root.getAttribute(key)
    return Math.round(s && !s.endsWith('%') ? Number(s.replace(/px$/, '')) : (fallback ?? 0))
  }
  const width = length('width', view?.[2]),
    height = length('height', view?.[3])
  checkSize(width, height)
  if (view && (view.length !== 4 || !view.every(Number.isFinite) || view[2] <= 0 || view[3] <= 0)) throw unsafe()
  const defs = Array.from(root.querySelectorAll('defs'))
  const parts = Array.from(
    root.querySelectorAll('path,rect,circle,ellipse,polygon,polyline,line,text,image'),
  ).filter((node) => !node.closest('defs,clipPath'))
  if (!parts.length || parts.length > MAX_LAYERS || width * height * parts.length > 160_000_000)
    throw new Error('Simplify the SVG to 1–48 visible elements at a smaller resolution.')
  const layers: Layer[] = []
  let pixels = 0,
    chars = 0
  try {
    for (const part of parts) {
      const wrapper = root.cloneNode(false) as Element
      let node = part.cloneNode(true)
      for (let parent = part.parentElement; parent && parent !== root; parent = parent.parentElement) {
        const group = parent.cloneNode(false)
        group.appendChild(node)
        node = group
      }
      if (view) {
        const transform = root.ownerDocument.createElementNS(NS, 'g')
        transform.setAttribute(
          'transform',
          'scale(' + width / view[2] + ' ' + height / view[3] + ') translate(' + -view[0] + ' ' + -view[1] + ')',
        )
        transform.append(node)
        node = transform
      }
      wrapper.append(...defs.map((d) => d.cloneNode(true)), node)
      const data = await rasterize(wrapper, { x: 0, y: 0, width, height })
      if (!data) continue
      const label =
        part.getAttribute('data-name') ||
        part.getAttribute('aria-label') ||
        part.textContent?.trim() ||
        part.closest('[id]')?.id ||
        part.localName + ' ' + (layers.length + 1)
      layers.push({ ...data, name: label.slice(0, 255), id: crypto.randomUUID(), visible: true, opacity: 1 })
      chars += data.svg.length
      pixels += data.width * data.height
      if (pixels > MAX_TOTAL_PIXELS || chars > 64 * 1024 * 1024) throw unsafe()
    }
    if (!layers.length) throw unsafe()
    return { width, height, name, layers }
  } catch (error) {
    layers.forEach((l) => l.image.close())
    throw error
  }
}

export function textStyle(layer?: Layer) {
  if (!layer?.svg || !layer.svg.includes('<text')) return
  const text = parse(layer.svg).querySelector('text')
  if (!text) return
  const get = (key: string) => text.closest('[' + key + ']')?.getAttribute(key)
  return {
    content: text.textContent ?? '',
    font: get('font-family') || 'sans-serif',
    color: get('fill') || '#000000',
  }
}

export async function changeText(layer: Layer, values: { content?: string; font?: string; color?: string }) {
  if (!layer.svg) throw unsafe()
  const root = sanitizeSVG(layer.svg)
  const text = root.querySelector('text')
  if (!text) throw unsafe()
  if (values.content !== undefined && values.content !== text.textContent) text.textContent = values.content
  for (const item of [text, ...text.querySelectorAll('tspan')]) {
    if (values.font && /^[\p{L}\p{N} '"_.,-]{1,120}$/u.test(values.font))
      item.setAttribute('font-family', values.font)
    if (values.color && /^(#[\da-f]{3,8}|[a-z]{1,24})$/i.test(values.color)) item.setAttribute('fill', values.color)
  }
  const [x, y, w, h] = root.getAttribute('viewBox')!.split(/[, ]+/).map(Number)
  const dx = Math.min(Math.floor((8192 - w) / 2), Math.max(w, 512)),
    dy = Math.min(Math.floor((8192 - h) / 2), h)
  const result = await rasterize(root, { x: x - dx, y: y - dy, width: w + dx * 2, height: h + dy * 2 })
  if (!result) throw new Error('The text would be empty.')
  return {
    ...layer,
    ...result,
    name: values.content?.trim().slice(0, 255) || layer.name,
    x: Math.round(layer.x + ((result.x - x) * layer.width) / w),
    y: Math.round(layer.y + ((result.y - y) * layer.height) / h),
    width: Math.max(1, Math.round((result.width * layer.width) / w)),
    height: Math.max(1, Math.round((result.height * layer.height) / h)),
  }
}

export function safeSource(source: string, width: number, height: number) {
  const root = sanitizeSVG(source)
  const box = root.getAttribute('viewBox')?.split(/[, ]+/).map(Number)
  if (!box || box.length !== 4 || !box.every(Number.isSafeInteger) || box[2] !== width || box[3] !== height)
    throw unsafe()
  return xml(root)
}
