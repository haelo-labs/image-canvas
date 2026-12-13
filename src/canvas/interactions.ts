import type { ImageDocument, Layer, LayerPosition, Point, Rect } from '../document/model.ts'
import { reorder, setLayerPosition } from '../document/model.ts'
import { clearSceneLighting } from '../document/lighting.ts'
import { changeOpening, clamp, draggedIndex, initialCamera, unproject, zoomAt } from './camera.ts'
import type { Renderer } from './renderer.ts'
import { canMove, cycleAt, type Move } from './selection.ts'
import { resizeCursor, resizeRect, type Handle } from './resize.ts'

export interface ViewInfo {
  zoom: number
  expanded: boolean
  overlay: boolean
  hasGrip: boolean
  id?: string
  canUndo: boolean
  canRedo: boolean
  selection?: string
  slot: number
  count: number
  moving: boolean
  dimensions?: string
}

export type Picker = Point & { items: { id: string; name: string; position: number }[]; selected: string | null }

export type Brush = {canvas: HTMLCanvasElement; radius: number; erase: boolean}

type Intent =
  | { kind: 'paint'; brush: Brush }
  | { kind: 'pan' }
  | { kind: 'pick'; ids: string[]; cycle: boolean }
  | { kind: 'spread'; hint: boolean }
  | { kind: 'resize'; layer: Layer; box: Rect; handle: Handle; scale: number }
  | { kind: 'translate'; layer: Layer; scale: number; grab: Point; onClick: string }
  | { kind: 'reorder'; from: number; grab: Point }

type Gesture = {
  id: number
  start: Point
  last: Point
  active: boolean
  intent: Intent
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const middle = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const samePlacement = (a: Layer, b: Layer) => a.id === b.id && a.image === b.image &&
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

export type SettlePlacement = (current: ImageDocument, changes: Map<string, ImageDocument>) => void
export type CanvasHistory = {
  original: ImageDocument
  past: ImageDocument[]
  future: ImageDocument[]
  selected: string | null
  camera: ReturnType<typeof initialCamera>
}

export function bindCanvas(host: HTMLDivElement, scene: Renderer, initial: ImageDocument,
  onChange: (doc: ImageDocument, previous: ImageDocument, moved?: string) => void, onInfo: (info: ViewInfo) => void,
  showPicker: (picker: Picker | null) => void = () => {},
  settle?: SettlePlacement, restored?: CanvasHistory, onPaint?: () => void) {
  // Coalesce all releases until selection leaves the layer or the stack closes.
  const placements = new Map<string, ImageDocument>()
  let wasExpanded = false
  const original = restored?.original ?? initial
  let doc = initial
  let camera = restored ? { ...restored.camera } : initialCamera()
  let count = scene.layers.length
  const touches = new Map<number, Point>()
  const idleListeners = new Set<() => void>()
  let brush: Brush | null = null
  let selected: string | null = restored?.selected ?? null
  let gesture: Gesture | null = null
  let pointer: Point | null = null
  let move: Move | null = null
  let preview: ImageDocument | null = null
  // Snapshots share the decoded images. A drag adds just one history entry.
  const past = restored?.past.slice() ?? []
  const future = restored?.future.slice() ?? []
  function snapshot(): CanvasHistory {
    return { original, past: past.slice(-20), future: future.slice(-20), selected,
      camera: { ...camera, open: spreadGoal ?? camera.open, travel: travelGoal } }
  }
  let space = false
  let travelGoal = camera.travel
  let spreadGoal: number | null = null
  let frame = 0
  let lastTime = 0
  let lastInfo = ''
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')

  function render(now: number) {
    frame = 0
    const dt = clamp(now - lastTime, 1, 32)
    lastTime = now
    if (spreadGoal !== null) {
      if (reduced.matches || Math.abs(camera.open - spreadGoal) < .001) {
        camera.open = spreadGoal
        spreadGoal = null
        if (!camera.open) camera.travel = travelGoal = 0
      } else camera.open += (spreadGoal - camera.open) * (1 - Math.exp(-dt / 62))
    }
    if (reduced.matches || Math.abs(camera.travel - travelGoal) < 0.0005) camera.travel = travelGoal
    else camera.travel += (travelGoal - camera.travel) * (1 - Math.exp(-dt / 68))
    const hover = gesture?.active || space || touches.size > 1 ? null : pointer
    const animating = scene.draw(camera, selected, move, hover, preview)
    if (brush && !camera.open) {
      brush.canvas.style.transform = host.querySelector<HTMLCanvasElement>('.flat')!.style.transform
      host.style.cursor = 'crosshair'
    } else if (gesture?.active) {
      const intent = gesture.intent
      host.style.cursor = intent.kind === 'resize' ? resizeCursor(intent.handle) :
        intent.kind === 'spread' ? 'ew-resize' : intent.kind === 'translate' ? 'move' : 'grabbing'
    }
    const layers = scene.layers
    const index = layers.findIndex(l => l.id === selected)
    const resizing = gesture?.intent.kind === 'resize' && preview?.layers.find(l => l.id === selected)
    const box = resizing && scene.bounds(resizing)
    const info: ViewInfo = {
      zoom: Math.round(camera.zoom * 100), expanded: camera.open > 0,
      overlay: camera.zoom > 1 || Math.abs(camera.y) > 16 || Math.abs(camera.travel) > .5,
      hasGrip: !scene.grip.hidden,
      id: layers[index]?.id, canUndo: !!past.length, canRedo: !!future.length,
      selection: layers[index]?.name, slot: move ? Math.round(move.slot) : index,
      count, moving: !!move || !!preview || gesture?.intent.kind === 'paint',
      dimensions: box ? `${Math.round(box.width)} × ${Math.round(box.height)} px` : undefined,
    }
    const key = JSON.stringify(info)
    if (lastInfo !== key) { onInfo(info); lastInfo = key }
    const closed = wasExpanded && !info.expanded
    wasExpanded = info.expanded
    if (placements.size && !gesture && !touches.size) {
      const completed = new Map<string, ImageDocument>()
      for (const [id, base] of placements) {
        if (id === selected && !closed) continue
        placements.delete(id)
        const a = base.layers.find(l => l.id === id), b = doc.layers.find(l => l.id === id)
        if (a && b && a.image === b.image && (!samePlacement(a, b) ||
            base.layers.indexOf(a) !== doc.layers.indexOf(b))) completed.set(id, base)
      }
      if (completed.size) settle?.(doc, completed)
    }
    if (animating || camera.travel !== travelGoal || spreadGoal !== null) invalidate()
  }
  function invalidate() {
    if (!frame) frame = requestAnimationFrame(render)
  }
  function cancel() {
    if (gesture?.intent.kind === 'paint') onPaint?.()
    gesture = null
    move = null
    preview = null
    if (!touches.size) idleListeners.forEach(resolve => resolve())
    invalidate()
  }
  // A pan, pinch or selection can still be active when a response arrives.
  // Wait for release, then check the original document again before applying.
  function whenIdle(signal: AbortSignal) {
    if ((!gesture && !touches.size) || signal.aborted) return
    return new Promise<void>(resolve => {
      function finish() {
        idleListeners.delete(finish)
        signal.removeEventListener('abort', finish)
        resolve()
      }
      idleListeners.add(finish)
      signal.addEventListener('abort', finish, { once: true })
    })
  }
  function focus() {
    host.focus({ preventScroll: true })
  }
  function fit() {
    cancel()
    camera = { ...initialCamera(), open: camera.open }
    travelGoal = 0
    focus()
  }
  function select(id: string | null) {
    selected = id
    showPicker(null)
    focus()
    invalidate()
  }
  function expand(delta: number) {
    if (brush) return
    if (count < 2) return
    spreadGoal = null
    changeOpening(camera, delta, scene.viewport().width)
    if (!camera.open) travelGoal = 0
    invalidate()
  }
  function toggle() {
    if (count < 2 || gesture || brush) return
    focus()
    spreadGoal = (spreadGoal ?? camera.open) > 0 ? 0 : 1
    invalidate()
  }
  function navigate(delta: number) {
    const limit = (count - 1) / 2
    travelGoal = clamp(travelGoal - delta / 180, -limit, limit)
    invalidate()
  }
  const owned = new Set([original, doc, ...past, ...future].flatMap(d => d.layers.map(l => l.image)))
  function collect() {
    // Keep at least one coherent undo, even for two very large snapshots.
    const live = new Set<ImageBitmap>()
    let pixels = 0
    function include(snapshot: ImageDocument) {
      for (const {image} of snapshot.layers) {
        if (live.has(image)) continue
        live.add(image)
        pixels += image.width * image.height
      }
    }
    include(original)
    include(doc)
    for (const history of [future, past]) {
      for (let i = history.length - 1; i >= 0; i--) {
        if (pixels >= 72_000_000 && i < history.length - 1) {
          history.splice(0, i + 1)
          break
        }
        include(history[i])
      }
    }
    for (const image of owned) if (!live.has(image)) {
      image.close?.()
      owned.delete(image)
    }
  }
  function apply(next: ImageDocument, history: ImageDocument[], moved?: string) {
    if (next === doc || !scene.apply(next)) return false
    const previous = doc
    history.push(doc)
    if (history.length > 100) history.shift()
    doc = next
    next.layers.forEach(l => owned.add(l.image))
    count = scene.layers.length
    if (!scene.layers.some(l => l.id === selected)) selected = null
    if (count < 2) { spreadGoal = null; camera.open = camera.travel = travelGoal = 0 }
    else if (previous.layers.length !== next.layers.length) camera.travel = travelGoal = 0
    if (previous.width !== next.width || previous.height !== next.height) fit()
    if (!moved) placements.clear()
    // Reordering one layer can change another's index before it is moved.
    // All depth changes in a batch must use the same starting order.
    else if (settle && !placements.has(moved))
      placements.set(moved, placements.values().next().value ?? previous)
    onChange(doc, previous, moved)
    invalidate()
    return true
  }
  function edit(next: ImageDocument, moved?: string) {
    if (next === doc) return false
    // Drop the previous layout's lighting on commit, never on Undo/Redo.
    // Reversing the entire pending batch restores it without another render.
    if (moved || doc.layers.some(l => !next.layers.some(n => n.id === l.id))) {
      const start = placements.values().next().value
      if (start && start.layers.length === next.layers.length &&
          start.layers.every((layer, i) => samePlacement(layer, next.layers[i]))) next = { ...next, layers: start.layers }
      else next = clearSceneLighting(next)
    }
    if (!apply(next, past, moved)) return false
    future.length = 0
    collect()
    return true
  }
  // The lighting pass belongs to the manual placement, never a second undo.
  function finishPlacement(base: ImageDocument, next: ImageDocument) {
    if (doc !== base || gesture || touches.size) return false
    if (next === base) return true
    if (!scene.apply(next)) return false
    doc = next
    onChange(doc, base)
    invalidate()
    return true
  }
  function viewBox() {
    if (camera.open) return
    const { scale, plane } = scene.view(camera)
    const { c, f } = plane(0)
    return { x: c, y: f, width: doc.width * scale, height: doc.height * scale }
  }
  function undo(redo = false) {
    if (gesture || touches.size) return
    const source = redo ? future : past
    const next = source.at(-1)
    if (next && apply(next, redo ? past : future)) source.pop()
    focus()
  }
  function replace(expected: ImageDocument, next: ImageDocument, target?: string, reveal = false, moved?: string) {
    if (gesture || touches.size || doc !== expected || !edit(next, moved)) return false
    if (target && scene.layers.some(l => l.id === target)) selected = target
    if (reveal && count > 1) {
      fit()
      spreadGoal = 1
    }
    showPicker(null)
    focus()
    return true
  }
  function position(id: string, value: LayerPosition) {
    if (gesture || touches.size || !scene.layers.some(layer => layer.id === id)) return false
    return edit(setLayerPosition(doc, id, value), id)
  }
  function commit(from: number, to: number) {
    const { layers } = scene
    if (from === to || !layers[from] || !layers[to]) return
    edit(reorder(doc, layers[from].id, layers[to].id), layers[from].id)
  }
  function arrange(slot: number) {
    if (gesture || touches.size) return
    commit(scene.layers.findIndex(l => l.id === selected), slot)
    travelGoal = 0
    focus()
    invalidate()
  }
  function local(e: {clientX: number; clientY: number}) {
    const rect = host.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  // Decide once on press. Crossing a layer or pressing a modifier halfway
  // through a pan must never turn it into a document edit.
  function intentFor(e: PointerEvent, start: Point, hint: boolean): Intent {
    if (e.button === 1 || space) return { kind: 'pan' }
    if (brush) return {kind:'paint',brush}
    // Grips own their modifiers. Shift on the artwork still controls spacing.
    const handle = scene.handleAt(e.target)
    if (handle && selected && !camera.open) {
      const layer = scene.layers.find(l => l.id === selected)!
      return { kind: 'resize', layer, box: scene.bounds(layer), handle, scale: scene.view(camera).scale }
    }
    if (count > 1 && (hint || e.shiftKey)) return { kind: 'spread', hint }
    if (camera.open && selected && e.target === scene.grip) {
      const from = scene.layers.findIndex(l => l.id === selected)
      const grab = unproject(scene.view(camera).plane(from), start)
      return { kind: 'reorder', from, grab }
    }
    const ids = scene.hits(start)
    // A selected shape remains draggable through an overlap. A plain click
    // without movement still picks the frontmost visible pixel.
    if (!camera.open && spreadGoal === null && selected && ids.includes(selected) && !e.altKey) {
      const layer = scene.layers.find(l => l.id === selected)!
      if (canMove(layer, doc, count)) {
        const view = scene.view(camera)
        return { kind: 'translate', layer, scale: view.scale, grab: unproject(view.plane(0), start), onClick: ids[0] }
      }
    }
    return { kind: 'pick', ids, cycle: e.altKey }
  }
  function setBrush(next: Brush | null) {
    if (next?.canvas !== brush?.canvas) {
      cancel()
      brush?.canvas.remove()
      if (next) {
        selected = null
        spreadGoal = null
        camera.open = camera.travel = travelGoal = 0
        next.canvas.className = 'marks'
        host.append(next.canvas)
      }
    }
    brush = next
    invalidate()
  }
  function paint(tool: Brush, from: Point, to: Point) {
    const view = scene.view(camera)
    const a = unproject(view.plane(0),from), b = unproject(view.plane(0),to)
    const ctx = tool.canvas.getContext('2d')!
    ctx.globalCompositeOperation = tool.erase ? 'destination-out' : 'source-over'
    ctx.lineWidth = tool.radius*2/view.scale
    ctx.strokeStyle = '#9152ff'
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(a.x,a.y)
    ctx.lineTo(b.x+.001,b.y)
    ctx.stroke()
  }
  function down(e: PointerEvent, hint = false) {
    if (e.button !== 0 && e.button !== 1) return
    e.preventDefault()
    focus()
    host.setPointerCapture(e.pointerId)
    pointer = local(e)
    touches.set(e.pointerId, pointer)
    if (touches.size > 1) return cancel()
    const intent = intentFor(e, pointer, hint)
    if (intent.kind === 'reorder' || intent.kind === 'spread' || intent.kind === 'resize') {
      spreadGoal = null
      travelGoal = camera.travel
    }
    gesture = { id: e.pointerId, start: pointer, last: pointer, active: false, intent }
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
    if (!g.active) {
      if (distance(pointer, g.start) < (e.pointerType === 'touch' ? 7 : 4)) return
      g.active = true
    }
    const dx = pointer.x - g.last.x, dy = pointer.y - g.last.y
    const intent = g.intent
    if (intent.kind === 'paint') paint(intent.brush,g.last,pointer)
    g.last = pointer
    if (intent.kind === 'paint') return
    if (intent.kind === 'reorder') {
      const view = scene.view(camera)
      // Tightly spaced planes still require deliberate travel per slot.
      const speed = Math.min(1, view.spacing / 22)
      const target = { x: g.start.x + (pointer.x - g.start.x) * speed,
        y: g.start.y + (pointer.y - g.start.y) * speed }
      const slot = draggedIndex(view, intent.from, intent.grab, target, count)
      move = { from: intent.from, slot }
    } else if (intent.kind === 'resize') {
      const { layer, box, handle, scale } = intent
      const delta = { x: (pointer.x - g.start.x) / scale, y: (pointer.y - g.start.y) / scale }
      const rect = resizeRect(layer, box, handle, delta, e.shiftKey, e.altKey)
      preview = setLayerPosition(doc, layer.id, rect)
    } else if (intent.kind === 'translate') {
      const { layer, scale, grab } = intent
      // Use the entire displacement from the press, never rounded frame deltas.
      // Keep the grabbed source pixel on the artboard so the layer stays reachable.
      let x = Math.round((pointer.x - g.start.x) / scale)
      let y = Math.round((pointer.y - g.start.y) / scale)
      if (e.shiftKey) {
        if (Math.abs(x) >= Math.abs(y)) y = 0
        else x = 0
      }
      const gx = Math.floor(grab.x), gy = Math.floor(grab.y)
      preview = setLayerPosition(doc, layer.id, {
        x: layer.x + clamp(x, -gx, doc.width - 1 - gx),
        y: layer.y + clamp(y, -gy, doc.height - 1 - gy),
      })
    } else if (intent.kind === 'spread') {
      expand(-dx)
    } else {
      camera.x += dx
      camera.y += dy
    }
  }
  function up(e: PointerEvent) {
    if (!touches.has(e.pointerId)) return
    let tapHint = false
    if (gesture?.id === e.pointerId && e.type === 'pointerup') {
      motion(e)
      const intent = gesture.intent
      if (intent.kind === 'paint' && !gesture.active) paint(intent.brush,gesture.start,gesture.start)
      if (preview) edit(preview, selected ?? undefined)
      else if (move) commit(move.from, Math.round(move.slot))
      else if (!gesture.active && intent.kind === 'translate') selected = intent.onClick
      else if (!gesture.active && intent.kind === 'pick') {
        selected = intent.cycle ? cycleAt(intent.ids, selected) : intent.ids[0] ?? null
      } else if (!gesture.active && intent.kind === 'spread') tapHint = intent.hint
    }
    touches.delete(e.pointerId)
    if (e.pointerType === 'touch') pointer = null
    cancel()
    if (tapHint) toggle()
  }
  function context(e: MouseEvent) {
    if (brush || count < 2) return
    if (gesture?.active || touches.size > 1) { e.preventDefault(); return }
    const ids = scene.hits(local(e))
    if (!ids.length) return
    e.preventDefault()
    cancel()
    const layers = scene.layers
    const items = ids.map(id => {
      const index = layers.findIndex(layer => layer.id === id)
      return { id, name: layers[index].name, position: index + 1 }
    })
    showPicker({ x: e.clientX, y: e.clientY, items, selected })
  }

  let safariScale = 0
  let modifierTime = -Infinity
  function wheel(e: WheelEvent) {
    e.preventDefault()
    if (touches.size > 1 || safariScale) return
    const zoomGesture = e.ctrlKey || e.metaKey
    if (gesture && !zoomGesture) return
    if (gesture) cancel()
    pointer = local(e)
    const factor = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? host.clientHeight : 1
    const dx = e.deltaX * factor, dy = e.deltaY * factor
    const dominant = Math.abs(dx) > Math.abs(dy) ? dx : dy
    if (zoomGesture) {
      modifierTime = e.timeStamp
      // Pinch deltas are small. Ease larger wheel ticks without a speed jump.
      const zoomDelta = e.ctrlKey && e.deltaMode === 0
        ? clamp(dy, -16, 16) * .007 + dy * .002
        : dy * .0025
      zoomAt(camera, Math.exp(-zoomDelta), pointer, scene.viewport())
    } else if (e.shiftKey && count > 1) {
      modifierTime = e.timeStamp
      expand(dominant)
    } else if (e.altKey && camera.open) {
      modifierTime = e.timeStamp
      navigate(dominant)
    } else {
      // Ignore the short momentum tail after releasing a wheel modifier.
      if (e.timeStamp - modifierTime < 90) return
      camera.x -= dx
      camera.y -= dy
    }
    invalidate()
  }

  // WebKit can deliver trackpad pinch only through gesture events. Standard
  // wheel and multi-pointer paths above handle the other browsers and touch.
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
    if (e.isComposing || e.defaultPrevented) return
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      if (gesture || touches.size) cancel()
      else undo(e.shiftKey)
      return
    }
    if (e.ctrlKey || e.metaKey || e.altKey || (brush && e.key.startsWith('Arrow'))) return
    if ((gesture || touches.size) && e.key !== 'Escape') return
    const index = scene.layers.findIndex(l => l.id === selected)
    const gripFocused = e.target === scene.grip && index >= 0
    switch (e.key) {
      case 'Backspace': case 'Delete':
        if (brush || e.shiftKey || e.repeat || index < 0 || count < 2) return
        edit({ ...doc, layers: doc.layers.filter(layer => layer.id !== selected) })
        focus()
        break
      case ' ': space = true; break
      case 'Escape':
        if (gesture || move) cancel()
        else if (selected) select(null)
        else spreadGoal = 0
        break
      case '0': fit(); break
      case 'ArrowLeft': case 'ArrowRight':
        if (gripFocused) commit(index, clamp(index + (e.key === 'ArrowLeft' ? -1 : 1), 0, count - 1))
        else if (e.shiftKey && count > 1) spreadGoal = e.key === 'ArrowLeft' ? 1 : 0
        else expand(e.key === 'ArrowLeft' ? 55 : -55)
        break
      case 'ArrowUp': case 'ArrowDown': {
        const dir = e.key === 'ArrowUp' ? 1 : -1
        const next = index < 0 ? count - 1 : clamp(index + dir, 0, count - 1)
        if ((e.shiftKey || gripFocused) && index >= 0) commit(index, next)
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
  host.addEventListener('pointerdown', e => down(e), options)
  host.addEventListener('pointermove', motion, options)
  host.addEventListener('pointerleave', () => { pointer = null; invalidate() }, options)
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) host.addEventListener(type, up, options)
  host.addEventListener('contextmenu', context, options)
  host.addEventListener('wheel', wheel, options)
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) host.addEventListener(type, safariPinch, options)
  host.addEventListener('keydown', key, options)
  host.addEventListener('keyup', e => { if (e.key === ' ') { space = false; invalidate() } }, options)
  function resetInput() {
    space = false
    safariScale = 0
    touches.clear()
    cancel()
  }
  host.addEventListener('blur', resetInput, options)
  host.ownerDocument?.defaultView?.addEventListener('blur', resetInput, options)
  const observer = new ResizeObserver(invalidate)
  observer.observe(host)
  focus()
  invalidate()
  function collapse() {
    spreadGoal = null
    camera.open = 0
    fit()
  }
  return { fit, collapse, viewBox, snapshot, finishPlacement, get original() { return original }, toggle, expand, select, arrange, position, replace, whenIdle, undo, setBrush,
    get composite() { return scene.composite },
    beginSpread: (e: PointerEvent) => down(e, true), destroy() {
    controller.abort()
    idleListeners.forEach(resolve => resolve())
    observer.disconnect()
    cancelAnimationFrame(frame)
    scene.destroy()
    owned.forEach(image => image.close?.())
  } }
}
