import type { ImageDocument, Point } from '../document/model.ts'
import { reorder } from '../document/model.ts'
import { changeOpening, clamp, draggedIndex, initialCamera, zoomAt } from './camera.ts'
import type { Renderer } from './renderer.ts'
import type { Move } from './selection.ts'

export interface ViewInfo {
  zoom: number
  expanded: boolean
  selection?: string
  slot?: number
  count: number
  moving: boolean
}

type Gesture = {
  id: number
  start: Point
  last: Point
  active: boolean
  mode: 'expand' | 'move' | 'pan' | 'travel'
  hit: ReturnType<Renderer['hit']>
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const middle = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

export function bindCanvas(host: HTMLDivElement, scene: Renderer, original: ImageDocument,
  onChange: (doc: ImageDocument) => void, onInfo: (info: ViewInfo) => void) {
  let doc = original
  let camera = initialCamera()
  const count = scene.layers.length
  const touches = new Map<number, Point>()
  let selected: string | null = null
  let gesture: Gesture | null = null
  let pointer: Point | null = null
  let move: Move | null = null
  let space = false
  let travelGoal = 0
  let frame = 0
  let lastTime = 0
  let lastInfo = ''
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')

  function render(now: number) {
    frame = 0
    const dt = clamp(now - lastTime, 1, 32)
    lastTime = now
    if (reduced.matches || Math.abs(camera.travel - travelGoal) < 0.0005) camera.travel = travelGoal
    else camera.travel += (travelGoal - camera.travel) * (1 - Math.exp(-dt / 68))
    const animating = scene.draw(camera, selected, move, pointer)
    if (gesture?.active) host.style.cursor = 'grabbing'
    const index = scene.layers.findIndex(l => l.id === selected)
    const info: ViewInfo = {
      zoom: Math.round(camera.zoom * 100), expanded: camera.open > 0,
      selection: scene.layers[index]?.name, slot: move ? Math.round(move.slot) : index,
      count, moving: !!move,
    }
    const key = JSON.stringify(info)
    if (lastInfo !== key) { onInfo(info); lastInfo = key }
    if (animating || camera.travel !== travelGoal) invalidate()
  }
  function invalidate() {
    if (!frame) frame = requestAnimationFrame(render)
  }
  function cancel() {
    gesture = null
    move = null
    invalidate()
  }
  function fit() {
    cancel()
    camera = { ...initialCamera(), open: camera.open }
    travelGoal = 0
    invalidate()
  }
  function expand(delta: number) {
    if (count < 2) return
    changeOpening(camera, delta, scene.viewport().width)
    if (camera.open === 0) { selected = null; travelGoal = 0 }
    invalidate()
  }
  function navigate(delta: number) {
    const limit = (count - 1) / 2
    travelGoal = clamp(travelGoal - delta / 180, -limit, limit)
    invalidate()
  }
  function commit(from: number, to: number) {
    if (from === to) return
    const { layers } = scene
    doc = reorder(doc, layers[from].id, layers[to].id)
    scene.reorder(doc)
    onChange(doc)
  }
  function local(e: {clientX: number; clientY: number}) {
    const rect = host.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }
  function down(e: PointerEvent) {
    if (e.button !== 0 && e.button !== 1) return
    e.preventDefault()
    host.focus({ preventScroll: true })
    host.setPointerCapture(e.pointerId)
    pointer = local(e)
    touches.set(e.pointerId, pointer)
    if (touches.size > 1) return cancel()
    const hit = scene.hit(pointer)
    const pan = space || e.button === 1 || count === 1
    const mode = pan ? 'pan' : hit && hit.id === selected && camera.open > 0 ? 'move' : 'expand'
    if (mode === 'move') travelGoal = camera.travel
    gesture = { id: e.pointerId, start: pointer, last: pointer, active: false, hit, mode }
    invalidate()
  }
  function motion(e: PointerEvent) {
    pointer = local(e)
    invalidate()
    if (touches.has(e.pointerId)) {
      const before = [...touches.values()]
      touches.set(e.pointerId, pointer)
      if (touches.size > 1) {
        const after = [...touches.values()]
        const p = middle(before[0], before[1]), q = middle(after[0], after[1])
        zoomAt(camera, distance(after[0], after[1]) / Math.max(distance(before[0], before[1]), 1), p, scene.viewport())
        camera.x += q.x - p.x
        camera.y += q.y - p.y
        return
      }
    }
    const g = gesture
    if (!g || g.id !== e.pointerId) return
    const dx = pointer.x - g.last.x, dy = pointer.y - g.last.y
    if (!g.active) {
      if (distance(pointer, g.start) < 3) return
      if (g.mode === 'expand' && camera.open && Math.abs(dy) > 1.35 * Math.abs(dx)) g.mode = 'travel'
      g.active = true
    }
    g.last = pointer
    if (g.mode === 'move' && g.hit) {
      const from = scene.layers.findIndex(l => l.id === selected)
      if (from < 0) return
      const slot = draggedIndex(scene.view(camera), from, g.hit.point, pointer, count)
      move = { from, slot }
    } else if (g.mode === 'pan') {
      camera.x += dx
      camera.y += dy
    } else if (g.mode === 'travel') navigate(-dy)
    else expand(-dx)
  }
  function up(e: PointerEvent) {
    if (!touches.has(e.pointerId)) return
    if (gesture?.id === e.pointerId && e.type === 'pointerup') {
      motion(e)
      if (move) commit(move.from, Math.round(move.slot))
      else if (!gesture.active) selected = gesture.hit?.id ?? null
    }
    touches.delete(e.pointerId)
    if (e.pointerType === 'touch') pointer = null
    cancel()
  }

  let safariScale = 0
  let wheelAxis = ''
  let wheelTime = -Infinity
  function wheel(e: WheelEvent) {
    e.preventDefault()
    if (gesture || safariScale) return
    pointer = local(e)
    const factor = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? host.clientHeight : 1
    const dx = e.deltaX * factor, dy = e.deltaY * factor
    const zoomGesture = e.ctrlKey || e.metaKey || e.altKey
    if (e.timeStamp - wheelTime > 130 || zoomGesture || wheelAxis === 'pinch') {
      wheelAxis = zoomGesture ? 'pinch' : count > 1 && (Math.abs(dx) > Math.abs(dy) || e.shiftKey) ? 'open' : 'vertical'
    }
    wheelTime = e.timeStamp
    if (wheelAxis === 'open') expand(dx || (e.shiftKey ? dy : 0))
    else if (!zoomGesture && camera.open > 0) navigate(dy)
    else zoomAt(camera, Math.exp(-dy * (e.ctrlKey ? 0.009 : 0.0025)), pointer, scene.viewport())
    invalidate()
  }

  function safariPinch(event: Event) {
    event.preventDefault()
    const e = event as Event & { scale: number; clientX: number; clientY: number }
    if (event.type === 'gesturestart') { safariScale = 1; cancel() }
    else if (event.type === 'gestureend') safariScale = 0
    else if (safariScale && touches.size < 2) {
      const point = Number.isFinite(e.clientX) ? local(e) : { x: host.clientWidth / 2, y: host.clientHeight / 2 }
      zoomAt(camera, e.scale / safariScale, point, scene.viewport())
      safariScale = e.scale
      invalidate()
    }
  }

  function key(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const index = scene.layers.findIndex(l => l.id === selected)
    switch (e.key) {
      case ' ': space = true; break
      case 'Escape':
        if (gesture || selected) { cancel(); selected = null }
        else expand(-1000)
        break
      case '0': fit(); break
      case 'ArrowLeft': case 'ArrowRight':
        if (!gesture) expand((e.key === 'ArrowLeft' ? 1 : -1) * (e.shiftKey ? 1000 : 55))
        break
      case 'ArrowUp': case 'ArrowDown': {
        if (!camera.open || gesture) break
        const dir = e.key === 'ArrowUp' ? 1 : -1
        const next = index < 0 ? count - 1 : clamp(index + dir, 0, count - 1)
        if (e.shiftKey && index >= 0) commit(index, next)
        else selected = scene.layers[next].id
        travelGoal = 0
        break
      }
      case '+': case '=': case '-':
        zoomAt(camera, e.key === '-' ? 0.8 : 1.25, {x: host.clientWidth / 2, y: host.clientHeight / 2}, scene.viewport())
        break
      default: return
    }
    e.preventDefault()
    invalidate()
  }
  const controller = new AbortController()
  const options = { signal: controller.signal, passive: false }
  host.addEventListener('pointerdown', down, options)
  host.addEventListener('pointermove', motion, options)
  host.addEventListener('pointerleave', () => { pointer = null; invalidate() }, options)
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) host.addEventListener(type, up, options)
  host.addEventListener('wheel', wheel, options)
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) host.addEventListener(type, safariPinch, options)
  host.addEventListener('keydown', key, options)
  host.addEventListener('keyup', e => { if (e.key === ' ') space = false }, options)
  host.addEventListener('blur', () => { space = false; touches.clear(); cancel() }, options)
  const observer = new ResizeObserver(invalidate)
  observer.observe(host)
  host.focus({ preventScroll: true })
  invalidate()
  return { fit, destroy() {
    controller.abort()
    observer.disconnect()
    cancelAnimationFrame(frame)
    scene.destroy()
  } }
}
