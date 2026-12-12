import test from 'node:test'
import assert from 'node:assert/strict'
import { bindCanvas } from '../src/canvas/interactions.ts'
import { initialCamera, layout, project, type Camera } from '../src/canvas/camera.ts'
import type { Renderer } from '../src/canvas/renderer.ts'
import type { ImageDocument } from '../src/document/model.ts'

test('gesture routing separates open, scroll, pinch, cancellation and committed depth edits', () => {
  const size = { width: 1000, height: 600 }
  const doc = { ...size, name: 'Test', layers: ['a', 'b', 'c'].map(id => ({
    ...size, id, name: id, image: {} as ImageBitmap, x: 0, y: 0, opacity: 1, visible: true,
  })) }
  const host = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ top: 0, left: 0 }),
    style: {}, focus() {}, setPointerCapture() {},
  }) as unknown as HTMLDivElement
  let camera = initialCamera()
  let selected: string | null = null
  let frame: FrameRequestCallback
  const runtime = {
    requestAnimationFrame(fn: FrameRequestCallback) { frame = fn; return 1 },
    cancelAnimationFrame() {},
    matchMedia() { return { matches: true } },
    ResizeObserver: class { observe() {} disconnect() {} },
  }
  Object.assign(globalThis, runtime)
  const edits: ImageDocument[] = []
  const scene: Renderer = {
    view: c => layout(doc, size, c, 3),
    viewport: () => size,
    layers: doc.layers,
    hit: () => camera.open ? { id: 'b', point: { x: 500, y: 300 } } : null,
    draw(c, id) { camera = { ...c }; selected = id; return false },
    destroy() {}, reorder() {},
  }
  const editor = bindCanvas(host, scene, doc, d => edits.push(d), () => {})
  const send = (type: string, attrs: Record<string, unknown> = {}) => {
    host.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), {
      clientX: 500, clientY: 300, button: 0, pointerId: 1, pointerType: 'mouse',
      deltaX: 0, deltaY: 0, deltaMode: 0, ...attrs,
    }))
    frame(performance.now())
  }
  try {
    send('pointerdown')
    send('pointermove', { clientX: 310 })
    send('pointerup', { clientX: 310 })
    assert.equal(camera.open, .5)
    send('wheel', { deltaY: 90 })
    assert.equal(camera.travel, -.5)
    send('wheel', { ctrlKey: true, deltaY: -10 })
    assert.ok(camera.zoom > 1)
    assert.equal(camera.open, .5)
    editor.fit()
    send('pointerdown')
    send('pointerup')
    assert.equal(selected, 'b')
    const front = project(scene.view(camera).plane(2), 500, 300)
    const target = { clientX: front.x, clientY: front.y }
    send('pointerdown')
    send('pointermove', target)
    send('pointercancel')
    assert.equal(edits.length, 0)
    send('pointerdown')
    send('pointermove', target)
    send('pointerup', target)
    assert.deepEqual(edits[0].layers.map(l => l.id), ['a', 'c', 'b'])
    send('pointerdown', { pointerType: 'touch', clientX: 400 })
    send('pointerdown', { pointerType: 'touch', pointerId: 2, clientX: 600 })
    send('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 700 })
    assert.equal(camera.zoom, 1.5)
    assert.equal(edits.length, 1)
  } finally {
    editor.destroy()
    for (const key of Object.keys(runtime)) Reflect.deleteProperty(globalThis, key)
  }
})
