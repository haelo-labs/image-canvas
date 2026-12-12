import test from 'node:test'
import assert from 'node:assert/strict'
import { contentBounds, handles, resizeRect, type Handle } from '../src/canvas/resize.ts'
import { sourceCrop, type Texture } from '../src/document/composite.ts'
import { setLayerPosition } from '../src/document/model.ts'

const layer = { x: 100, y: 200, width: 400, height: 200 }
const crop = { x: .125, y: .25, width: .75, height: .5 }
const box = contentBounds(layer, crop)

test('each handle resizes around its opposite visible corner or edge, excluding transparent padding', () => {
  assert.deepEqual(box, { x: 150, y: 250, width: 300, height: 100 })
  for (const handle of Object.keys(handles) as Handle[]) {
    const [hx, hy] = handles[handle]
    const rect = resizeRect(layer, box, handle, { x: hx * 150, y: hy * 50 })
    const after = contentBounds(rect, crop)
    assert.equal(after.width, hx ? 450 : 300)
    assert.equal(after.height, hy ? 150 : 100)
    assert.equal(after.x, hx === -1 ? 0 : box.x)
    assert.equal(after.y, hy === -1 ? 200 : box.y)
  }
})

test('corner scaling preserves proportions, Shift inverts the constraint, and Option anchors the center', () => {
  const d = { x: 120, y: 0 }
  const corner = resizeRect(layer, box, 'se', d)
  assert.equal(corner.width, corner.height * 2)
  const free = resizeRect(layer, box, 'se', d, true)
  assert.deepEqual(contentBounds(free, crop), { ...box, width: 420 })
  const edge = resizeRect(layer, box, 'e', d, true)
  assert.equal(edge.width, edge.height * 2)
  assert.equal(edge.y + edge.height / 2, layer.y + layer.height / 2)
  const centered = resizeRect(layer, box, 'nw', { x: -75, y: -25 }, false, true)
  assert.deepEqual(contentBounds(centered, crop), { x: 75, y: 225, width: 450, height: 150 })
})

test('shrinking through the opposite handle keeps positive dimensions and does not flip the bitmap', () => {
  for (const handle of Object.keys(handles) as Handle[]) {
    const [hx, hy] = handles[handle]
    const next = resizeRect(layer, box, handle, { x: -900 * hx, y: -900 * hy })
    assert.ok(next.width > 0 && next.height > 0)
    assert.ok(next.width <= layer.width && next.height <= layer.height)
    assert.deepEqual(resizeRect(layer, box, handle, { x: 0, y: 0 }), layer)
  }
})

test('resizing keeps source data, depth and normalized content bounds independent of placement', () => {
  const original = { ...layer, id: 'a', name: 'A', visible: true, opacity: 1, image: { width: 400, height: 200 } as ImageBitmap }
  const doc = { width: 800, height: 600, name: 'Artwork', layers: [original, { ...original, id: 'b' }] }
  assert.deepEqual(sourceCrop({ ...box, layer: original } as Texture, doc), crop)
  const resized = setLayerPosition(doc, 'a', { width: 800, height: 400, x: -125 })
  assert.equal(resized.layers[0].image, original.image)
  assert.equal(resized.layers[1], doc.layers[1])
  assert.equal(original.width, 400)
  assert.deepEqual(contentBounds(resized.layers[0], crop), { x: -25, y: 300, width: 600, height: 200 })
  for (const invalid of [{ width: 0 }, { width: 1.5 }, { height: -1 }, { height: Infinity }]) {
    assert.equal(setLayerPosition(doc, 'a', invalid), doc)
  }
})
