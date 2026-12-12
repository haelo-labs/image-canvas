import { flatten, texture, type Texture } from '../document/composite.ts'
import type { ImageDocument, Point } from '../document/model.ts'
import { clamp, cssMatrix, layout, type Camera } from './camera.ts'
import { pick, previewIndex, type HitPlane, type Move } from './selection.ts'

function makePlane(texture: Texture, index: number) {
  const element = document.createElement('div')
  element.className = 'plane'
  element.style.width = texture.width + 'px'
  element.style.height = texture.height + 'px'
  element.appendChild(texture.canvas)
  const frame = document.createElement('div')
  frame.className = 'frame'
  element.appendChild(frame)
  return { texture, element, frame, slot: index, target: index }
}

export function prepare(doc: ImageDocument) {
  const textures = doc.layers.map(layer => texture(layer, doc)).filter(t => t !== null)
  if (!textures.length) throw new Error('No visible pixels inside this document.')
  return { textures, flat: flatten(doc) }
}

export function createRenderer(host: HTMLDivElement, initial: ImageDocument, assets: ReturnType<typeof prepare>) {
  const flat = assets.flat
  flat.className = 'flat'
  let planes = assets.textures.map(makePlane)
  const outline = document.createElement('div')
  const container = document.createElement('div')
  container.className = 'spatial'
  container.append(...planes.map(p => p.element), outline)
  host.replaceChildren(flat, container)
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  let hits: HitPlane[] = []
  let previous = 0

  const viewport = () => ({ width: host.clientWidth, height: host.clientHeight })
  const view = (camera: Camera) => layout(initial, viewport(), camera, planes.length)
  function reorder(doc: ImageDocument) {
    planes = doc.layers.flatMap(layer => planes.filter(p => p.texture.layer.id === layer.id))
    flatten(doc, flat)
  }

  function draw(camera: Camera, selected: string | null, move: Move | null, pointer: Point | null) {
    const time = performance.now()
    const blend = reduced.matches ? 1 : 1 - Math.exp(-Math.min(32, time - previous) / 55)
    previous = time
    const { plane, scale } = view(camera)
    const expanded = camera.open > 0
    container.hidden = !expanded
    flat.hidden = expanded
    if (!expanded) {
      flat.style.transform = cssMatrix(plane(0), { ...initial, x: 0, y: 0 })
      hits = []
      planes.forEach((p, index) => { p.slot = index })
      host.style.cursor = planes.length > 1 || camera.zoom > 1 ? 'grab' : 'default'
      return false
    }

    let animating = false
    const order = planes.map((p, index) => {
      p.target = previewIndex(index, move)
      if (move?.from === index || Math.abs(p.target - p.slot) < 0.001) p.slot = p.target
      else {
        p.slot += (p.target - p.slot) * blend
        animating = true
      }
      return p
    }).sort((a, b) => a.slot - b.slot)
    const strength = clamp(camera.open * 4, 0, 1)
    hits = order.map(({ texture, slot }) => {
      // Move the near clipping plane continuously, one layer at a time.
      const nearest = order.length - 1 + 2 * Math.min(camera.travel, 0)
      const passed = clamp(slot - nearest, 0, 1)
      const opacity = 1 - passed * strength
      return { texture, opacity, projection: plane(slot) }
    })
    const hover = pointer && !move ? pick(hits, pointer)?.id : null
    host.style.cursor = move ? 'grabbing' : hover && hover !== selected ? 'pointer' : 'grab'
    outline.hidden = true
    order.forEach(({ element, texture, frame }, i) => {
      const { opacity, projection } = hits[i]
      const active = texture.layer.id === selected
      const over = texture.layer.id === hover
      const transform = cssMatrix(projection, texture)
      const line = (over || active ? 1.85 : 1.25) / scale
      const radius = Math.min(15 / scale, texture.width * 0.2, texture.height * 0.2) * strength
      const pad = (Math.min(texture.width, texture.height) < initial.height / 2 ? 5 : 0) * strength / scale
      element.style.transform = transform
      element.style.zIndex = String(i)
      element.style.opacity = String(opacity)
      texture.canvas.style.opacity = String(texture.layer.opacity)
      texture.canvas.style.borderRadius = Math.max(0, radius - pad) + 'px'
      const target = active ? outline : frame
      frame.hidden = active
      if (active) {
        outline.hidden = false
        outline.className = 'selection'
        outline.style.width = texture.width + 'px'
        outline.style.height = texture.height + 'px'
        outline.style.zIndex = String(order.length)
        outline.style.transform = transform
      }
      target.style.setProperty('--pad', pad + 'px')
      target.style.setProperty('--radius', radius + 'px')
      target.style.setProperty('--line', line + 'px')
      target.style.opacity = String(strength * (active ? Math.max(0.35, opacity) : over ? 1 : 0.72))
      target.classList.toggle('over', over)
    })
    return animating
  }
  return {
    draw, reorder, view, viewport,
    get layers() { return planes.map(p => p.texture.layer) },
    hit: (p: Point) => pick(hits, p),
    destroy: () => host.replaceChildren(),
  }
}
export type Renderer = ReturnType<typeof createRenderer>
