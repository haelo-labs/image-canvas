import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { bindCanvas, type Picker, type ViewInfo } from '../src/canvas/interactions.ts'
import { initialCamera, layout, project, unproject } from '../src/canvas/camera.ts'
import type { Renderer } from '../src/canvas/renderer.ts'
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
  const scene: Renderer = {
    view: c => layout(doc, size, c, count),
    viewport: () => size, grip,
    layers: doc.layers, hits: () => state.hits,
    draw(c, id) {
      state.camera = { ...c }
      state.selected = id
      grip.hidden = !c.open || !id
      return false
    },
    destroy() {}, reorder(next) { scene.layers = [...next.layers] },
  }
  const editor = bindCanvas(host, scene, doc, d => state.edits.push(d), info => state.info = info, picker => state.picker = picker)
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
  return { state, editor, send, click, at, flush }
}

test('click, cycle and context menu use the same ordered hit list, dragging pans over selection', t => {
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
