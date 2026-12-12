import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { zipSync, strToU8 } from 'fflate'
import { parseManifest } from '../src/document/manifest.ts'
import { readArchive, importFile } from '../src/document/import.ts'
import { reorder } from '../src/document/model.ts'

const layer = { id: 'sun', name: 'Sun', file: 'sun.png', width: 40, height: 40 }
const manifest = { version: 1, width: 200, height: 160, layers: [layer] }
const read = (layers: unknown[]) => parseManifest(JSON.stringify({ ...manifest, layers }))

test('loads the shipped archive with unique, ordered layers and real WebP payloads', () => {
  const zip = readFileSync(new URL('../src/assets/last-light.zip', import.meta.url))
  const doc = readArchive(zip)
  assert.equal(doc.width, 1920)
  assert.equal(doc.height, 1200)
  assert.equal(doc.layers.length, 9)
  assert.equal(doc.layers[0].id, 'sky')
  assert.equal(doc.layers.at(-1)?.id, 'forest')
  for (const layer of doc.layers) {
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
