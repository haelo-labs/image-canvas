import { projection as shadowProjection } from '../document/shadow.ts'
import { flatten, shiftedTexture, sourceCrop, texture, type Texture } from '../document/composite.ts'
import type { ImageDocument, Layer, Point, Rect, Size } from '../document/model.ts'
import { clamp, cssMatrix, layout, project, type Camera } from './camera.ts'
import { canMove, hitsAt, pick, previewIndex, type HitPlane, type Move } from './selection.ts'
import { contentBounds, handles, resizeCursor, type Handle } from './resize.ts'

function makePlane(texture: Texture, index: number) {
  const element = document.createElement('div')
  element.className = 'plane'
  element.style.width = texture.width + 'px'
  element.style.height = texture.height + 'px'
  texture.canvas.style.opacity = String(texture.layer.opacity)
  element.appendChild(texture.canvas)
  const frame = document.createElement('div')
  frame.className = 'frame'
  element.appendChild(frame)
  return { texture, element, frame, slot: index }
}

function withinBudget(doc:ImageDocument) {
  const total = doc.layers.reduce((n,l)=>n+Math.min(l.width,doc.width)*Math.min(l.height,doc.height),0)
  return total <= 48_000_000
}

export function prepare(doc: ImageDocument) {
  if (!withinBudget(doc)) throw new Error('Layers would need more than 48 megapixels. Reduce their size first.')
  const textures = doc.layers.map(layer => texture(layer, doc)).filter(t => t !== null)
  if (!textures.length) throw new Error('No visible pixels inside this document.')
  const crops = new Map(textures.map(t => [t.layer.id, sourceCrop(t, doc)]))
  return { textures, crops, flat: flatten(doc) }
}

function positionFrame(element: HTMLElement, hit: HitPlane, scale: number, weight: number, box: Rect = hit.texture) {
  element.style.width = box.width + 'px'
  element.style.height = box.height + 'px'
  element.style.transform = cssMatrix(hit.projection, box)
  element.style.setProperty('--line', weight / scale + 'px')
}

function addHandles(outline: HTMLElement) {
  const targets = new Map<EventTarget, Handle>()
  for (const handle of Object.keys(handles) as Handle[]) {
    const [x, y] = handles[handle]
    const node = document.createElement('span')
    node.className = 'resize-handle'
    node.dataset.handle = handle
    node.style.left = (x + 1) * 50 + '%'
    node.style.top = (y + 1) * 50 + '%'
    node.style.cursor = resizeCursor(handle)
    node.title = x && y ? 'Resize proportionally · Shift to stretch' : 'Stretch · Shift to keep proportions'
    outline.append(node)
    targets.set(node, handle)
  }
  return targets
}

// Keep the handle on the visible part of a magnified plane. In a tight crop
// the top and bottom can both be off screen, so pin it just inside the view.
function gripPosition({ texture: t, projection: m }: HitPlane, size: Size) {
  const margin = 20
  const left = project(m, t.x, t.y), right = project(m, t.x + t.width, t.y)
  const start = Math.max(left.x, 0), end = Math.min(right.x, size.width)
  if (end < start) return null
  const x = clamp((start + end) / 2, margin, size.width - margin)
  const y = left.y + (right.y - left.y) * (x - left.x) / (right.x - left.x)
  if (y > size.height || (y < 0 && project(m, t.x + t.width, t.y + t.height).y < 0)) return null
  return { x, y: clamp(y, margin, size.height - margin) }
}

export function createRenderer(host: HTMLDivElement, initial: ImageDocument, assets: ReturnType<typeof prepare>) {
  let flat = assets.flat
  flat.className = 'flat'
  let planes = assets.textures.map(makePlane)
  const outline = document.createElement('div')
  outline.className = 'selection'
  const targets = addHandles(outline)
  const bounds = (layer: Layer) => contentBounds(layer, assets.crops.get(layer.id)!)
  const hoverBox = document.createElement('div')
  hoverBox.className = 'flat-hover'
  const container = document.createElement('div')
  container.className = 'spatial'
  container.append(...planes.map(p => p.element))
  const grip = document.createElement('div')
  grip.className = 'depth-grip'
  grip.title = 'Drag down-left to bring forward or up-right to send backward'
  grip.tabIndex = 0
  grip.setAttribute('role', 'slider')
  grip.setAttribute('aria-label', 'Layer position')
  grip.setAttribute('aria-valuemin', '1')
  grip.setAttribute('aria-valuemax', String(planes.length))
  grip.hidden = outline.hidden = hoverBox.hidden = true
  host.replaceChildren(flat, container, hoverBox, outline, grip)
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  let hits: HitPlane[] = []
  let previous = 0

  const viewport = () => ({ width: host.clientWidth, height: host.clientHeight })
  const view = (camera: Camera) => layout(initial, viewport(), camera, planes.length)
  let committed = initial
  let displayed = initial

  // During a drag, recompose only the previous and current footprint. Layers
  // above the moving one still occlude it, even before the edit is committed.
  function display(doc: ImageDocument) {
    if (displayed === doc) return
    const index = doc.layers.findIndex((layer, i) => layer !== displayed.layers[i])
    if (index >= 0) {
      const a = displayed.layers[index], b = doc.layers[index]
      const singleEdit = a.id === b.id && doc.layers.every((layer, i) => i === index || layer === displayed.layers[i])
      const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y)
      const dirty = singleEdit && !a.shadow && !b.shadow ? {
        x, y,
        width: Math.max(a.x + a.width, b.x + b.width) - x,
        height: Math.max(a.y + a.height, b.y + b.height) - y,
      } : undefined
      flatten(doc, flat, dirty)
    }
    displayed = doc
  }

  function apply(doc: ImageDocument) {
    if (!withinBudget(doc)) return false
    // Build the replacement offscreen. A failed decode or empty result must leave
    // both the current planes and their picking masks intact.
    const structural = doc.width !== committed.width || doc.height !== committed.height ||
      doc.layers.length !== committed.layers.length || doc.layers.some(layer => {
        const old = committed.layers.find(l => l.id === layer.id)
        return !old || layer.image !== old.image || layer.opacity !== old.opacity ||
          layer.visible !== old.visible || layer.shadow !== old.shadow || layer.name !== old.name ||
          (old !== layer && !assets.crops.has(layer.id))
      })
    if (structural) {
      const replacement = prepare(doc)
      const newPlanes = replacement.textures.map(makePlane)
      replacement.flat.className = 'flat'
      flat.replaceWith(replacement.flat)
      container.replaceChildren(...newPlanes.map(p => p.element))
      assets = replacement
      planes = newPlanes
      flat = replacement.flat
      grip.setAttribute('aria-valuemax', String(planes.length))
      initial = committed = displayed = doc
      hits = []
      return true
    }
    const next = []
    for (const layer of doc.layers) {
      const plane = planes.find(p => p.texture.layer.id === layer.id)
      if (!plane) continue
      const original = plane.texture.layer
      if (layer !== original) {
        const shifted = shiftedTexture(plane.texture, layer, doc)
        if (!shifted) return false
        if (shifted.canvas !== plane.texture.canvas) {
          const replacement = makePlane(shifted, plane.slot)
          plane.element.replaceWith(replacement.element)
          next.push(replacement)
          continue
        }
        plane.texture = shifted
      }
      next.push(plane)
    }
    planes = next
    initial = committed = doc
    display(doc)
    return true
  }

  function draw(camera: Camera, selected: string | null, move: Move | null, pointer: Point | null,
    preview: ImageDocument | null) {
    display(preview ?? committed)
    const time = performance.now()
    const blend = reduced.matches ? 1 : 1 - Math.exp(-Math.min(32, time - previous) / 55)
    previous = time
    const size = viewport()
    const { plane, scale } = layout(initial, size, camera, planes.length)
    const expanded = camera.open > 0
    const strength = clamp(camera.open * 4, 0, 1)
    container.hidden = !expanded
    flat.hidden = expanded
    let animating = false
    let order = planes
    if (expanded) {
      planes.forEach((p, index) => {
        const target = previewIndex(index, move)
        if (move?.from === index || Math.abs(target - p.slot) < 0.001) p.slot = target
        else {
          p.slot += (target - p.slot) * blend
          animating = true
        }
      })
      order = [...planes].sort((a, b) => a.slot - b.slot)
      const nearest = order.length - 1 + 2 * Math.min(camera.travel, 0)
      hits = order.map(({ texture, slot }) => {
        const passed = clamp(slot - nearest, 0, 1)
        const opacity = 1 - passed * strength
        const radius = Math.min(15 / scale, texture.width * 0.2, texture.height * 0.2) * strength
        const pad = (Math.min(texture.width, texture.height) < initial.height / 2 ? 5 : 0) * strength / scale
        return { texture, opacity, projection: plane(slot), radius: Math.max(0, radius - pad), pad }
      })
    } else {
      // Keep the exact composite on screen. Each source mask shares its projection.
      const projection = plane(0)
      flat.style.transform = cssMatrix(projection, { ...initial, x: 0, y: 0 })
      hits = planes.map((p, index) => {
        p.slot = index
        return { texture: p.texture, opacity: 1, projection }
      })
    }

    const activeIndex = order.findIndex(p => p.texture.layer.id === selected)
    const active = hits[activeIndex]
    const hover = pointer && !move && order.length > 1 ? pick(hits, pointer)?.id : null
    const movable = !expanded && pointer && active && canMove(active.texture.layer, initial, order.length) && pick([active], pointer)
    host.style.cursor = movable ? 'move' : hover ? 'pointer' : 'grab'
    const over = !expanded && hover && hover !== selected ? hits.find(h => h.texture.layer.id === hover) : null
    hoverBox.hidden = !over
    if (over) positionFrame(hoverBox, over, scale, 1.15)
    outline.hidden = !active
    if (active) {
      const layer = preview?.layers.find(l => l.id === selected) ?? active.texture.layer
      const box = expanded ? active.texture : bounds(layer)
      positionFrame(outline, active, scale, 1.5 + 0.35 * strength, box)
      // Handles stay circular and the same screen size at every zoom level.
      outline.classList.toggle('resizable', !expanded && !move)
      outline.style.setProperty('--inverse-scale', String(1 / scale))
      outline.classList.toggle('narrow', box.width * scale < 48)
      outline.classList.toggle('short', box.height * scale < 48)
      outline.classList.toggle('tiny', Math.min(box.width, box.height) * scale < 20)
      outline.style.setProperty('--pad', (active.pad ?? 0) + 'px')
      outline.style.setProperty('--radius', ((active.radius ?? 0) + (active.pad ?? 0)) + 'px')
      outline.style.setProperty('--strength', String(strength))
      outline.style.opacity = String(Math.max(0.35, active.opacity))
      outline.classList.toggle('over', hover === selected)
    }

    // One screen-sized target follows the selected plane. Empty pixels inside a
    // selection always remain available for picking and panning.
    const anchor = active && expanded && (move || active.opacity >= 0.08) && gripPosition(active, size)
    grip.hidden = !anchor
    if (anchor) {
      grip.style.left = anchor.x + 'px'
      grip.style.top = anchor.y + 'px'
      grip.setAttribute('aria-valuenow', String((move ? Math.round(move.slot) : activeIndex) + 1))
      grip.classList.toggle('moving', !!move)
    }
    if (expanded) order.forEach(({ element, texture, frame }, i) => {
      const { opacity, projection, radius = 0, pad = 0 } = hits[i]
      const over = texture.layer.id === hover
      element.style.transform = cssMatrix(projection, texture)
      element.style.zIndex = String(i)
      element.style.opacity = String(opacity)
      texture.canvas.style.borderRadius = radius + 'px'
      const shadow = shadowProjection(texture.layer, committed)
      texture.canvas.style.filter = shadow ?
        `drop-shadow(${shadow.x}px ${shadow.y}px ${shadow.blur/2}px rgba(0,0,0,${shadow.strength}))` : ''
      frame.hidden = i === activeIndex
      frame.style.setProperty('--pad', pad + 'px')
      frame.style.setProperty('--radius', (radius + pad) + 'px')
      frame.style.setProperty('--line', (over ? 1.85 : 1.25) / scale + 'px')
      frame.style.opacity = String(strength * (over ? 1 : 0.72))
      frame.classList.toggle('over', over)
    })
    return animating
  }
  return {
    draw, apply, view, viewport, grip, bounds,
    handleAt: (target: EventTarget | null) => target ? targets.get(target) : undefined,
    get layers() { return planes.map(p => p.texture.layer) },
    hits: (p: Point) => hitsAt(hits, p).map(hit => hit.id),
    destroy: () => host.replaceChildren(),
  }
}
export type Renderer = ReturnType<typeof createRenderer>
