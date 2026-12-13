import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { zipSync, strToU8 } from 'fflate'
import { checkSize, parseManifest } from '../src/document/manifest.ts'
import { readArchive, importFile } from '../src/document/import.ts'
import { workingSize } from '../src/document/photo.ts'
import { reorder, setLayerPosition } from '../src/document/model.ts'
import { shiftedTexture, type Texture } from '../src/document/composite.ts'

const layer = { id: 'sun', name: 'Sun', file: 'sun.png', width: 40, height: 40 }
const manifest = { version: 1, width: 200, height: 160, layers: [layer] }
const read = (layers: unknown[]) => parseManifest(JSON.stringify({ ...manifest, layers }))

test('camera photos retain their full size in either orientation and in layered documents', () => {
  for (const [width, height] of [[5712, 4284], [4284, 5712], [5000, 5000]]) {
    checkSize(width, height)
    const doc = parseManifest(JSON.stringify({ ...manifest, width, height, layers: [{ ...layer, width, height }] }))
    assert.deepEqual([doc.width, doc.height, doc.layers[0].width, doc.layers[0].height], [width, height, width, height])
  }
  assert.throws(() => checkSize(5001, 5000), /5001 × 5000.*25 megapixels/)
  assert.throws(() => checkSize(8193, 1000), /8,192 px per side/)
})

test('high resolution sources fit the editing budget without cropping or enlarging', () => {
  for (const [width, height] of [[5712, 4284], [4284, 5712], [8192, 1000], [1, 1]]) {
    assert.deepEqual(workingSize({ width, height }), { width, height })
  }
  for (const [width, height] of [[8064, 6048], [8192, 8192], [12000, 18000], [64000, 12000], [1, 100000]]) {
    const size = workingSize({ width, height })
    checkSize(size.width, size.height)
    assert(size.width <= width && size.height <= height)
    assert(Math.abs(size.width * height - size.height * width) <= Math.max(width, height))
  }
  assert.deepEqual(workingSize({ width: 12000, height: 9000 }, 1280), { width: 1280, height: 960 })
  assert.deepEqual(workingSize({ width: 18000, height: 9000 }), { width: 7071, height: 3535 })
  assert.throws(() => workingSize({ width: 0, height: 600 }))
})

test('the photo importer rejects disguised markup and keeps archive safeguards', async () => {
  await assert.rejects(importFile(new File(['<svg/>'], 'fake.jpg', { type: 'image/jpeg' })), /Unsupported image/)
  const file = new File([], 'large.zip')
  Object.defineProperty(file, 'size', { value: 101 * 1024 * 1024 })
  await assert.rejects(importFile(file), /ZIP under 100/)
})

test('loads the shipped archive with unique, ordered layers and real WebP payloads', () => {
  const zip = readFileSync(new URL('../src/assets/shanghai.zip', import.meta.url))
  const doc = readArchive(zip)
  assert.equal(doc.name, 'Shanghai Crossing')
  assert.deepEqual([doc.width, doc.height], [1536, 2304])
  assert.deepEqual(doc.layers.map(l => l.id), [
    'buildings', 'road', 'tree', 'signal', 'puffer', 'gray-rider', 'scooters', 'street-sign',
    'bike-lane', 'right-rider', 'blue-bike', 'scooter-bag', 'yellow-bike', 'white-jacket',
  ])
  for (const layer of doc.layers) {
    assert(layer.x >= 0 && layer.y >= 0 && layer.x + layer.width <= doc.width && layer.y + layer.height <= doc.height)
    assert.equal(String.fromCharCode(...layer.image.subarray(8, 12)), 'WEBP')
  }
})

test('accepts enclosing folders and preserves offsets, opacity and hidden layers', () => {
  const content = { ...manifest, layers: [layer, { ...layer, id: 'other', opacity: .43, visible: false, x: -7, y: 30 }] }
  const doc = readArchive(zipSync({
    'folder/manifest.json': strToU8(JSON.stringify(content)),
    'folder/sun.png': Uint8Array.of(1, 2, 3),
    '__MACOSX/manifest.json': strToU8('ignored'),
  }))
  const [a, b] = doc.layers
  assert.deepEqual([a.x, a.y, a.opacity, a.visible], [0, 0, 1, true])
  assert.deepEqual([b.x, b.y, b.opacity, b.visible], [-7, 30, .43, false])
  assert.equal(a.image, b.image)
})

test('rejects invalid metadata, unsafe paths and excessive allocations', () => {
  for (const patch of [
    { opacity: -1 }, { opacity: 1.01 }, { width: 0 }, { width: 9999 }, { x: .5 },
    { visible: 'false' }, { file: '../sun.png' }, { file: 'https://host/layer.png' },
    { file: '/root.webp' }, { file: 'sun.jpg' }, { id: '' }, { name: null },
  ]) assert.throws(() => read([{ ...layer, ...patch }]))
  assert.throws(() => read([layer, layer]), /unique ID/)
  assert.throws(() => read([{ ...layer, visible: false }]), /visible/)
  assert.throws(() => read([]))
  assert.throws(() => read(Array.from({ length: 4 }, (_, i) =>
    ({ ...layer, width: 4000, height: 4000, id: String(i) }))), /48 megapixels/)
  assert.throws(() => parseManifest('{'), /JSON/)
})

test('rejects missing layers, ambiguous manifests and mismatched file contents', async () => {
  const json = strToU8(JSON.stringify(manifest))
  assert.throws(() => readArchive(zipSync({ 'manifest.json': json })), /Missing layer/)
  assert.throws(() => readArchive(zipSync({ 'a/manifest.json': json, 'b/manifest.json': json })), /one manifest/)
  await assert.rejects(importFile(new File(['not a picture'], 'pic.png')), /PNG/)
})

test('a depth edit changes the document, preserves all layer data and can be reversed', () => {
  const doc = read([layer, { ...layer, id: 'hill', x: -8 }, { ...layer, id: 'boat', y: 25 }])
  const next = reorder(doc, 'boat', 'sun')
  assert.deepEqual(next.layers.map(l => l.id), ['boat', 'sun', 'hill'])
  assert.deepEqual(doc.layers.map(l => l.id), ['sun', 'hill', 'boat'])
  assert.equal(next.layers[0], doc.layers[2])
  assert.deepEqual(reorder(next, 'boat', 'hill'), doc)
  assert.equal(reorder(doc, 'missing', 'hill'), doc)
  assert.equal(reorder(doc, 'sun', 'sun'), doc)
})

test('one absolute XYZ edit preserves the source, opacity, unrelated layers and hidden order', () => {
  const doc = read([layer, { ...layer, id: 'hidden', visible: false },
    { ...layer, id: 'boat', x: -8, y: 30, opacity: .8 }])
  const next = setLayerPosition(doc, 'boat', { x: 72, y: 14, z: 0 })
  assert.deepEqual(next.layers[0], { ...doc.layers[2], x: 72, y: 14 })
  assert.equal(next.layers[1], doc.layers[0])
  assert.equal(next.layers[2], doc.layers[1])
  assert.equal(doc.layers[2].x, -8)
  assert.equal(setLayerPosition(next, 'boat', { x: 45 }).layers[0].y, 14)
  assert.equal(setLayerPosition(next, 'boat', { z: 2 }).layers[2], next.layers[0])
  for (const invalid of [{}, { y: 14 }, { z: -1 }, { x: 34, z: 3 }, { z: 1.5 }, { x: NaN }, { y: Infinity }]) {
    assert.equal(setLayerPosition(next, 'boat', invalid), next)
  }
  assert.equal(setLayerPosition(doc, 'missing', { z: 1 }), doc)
})

test('an in-bounds move reuses the cropped mask and applies the source offset exactly once', () => {
  const doc = { width: 200, height: 160, name: 'Test', layers: [] }
  const source = { ...layer, image: {} as ImageBitmap, x: 15, y: 25, visible: true, opacity: 1 }
  const texture: Texture = { layer: source, x: 18, y: 30, width: 1, height: 1,
    alpha: Uint8Array.of(255), canvas: {} as HTMLCanvasElement }
  const next = shiftedTexture(texture, { ...source, x: 100, y: 50 }, doc)!
  assert.deepEqual([next.x, next.y], [103, 55])
  assert.equal(next.alpha, texture.alpha)
  assert.equal(next.canvas, texture.canvas)
  assert.deepEqual(shiftedTexture(next, source, doc), texture)
})
