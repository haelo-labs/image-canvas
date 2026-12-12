import test from 'node:test'
import assert from 'node:assert/strict'
import { changeOpening, cssMatrix, draggedIndex, initialCamera, layout, project, unproject, zoomAt } from '../src/canvas/camera.ts'
import { cycleAt, hitsAt, pick, previewIndex, type HitPlane } from '../src/canvas/selection.ts'
import type { Point } from '../src/document/model.ts'

const doc = { width: 1920, height: 1200 }
const size = { width: 1280, height: 512 }
const point = { x: 1237, y: 352 }
function near(a: number, b: number) {
  assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`)
}
function same(p: Point, q: Point) { near(p.x, q.x); near(p.y, q.y) }

test('all layers coincide exactly when flat, preserving scale and center', () => {
  const view = layout(doc, size, initialCamera(), 9)
  assert.deepEqual(view.plane(8), view.plane(0))
  const m = view.plane(3)
  same(project(m, 960, 600), { x: 640, y: 256 })
  near(m.g, 0)
  near(m.h, 0)
  near(m.a, m.e)
  assert.ok(project(m, 0, 0).y >= 0)
})

test('partial drags stay at their amount, reverse, and vary spacing proportionally', () => {
  const camera = initialCamera()
  changeOpening(camera, 100, size.width)
  const opening = camera.open
  const gap = layout(doc, size, camera, 9).spacing
  changeOpening(camera, 100, size.width)
  near(camera.open, 2 * opening)
  near(layout(doc, size, camera, 9).spacing, gap * 2)
  changeOpening(camera, -100, size.width)
  near(camera.open, opening)
  camera.travel = 2
  changeOpening(camera, -500, size.width)
  assert.deepEqual(camera, initialCamera())
})

test('picking inverts CSS perspective including cropped plane offsets at every depth', () => {
  for (const viewport of [size, { width: 390, height: 600 }]) {
    for (const open of [.01, .5, 1]) {
      const view = layout(doc, viewport, { ...initialCamera(), open, travel: -2.7, zoom: 2.4 }, 9)
      for (const index of [0, 3.125, 8]) {
        const m = view.plane(index)
        const rect = { ...doc, x: 520, y: 130 }
        const data = cssMatrix(m, rect).slice(9, -1).split(',').map(Number)
        const x = point.x - rect.x, y = point.y - rect.y
        const w = data[3] * x + data[7] * y + data[15]
        const screen = { x: (data[0] * x + data[4] * y + data[12]) / w,
          y: (data[1] * x + data[5] * y + data[13]) / w }
        same(unproject(m, screen), point)
      }
    }
  }
})

test('expanded camera fits large portraits and normalized CSS planes keep their projection', () => {
  const photo = { width: 4284, height: 5712 }
  for (const viewport of [size, { width: 360, height: 630 }]) {
    const view = layout(photo, viewport, { ...initialCamera(), open: 1 }, 9)
    for (let i = 0; i < 9; i++) {
      const m = view.plane(i)
      const units = photo.height / 1024
      const v = cssMatrix(m, { ...photo, x: 0, y: 0 }, units).slice(9, -1).split(',').map(Number)
      for (const x of [0, photo.width]) for (const y of [0, photo.height]) {
        const w = v[3]*x/units + v[7]*y/units + v[15]
        const p = project(m, x, y)
        near(p.x, (v[0]*x/units + v[4]*y/units + v[12]) / w)
        near(p.y, (v[1]*x/units + v[5]*y/units + v[13]) / w)
        assert.ok(p.x > 8 && p.x < viewport.width - 8 && p.y > 8 && p.y < viewport.height - 8)
      }
    }
  }
})

test('zoom preserves the pointer focal point in both modes and respects limits', () => {
  for (const open of [0, .35, 1]) {
    const camera = { ...initialCamera(), open, x: -11, y: 15 }
    const position = () => project(layout(doc, size, camera, 8).plane(4), point.x, point.y)
    const focal = position()
    zoomAt(camera, 2.5, focal, size)
    same(position(), focal)
    zoomAt(camera, 10, focal, size)
    assert.equal(camera.zoom, 8)
    same(position(), focal)
    zoomAt(camera, 0.001, focal, size)
    assert.equal(camera.zoom, .15)
    same(position(), focal)
  }
})

test('depth drag retains the exact grab point, even when zoomed and traveling', () => {
  const view = layout(doc, size, { ...initialCamera(), open: .79, zoom: 1.67, travel: 1.4 }, 9)
  const start = project(view.plane(2), point.x, point.y)
  for (const slot of [0, 1.1, 2, 4.82, 8]) {
    const pointer = project(view.plane(slot), point.x, point.y)
    if (slot > 2) assert.ok(pointer.x < start.x && pointer.y > start.y)
    near(draggedIndex(view, 2, point, pointer, 9), slot)
  }
})

test('neighbors move only after crossing the half-slot threshold', () => {
  const preview = (from: number, slot: number) => [0, 1, 2, 3].map(i => previewIndex(i, { from, slot }))
  assert.deepEqual(preview(1, 1.49), [0, 1.49, 2, 3])
  assert.deepEqual(preview(1, 2.65), [0, 2.65, 1, 2])
  assert.deepEqual(preview(3, .15), [1, 2, 3, .15])
})

test('transparent pixels and passed planes let clicks through to the next layer', () => {
  const projection = layout(doc, size, initialCamera(), 2).plane(0)
  const plane = (id: string, alpha: number[]) => ({
    texture: { layer: { id, opacity: 1 }, x: 30, y: 40, width: 2, height: 1, canvas: { width: 2, height: 1 }, alpha: Uint8Array.from(alpha) },
    projection, opacity: 1,
  } as HitPlane)
  const front = plane('front', [0, 255]), back = plane('back', [255, 255])
  const hit = (x: number) => pick([back, front], project(projection, x, 40.5))?.id
  assert.equal(hit(30.5), 'back')
  assert.equal(hit(31.5), 'front')
  assert.equal(hit(32.5), undefined)
  assert.equal(hit(29.5), undefined)
  front.texture.width = 20
  front.texture.height = 10
  assert.equal(hit(36), undefined)
  assert.equal(hit(41), 'front')
  assert.equal(hit(49.9), 'front')
  assert.equal(hit(50.01), undefined)
  front.texture.width = 2
  front.texture.height = 1
  front.texture.layer.opacity = .01
  assert.equal(hit(31.5), 'back')
  front.texture.layer.opacity = 1
  front.opacity = 0
  assert.equal(hit(31.5), 'back')
})

test('flat overlaps follow paint order after edits and skip holes at any zoom', () => {
  const projection = layout(doc, size, { ...initialCamera(), x: -135, y: 42, zoom: 2.7 }, 3).plane(0)
  const plane = (id: string, value: number) => ({
    texture: { layer: { id, opacity: 1 }, x: 101, y: 101, width: 8, height: 8, canvas: { width: 8, height: 8 }, alpha: new Uint8Array(64).fill(value) },
    projection, opacity: 1,
  } as HitPlane)
  const base = plane('base', 255), layer = plane('layer', 128), hole = plane('hole', 0)
  const at = project(projection, 101.1, 101.1)
  const ids = hitsAt([base, layer, hole], at).map(h => h.id)
  assert.deepEqual(ids, ['layer', 'base'])
  assert.equal(cycleAt(ids, 'layer'), 'base')
  assert.equal(cycleAt(ids, 'base'), 'layer')
  assert.equal(cycleAt(ids, null), 'layer')
  assert.equal(cycleAt([], 'base'), null)
  assert.equal(pick([layer, base, hole], at)?.id, 'base')
  layer.radius = 3
  assert.equal(pick([base, layer], at)?.id, 'base')
})
