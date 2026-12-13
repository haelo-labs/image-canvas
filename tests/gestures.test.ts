import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { bindCanvas, type Picker, type ViewInfo } from '../src/canvas/interactions.ts'
import { initialCamera, layout, project, unproject } from '../src/canvas/camera.ts'
import type { Renderer } from '../src/canvas/renderer.ts'
import type { Handle } from '../src/canvas/resize.ts'
import type { ImageDocument } from '../src/document/model.ts'

const size = { width: 1000, height: 600 }
function setup(t: TestContext, count = 3, reduced = true) {
  const doc = { ...size, name: 'Test', layers: ['a', 'b', 'c'].slice(0, count).map(id => ({
    ...size, id, name: id, image: {} as ImageBitmap, x: 0, y: 0, opacity: 1, visible: true,
  })) }
  const host = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ top: 0, left: 0 }),
    clientWidth: size.width, clientHeight: size.height,
    style: {}, focus() {}, setPointerCapture() {},
  }) as unknown as HTMLDivElement
  const state = {
    camera: initialCamera(), selected: null as string | null, edits: [] as ImageDocument[],
    preview: null as ImageDocument | null,
    info: {} as ViewInfo, picker: null as Picker | null, hits: count > 1 ? ['b', 'a'] : ['a'],
  }
  let frame: FrameRequestCallback | null = null
  let now = 0
  const runtime = {
    requestAnimationFrame(fn: FrameRequestCallback) { frame = fn; return 1 },
    cancelAnimationFrame() { frame = null },
    matchMedia() { return { matches: reduced } },
    ResizeObserver: class { observe() {} disconnect() {} },
  }
  Object.assign(globalThis, runtime)
  const grip = { hidden: true } as HTMLDivElement
  let layers = doc.layers
  const scene: Renderer = {
    composite: {} as HTMLCanvasElement,
    view: c => layout(doc, size, c, count),
    viewport: () => size, grip,
    bounds: layer => layer,
    handleAt: target => (target as { handle?: Handle })?.handle,
    get layers() { return layers }, hits: () => state.hits,
    draw(c, id, _move, _pointer, preview) {
      state.camera = { ...c }
      state.selected = id
      state.preview = preview
      grip.hidden = !c.open || !id
      return false
    },
    destroy() {}, apply(next) { layers = [...next.layers]; return true },
  }
  const batches: { doc: ImageDocument; changes: Map<string, ImageDocument> }[] = []
  const editor = bindCanvas(host, scene, doc, d => state.edits.push(d), info => state.info = info,
    picker => state.picker = picker, (doc, changes) => batches.push({ doc, changes }))
  t.after(() => {
    editor.destroy()
    for (const key of Object.keys(runtime)) Reflect.deleteProperty(globalThis, key)
  })
  function flush(elapsed = 0) {
    now += elapsed
    const callback = frame
    frame = null
    callback?.(now)
  }
  function send(type: string, attrs: Record<string, unknown> = {}, delay = 16) {
    now += delay
    const event = Object.assign(new Event(type, { cancelable: true }), {
      clientX: 500, clientY: 300, button: 0, pointerId: 1, pointerType: 'mouse',
      deltaX: 0, deltaY: 0, deltaMode: 0, ...attrs,
    })
    Object.defineProperty(event, 'timeStamp', { value: now })
    if (attrs.onGrip) Object.defineProperty(event, 'target', { value: grip })
    if (attrs.handle) Object.defineProperty(event, 'target', { value: { handle: attrs.handle } })
    host.dispatchEvent(event)
    flush()
    return event
  }
  const click = (attrs = {}) => { send('pointerdown', attrs); send('pointerup', attrs) }
  function at(slot: number) {
    const p = project(scene.view(state.camera).plane(slot), 500, 300)
    return { clientX: p.x, clientY: p.y }
  }
  flush()
  return { state, editor, send, click, at, flush, batches }
}

test('click, cycle and context menu use the same ordered hit list, dragging through a hole pans', t => {
  const { state, send, click, editor, flush } = setup(t)
  send('pointerdown')
  send('pointerup', { clientX: 503 })
  assert.equal(state.selected, 'b')
  click({ altKey: true })
  assert.equal(state.selected, 'a')
  assert.ok(send('contextmenu').defaultPrevented)
  assert.deepEqual(state.picker?.items.map(i => i.id), ['b', 'a'])
  editor.select('b')
  flush()
  assert.equal(state.picker, null)
  state.hits = ['a']
  send('pointerdown')
  send('pointermove', { clientX: 310, clientY: 250, shiftKey: true })
  send('pointerup', { clientX: 310, clientY: 250 })
  assert.deepEqual(state.camera, { ...initialCamera(), x: -190, y: -50 })
  assert.equal(state.selected, 'b')
  state.hits = []
  click()
  assert.equal(state.selected, null)
  assert.equal(state.edits.length, 0)
})

test('dragging a selected flat layer uses document pixels at any zoom and commits once', t => {
  const { state, send, click, editor, flush } = setup(t)
  click()
  send('keydown', { key: '=' })
  send('wheel', { deltaX: 16, deltaY: 28 })
  const before = state.camera
  const { scale } = layout(size, size, before, 3)
  send('pointerdown')
  send('pointermove', { clientX: 537, clientY: 278 })
  assert.equal(state.preview?.layers[1].x, Math.round(37 / scale))
  assert.equal(state.preview?.layers[1].y, Math.round(-22 / scale))
  assert.equal(state.edits.length, 0)
  send('pointerup', { clientX: 571, clientY: 263 })
  assert.equal(state.edits.length, 1)
  const moved = state.edits[0].layers[1]
  assert.deepEqual([moved.id, moved.x, moved.y], ['b', Math.round(71 / scale), Math.round(-37 / scale)])
  assert.equal(state.preview, null)
  assert.deepEqual(state.camera, before)
  editor.toggle()
  flush()
  editor.arrange(0)
  flush()
  assert.equal(state.edits[1].layers[0], moved)
  editor.toggle()
  flush()
  assert.equal(state.info.slot, 0)
  assert.equal(state.selected, 'b')
  assert.deepEqual(state.camera, before)
})

test('Shift after press locks one axis, Space and middle-button drags always pan', t => {
  const { state, click, send } = setup(t)
  click()
  send('pointerdown')
  send('pointermove', { clientX: 556, clientY: 325 })
  send('pointerup', { clientX: 556, clientY: 325, shiftKey: true })
  const first = state.edits[0].layers[1]
  assert.equal(first.y, 0)
  assert.ok(first.x > 0)
  send('pointerdown')
  send('pointerup', { clientX: 510, clientY: 256, shiftKey: true })
  const second = state.edits[1].layers[1]
  assert.equal(first.x, second.x)
  assert.ok(second.y < 0)
  send('keydown', { key: ' ' })
  send('pointerdown')
  send('pointerup', { clientX: 410, clientY: 330 })
  send('keyup', { key: ' ' })
  send('pointerdown', { button: 1 })
  send('pointerup', { clientX: 430, clientY: 345 })
  assert.deepEqual(state.camera, { ...initialCamera(), x: -160, y: 75 })
  assert.equal(state.edits.length, 2)
})

test('an overlapped selection can move behind another layer, and a tap still picks the front', t => {
  const { state, click, send } = setup(t)
  click()
  click({ altKey: true })
  assert.equal(state.selected, 'a')
  send('pointerdown')
  send('pointerup', { clientX: 8888, clientY: -999 })
  const layer = state.edits[0].layers[0]
  assert.deepEqual([layer.id, layer.x, layer.y], ['a', 499, -300])
  assert.equal(state.selected, 'a')
  click()
  assert.equal(state.selected, 'b')
})

test('interrupting an XY drag discards its preview without adding an undo step', t => {
  const { state, click, send, editor } = setup(t)
  click()
  for (const type of ['pointercancel', 'lostpointercapture', 'keydown', 'blur', 'wheel', 'pointerdown']) {
    send('pointerdown', { pointerType: 'touch' })
    send('pointermove', { clientX: 560, pointerType: 'touch' })
    assert.ok(state.preview)
    assert.equal(editor.position('b', { z: 0 }), false)
    send(type, { pointerId: type === 'pointerdown' ? 2 : 1, ctrlKey: type === 'wheel', deltaY: -20, key: 'Escape' })
    assert.equal(state.preview, null)
    send('pointerup', { pointerId: 2 })
    send('pointerup', { clientX: 560 })
    assert.equal(state.selected, 'b')
    assert.equal(state.edits.length, 0)
  }
  send('keydown', { key: 'z', metaKey: true })
  assert.equal(state.edits.length, 0)
})

test('combined placement and depth changes undo and redo independently of camera navigation', t => {
  const { state, send, editor, click, flush } = setup(t)
  click()
  assert.equal(editor.position('b', { x: 70, y: -8, z: 0 }), true)
  flush()
  assert.equal(state.info.slot, 0)
  editor.arrange(2)
  flush()
  assert.equal(state.info.slot, 2)
  send('wheel', { deltaX: 11, deltaY: 5 })
  const step = (shiftKey = false) => send('keydown', { key: 'z', ctrlKey: true, shiftKey })
  step()
  assert.equal(state.info.slot, 0)
  assert.equal(state.edits.at(-1)?.layers[0].x, 70)
  step()
  assert.equal(state.info.slot, 1)
  assert.equal(state.edits.at(-1)?.layers[1].x, 0)
  step(true)
  assert.equal(state.edits.at(-1)?.layers[0].y, -8)
  assert.equal(editor.position('b', { y: 56 }), true)
  step(true)
  assert.equal(state.info.slot, 0)
  assert.equal(state.edits.at(-1)?.layers[0].y, 56)
  assert.equal(state.selected, 'b')
  assert.deepEqual(state.camera, { ...initialCamera(), x: -11, y: -5 })
})

test('drag and wheel share pan axes, Shift adjusts separation, Alt travels without moving the viewport', t => {
  const { state, send, click } = setup(t)
  click()
  send('wheel', { deltaX: 18, deltaY: -10 })
  send('pointerdown', { shiftKey: true })
  send('pointerup', { clientX: 310, clientY: 420 })
  assert.deepEqual(state.camera, { ...initialCamera(), x: -18, y: 10, open: .5 })
  send('wheel', { deltaY: 90, altKey: true })
  assert.equal(state.camera.travel, -.5)
  send('wheel', { deltaY: 10 })
  assert.equal(state.camera.y, 10)
  send('wheel', { deltaX: -22, deltaY: 18 }, 80)
  assert.deepEqual(state.camera, { ...initialCamera(), travel: -.5, open: .5, x: 4, y: -8 })
  send('wheel', { deltaX: 95, deltaY: 1, shiftKey: true })
  assert.equal(state.camera.open, .75)
  send('wheel', { deltaY: -285, shiftKey: true })
  assert.deepEqual(state.camera, { ...initialCamera(), x: 4, y: -8 })
  assert.equal(state.selected, 'b')
  assert.equal(state.edits.length, 0)
})

test('pinch takes priority over other modifiers and preserves the focal pixel in both views', t => {
  const { state, send, editor, flush } = setup(t)
  const point = { x: 650, y: 241 }
  const plane = () => layout(size, size, state.camera, 3).plane(2)
  for (const open of [0, 1]) {
    if (open) { editor.toggle(); flush() }
    const pixel = unproject(plane(), point)
    for (const deltaY of [-8, -100, 100, 8]) {
      const before = state.camera.zoom
      const event = send('wheel', { ctrlKey: true, shiftKey: true, altKey: true,
        deltaY, clientX: point.x, clientY: point.y })
      assert.ok(event.defaultPrevented)
      assert.equal(state.camera.zoom > before, deltaY < 0)
      const after = project(plane(), pixel.x, pixel.y)
      assert.ok(Math.hypot(after.x - point.x, after.y - point.y) < 1e-6)
      assert.equal(state.camera.open, open)
      assert.equal(state.camera.travel, 0)
    }
    send('wheel', { metaKey: true, deltaY: 3, deltaMode: 1 })
    assert.ok(state.camera.zoom < 1)
    editor.fit()
    flush()
  }
})

test('only the grip commits a depth drag and selection follows the layer through collapse and fit', t => {
  const { state, send, click, editor, flush, at } = setup(t)
  click()
  editor.toggle()
  flush()
  assert.equal(state.info.hasGrip, true)
  for (const attrs of [{}, { button: 1, onGrip: true }]) {
    send('pointerdown', { ...at(1), ...attrs })
    send('pointerup', at(2))
    assert.ok(state.camera.x < 0)
    assert.equal(state.edits.length, 0)
    editor.fit()
    flush()
  }
  send('pointerdown', { ...at(1), onGrip: true })
  send('pointermove', at(2))
  assert.equal(state.info.slot, 2)
  assert.equal(state.edits.length, 0)
  send('pointerup', at(2))
  assert.deepEqual(state.edits[0].layers.map(l => l.id), ['a', 'c', 'b'])
  editor.toggle()
  flush()
  assert.equal(state.info.hasGrip, false)
  assert.equal(state.info.slot, 2)
  assert.equal(state.selected, 'b')
  send('keydown', { key: 'ArrowDown', shiftKey: true })
  assert.deepEqual(state.edits[1].layers.map(l => l.id), ['a', 'b', 'c'])
  send('keydown', { key: '0' })
  assert.equal(state.selected, 'b')
})

test('interrupting a depth preview never edits on release', t => {
  const { state, send, click, editor, flush, at } = setup(t)
  click()
  editor.toggle()
  flush()
  for (const interrupt of ['pointercancel', 'lostpointercapture', 'blur', 'keydown', 'wheel']) {
    send('pointerdown', { ...at(1), onGrip: true })
    send('pointermove', at(2))
    assert.ok(state.info.moving)
    send(interrupt, { key: 'Escape', ctrlKey: interrupt === 'wheel', deltaY: -15 })
    send('pointerup', at(2))
    assert.equal(state.edits.length, 0)
    assert.equal(state.selected, 'b')
    assert.equal(state.info.moving, false)
  }
})

test('a second touch turns a pending edit into a pinch without a stray click on release', t => {
  const { state, send, click, editor, flush } = setup(t)
  click()
  editor.toggle()
  flush()
  const touch = { pointerType: 'touch' }
  send('pointerdown', { ...touch, onGrip: true })
  send('pointermove', { ...touch, clientX: 400 })
  assert.ok(state.info.moving)
  send('pointerdown', { ...touch, pointerId: 2, clientX: 600 })
  send('pointermove', { ...touch, pointerId: 2, clientX: 700 })
  assert.equal(state.camera.zoom, 1.5)
  assert.equal(state.camera.x, 50)
  send('pointerup', { ...touch, pointerId: 2 })
  send('pointerup', touch)
  assert.equal(state.selected, 'b')
  assert.equal(state.edits.length, 0)
})

test('panning during an animated toggle keeps the intended endpoint and selection', t => {
  const { state, send, click, editor, flush } = setup(t, 3, false)
  click()
  for (const goal of [1, 0]) {
    editor.toggle()
    flush(16)
    assert.ok(state.camera.open > 0 && state.camera.open < 1)
    send('pointerdown')
    send('pointerup', { clientX: 550, clientY: 315 })
    for (let frame = 0; frame < 35; frame++) {
      const previous = state.camera.open
      flush(16)
      assert.ok(goal ? previous <= state.camera.open : previous >= state.camera.open)
    }
    assert.equal(state.camera.open, goal)
    assert.equal(state.selected, 'b')
  }
  assert.deepEqual(state.camera, { ...initialCamera(), x: 100, y: 30 })
  assert.equal(state.edits.length, 0)
})

test('single images cannot expand or reorder and still accept diagonal pans', t => {
  const { state, send, click } = setup(t, 1)
  click()
  send('keydown', { key: 'ArrowLeft', shiftKey: true })
  send('pointerdown')
  send('pointerup', { clientX: 400, clientY: 360 })
  assert.deepEqual(state.camera, { ...initialCamera(), x: -100, y: 60 })
  assert.equal(state.edits.length, 0)
})

test('zoomed resize previews use the original dimensions, commit once and survive a depth edit', t => {
  const { state, click, send, editor, flush } = setup(t)
  click()
  send('keydown', { key: '=' })
  const before = state.camera
  const { scale } = layout(size, size, before, 3)
  const start = { clientX: 325, clientY: 224 }
  const end = { clientX: 325 + 200 * scale, clientY: 224 + 120 * scale }
  send('pointerdown', { ...start, handle: 'se' })
  send('pointermove', { clientX: 359, clientY: 267 })
  send('pointermove', end)
  assert.equal(state.info.dimensions, '1200 × 720 px')
  assert.equal(state.edits.length, 0)
  send('pointerup', end)
  assert.equal(state.edits.length, 1)
  const layer = state.edits[0].layers[1]
  assert.deepEqual([layer.width, layer.height, layer.x, layer.y], [1200, 720, 0, 0])
  assert.deepEqual(state.camera, before)
  assert.equal(state.info.dimensions, undefined)
  editor.toggle()
  flush()
  editor.arrange(0)
  flush()
  assert.equal(state.edits[1].layers[0], layer)
  send('keydown', { key: 'z', metaKey: true })
  send('keydown', { key: 'z', metaKey: true })
  assert.equal(state.edits.at(-1)?.layers[1].width, size.width)
  send('keydown', { key: 'z', ctrlKey: true, shiftKey: true })
  assert.equal(state.edits.at(-1)?.layers[1], layer)
  assert.equal(state.selected, 'b')
})

test('handles take Shift and Option before canvas gestures, while Space and middle-button pan take priority', t => {
  const { state, click, send } = setup(t)
  click()
  const mods = { shiftKey: true, altKey: true }
  send('pointerdown', { handle: 'nw', ...mods })
  send('pointerup', { clientX: 454, clientY: 300, ...mods })
  const resized = state.edits[0].layers[1]
  assert.deepEqual([resized.x, resized.y, resized.width, resized.height], [-50, 0, 1100, 600])
  assert.deepEqual(state.camera, initialCamera())
  send('keydown', { key: ' ' })
  send('pointerdown', { handle: 'se' })
  send('pointerup', { clientX: 556 })
  send('keyup', { key: ' ' })
  send('pointerdown', { button: 1, handle: 'w' })
  send('pointerup', { clientY: 330 })
  assert.deepEqual(state.camera, { ...initialCamera(), x: 56, y: 30 })
  assert.equal(state.edits.length, 1)
})

test('tapping a handle and interrupting a resize leave the selection and history unchanged', t => {
  const { state, send, click } = setup(t)
  click()
  click({ handle: 'w' })
  for (const type of ['pointercancel', 'keydown', 'lostpointercapture', 'blur', 'wheel', 'pointerdown']) {
    send('pointerdown', { handle: 'w' })
    send('pointermove', { clientX: 565 })
    assert.ok(state.preview)
    send(type, { key: 'Escape', pointerId: type === 'pointerdown' ? 2 : 1, ctrlKey: type === 'wheel', deltaY: 4 })
    send('pointerup', { pointerId: 2 })
    send('pointerup', { clientX: 565 })
    assert.equal(state.preview, null)
    assert.equal(state.selected, 'b')
    assert.equal(state.edits.length, 0)
  }
})

test('a single image can be resized, then moved without exposing depth controls', t => {
  const { state, send, click } = setup(t, 1)
  click()
  send('pointerdown', { handle: 'e' })
  send('pointerup', { clientX: 408, clientY: 400 })
  send('pointerdown')
  send('pointerup', { clientX: 546, clientY: 300 })
  const layer = state.edits.at(-1)!.layers[0]
  assert.deepEqual([layer.width, layer.height, layer.x, layer.y], [900, 600, 50, 0])
  assert.equal(state.info.hasGrip, false)
  assert.deepEqual(state.camera, initialCamera())
})

test('atomic replacements update the plane count and cannot override newer geometry',t=>{
  const {editor,state,flush,send} = setup(t,1)
  editor.position('a',{width:800})
  const before = state.edits.at(-1)!
  const parts = {...before,layers:[...before.layers,{...before.layers[0],id:'b',name:'B'}]}
  assert(editor.replace(before,parts,'b',true))
  flush()
  assert.equal(state.info.count,2)
  assert.equal(state.selected,'b')
  assert(state.info.expanded)
  assert(!editor.replace(before,parts))
  editor.undo()
  flush()
  assert.equal(state.info.count,1)
  assert(!state.info.expanded)
  assert.equal(state.selected,null)
  editor.undo(true)
  flush()
  assert.equal(state.info.count,2)
  send('pointerdown')
  assert(!editor.replace(parts,before))
  send('pointerup')
  editor.position('b',{x:20})
  assert(!editor.replace(parts,before))
})

test('a finished result waits for navigation without applying over a newer edit', async t => {
  const { editor, state, send } = setup(t, 1)
  editor.position('a', { width: 800 })
  const base = state.edits.at(-1)!
  const result = { ...base, layers: [...base.layers, { ...base.layers[0], id: 'b' }] }
  const gate = new AbortController()
  send('pointerdown', { button: 1 })
  const apply = editor.whenIdle(gate.signal)!.then(() => editor.replace(base, result, 'b', true))
  send('pointermove', { clientX: 450 })
  assert.equal(state.edits.length, 1)
  send('pointerup', { clientX: 450 })
  assert(await apply)
  assert.equal(state.edits.length, 2)
  send('pointerdown')
  const aborted = editor.whenIdle(gate.signal)
  gate.abort()
  await aborted
  send('pointerup')
  assert.equal(editor.whenIdle(new AbortController().signal), undefined)
  assert(!editor.replace(base, result))
})

test('Backspace removes only a selected layer, supports undo and protects the last layer', t => {
  const { state, send, click, editor, flush } = setup(t, 2)
  send('keydown', { key: 'Backspace' })
  click()
  send('keydown', { key: 'Backspace', repeat: true })
  send('keydown', { key: 'Backspace', isComposing: true })
  send('keydown', { key: 'Backspace', ctrlKey: true })
  assert.equal(state.edits.length, 0)
  assert.ok(send('keydown', { key: 'Backspace' }).defaultPrevented)
  assert.deepEqual(state.edits[0].layers.map(l => l.id), ['a'])
  assert.equal(state.selected, null)
  editor.select('a')
  send('keydown', { key: 'Delete' })
  assert.equal(state.edits.length, 1)
  editor.undo()
  flush()
  assert.equal(state.info.count, 2)
  editor.select('b')
  assert.ok(send('keydown', { key: 'Delete' }).defaultPrevented)
  assert.equal(state.info.count, 1)
})

test('moves and resizes wait for deselection and share the last placement undo step', t => {
  const { editor, flush, batches, state } = setup(t)
  const original = editor.original
  editor.select('b')
  editor.position('b', { x: 40 })
  flush()
  editor.position('b', { width: 700 })
  flush()
  assert.equal(batches.length, 0)
  editor.select('a')
  flush()
  assert.equal(batches.length, 1)
  const { doc, changes } = batches[0]
  assert.equal(changes.get('b'), original)
  assert.equal(doc.layers[1].width, 700)
  const finished = { ...doc, name: 'relit' }
  assert.ok(editor.finishPlacement(doc, finished))
  assert.ok(!editor.finishPlacement(doc, finished))
  editor.undo()
  flush()
  assert.equal(state.edits.at(-1)?.layers[1].width, 1000)
  editor.undo(true)
  flush()
  assert.equal(state.edits.at(-1), finished)
  assert.equal(editor.original, original)
  assert.equal(batches.length, 1)
})

test('depth changes wait for collapse, even with the layer still selected', t => {
  const { editor, flush, batches } = setup(t)
  editor.toggle()
  editor.select('b')
  flush()
  editor.arrange(2)
  flush()
  assert.equal(batches.length, 0)
  editor.toggle()
  flush()
  assert.equal(batches.length, 1)
  assert.equal(batches[0].doc.layers[2].id, 'b')
  editor.select(null)
  flush()
  assert.equal(batches.length, 1)
})

test('scene lighting follows placement history and clears stale reflections when the layout changes', t => {
  const { editor, state, flush, send, batches } = setup(t)
  const base = editor.original
  const lit = {
    ...base,
    layers: base.layers.map(l => ({ ...l, light: { field: 'scene-' + l.id } })),
  }
  assert.ok(editor.finishPlacement(base, lit))
  editor.select('b')
  editor.position('b', { x: 45 })
  flush()
  assert.ok(state.edits.at(-1)?.layers.every(l => !l.light?.field))
  editor.position('b', { x: 0 })
  editor.select(null)
  flush()
  assert.equal(state.edits.at(-1)?.layers, lit.layers)
  assert.equal(batches.length, 0)
  editor.toggle()
  flush()
  editor.position('a', { z: 1 })
  editor.position('b', { z: 1 })
  editor.toggle()
  flush()
  assert.equal(state.edits.at(-1)?.layers, lit.layers)
  assert.equal(batches.length, 0)
  editor.select('b')
  editor.arrange(0)
  flush()
  assert.ok(state.edits.at(-1)?.layers.every(l => !l.light?.field))
  editor.undo()
  flush()
  assert.equal(state.edits.at(-1)?.layers, lit.layers)
  send('keydown', { key: 'Backspace' })
  assert.ok(state.edits.at(-1)?.layers.every(l => !l.light?.field))
  editor.undo()
  flush()
  assert.equal(state.edits.at(-1)?.layers, lit.layers)
  assert.equal(batches.length, 0)
})

test('reversed and undone placements do not start a lighting pass', t => {
  const { editor, flush, batches } = setup(t)
  editor.select('b')
  editor.position('b', { x: 90 })
  editor.position('b', { x: 0 })
  editor.select(null)
  flush()
  editor.select('a')
  editor.position('a', { y: 80 })
  editor.undo()
  editor.select(null)
  flush()
  assert.equal(batches.length, 0)
})

test('a recovery snapshot bounds both history stacks without pruning live undo or redo', t => {
  const { editor, flush } = setup(t)
  editor.select('b')
  for (let x = 1; x <= 50; x++) editor.position('b', { x })
  for (let i = 0; i < 25; i++) editor.undo()
  flush()
  const copy = editor.snapshot()
  assert.equal(copy.original, editor.original)
  assert.equal(copy.selected, 'b')
  assert.equal(copy.past.length, 20)
  assert.equal(copy.future.length, 20)
  assert.equal(copy.past.at(-1)?.layers[1].x, 24)
  assert.equal(copy.future.at(-1)?.layers[1].x, 26)
  for (let i = 0; i < 25; i++) editor.undo(true)
  assert.equal(editor.snapshot().past.at(-1)?.layers[1].x, 49)
  assert.equal(copy.future.length, 20)
})

test('even a one-pixel transform on a single image settles once, without a local lighting edit', t => {
  const { editor, flush, batches, state, send } = setup(t, 1)
  editor.select('a')
  editor.position('a', { width: 999 })
  flush()
  assert.equal(batches.length, 0)
  send('keydown', { key: 'Escape' })
  assert.equal(batches.length, 1)
  assert.equal(batches[0].doc, state.edits[0])
  assert.equal(batches[0].changes.get('a'), editor.original)
  assert.equal(state.edits[0].layers[0].shadow, undefined)
  assert.equal(state.edits[0].layers[0].light, undefined)
  editor.select(null)
  flush()
  assert.equal(state.edits.length, 1)
  assert.equal(batches.length, 1)
})

test('deselecting in the expanded stack settles a reorder without waiting or repeating on collapse', t => {
  const { editor, flush, batches } = setup(t)
  editor.select('b')
  editor.toggle()
  flush()
  editor.arrange(2)
  flush()
  assert.equal(batches.length, 0)
  editor.select(null)
  flush()
  assert.equal(batches.length, 1)
  editor.toggle()
  flush()
  assert.equal(batches.length, 1)
})
