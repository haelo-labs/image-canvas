import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { readArchive } from '../src/document/import.ts'
import { setLayerPosition, type ImageDocument } from '../src/document/model.ts'
import { markSample, prepared } from '../src/spatial/cache.ts'
import { projectedAnchors } from '../src/spatial/projection.ts'
import { shanghai } from '../src/spatial/sample.ts'

function sample(): ImageDocument {
  const zip = readFileSync(new URL('../src/assets/shanghai.zip', import.meta.url))
  const doc = readArchive(zip)
  return { ...doc, layers: doc.layers.map(layer => ({ ...layer, image: {} as ImageBitmap })) }
}

test('only registered street sample bitmaps enable the local preview', () => {
  const doc = sample()
  assert(!prepared(doc))
  markSample(doc)
  assert(prepared(doc))
  assert(!prepared(sample()))
  const replacement = { ...doc.layers[0], image: {} as ImageBitmap }
  assert(!prepared({ ...doc, layers: [replacement, ...doc.layers.slice(1)] }))
  const older = { ...doc, layers: [{ ...replacement, id: 'boat' }] }
  markSample(older)
  assert(!prepared(older))
  assert.throws(() => shanghai(doc, AbortSignal.abort()), { name: 'AbortError' })
})

test('the shipped bike contacts and head project onto the main rider in the photograph', () => {
  const doc = sample()
  markSample(doc)
  const scene = shanghai(doc, new AbortController().signal)
  assert.equal(scene.objects.filter(s => s.kind === 'seated').length, 8)
  for (const name of ['Corner building', 'Plane tree', 'Lane marking', 'Traffic lights', 'Riverside bike lane', 'Sichuan Road'])
    assert(scene.objects.some(s => s.name === name), name)
  for (const s of scene.objects) {
    if (s.kind === 'seated') assert(Math.abs(s.origin.y + 1.48) < 1e-6)
    assert(s.box.x >= 0 && s.box.y >= 0 && s.box.width > 0 && s.box.height > 0)
    assert(s.box.x + s.box.width <= 1 && s.box.y + s.box.height <= 1)
  }
  const main = scene.objects.find(s => s.name === 'White jacket on yellow bike')!
  const anchors = projectedAnchors(scene.original, scene.aspect, main, main.origin)
  for (const [name, x, y] of [
    ['head', 1810, 1890],
    ['wheelFrontLeftContact', 1340, 3075],
    ['wheelRearLeftContact', 1930, 3190],
  ] as const) {
    const p = anchors[name]
    assert(p && Math.hypot(p.x * 2592 - x, p.y * 3888 - y) < 65, name)
  }
})

test('local edits transform the corresponding geometry from its original layer crop', () => {
  const doc = sample()
  markSample(doc)
  const signal = new AbortController().signal
  const scene = shanghai(doc, signal)
  const layer = doc.layers.find(l => l.id === 'white-jacket')!
  const next = setLayerPosition(doc, layer.id, {
    x: layer.x - 100, width: Math.round(layer.width / 2), height: Math.round(layer.height / 2), z: 1,
  })
  assert(prepared(next))
  const changed = shanghai(next, signal)
  const target = scene.objects.findIndex(s => s.name === 'White jacket on yellow bike')
  const after = changed.objects[target], before = scene.objects[target]
  assert(after.origin.x < before.origin.x)
  assert(Math.abs(after.height / before.height - 0.5) < 0.005)
  assert(Math.abs(after.width / before.width - 0.5) < 0.005)
  assert.deepEqual(changed.objects[0].origin, scene.objects[0].origin)
  const hidden = { ...doc, layers: doc.layers.map(l => l === layer ? { ...l, visible: false } : l) }
  assert(!shanghai(hidden, signal).objects.some(s => s.name === before.name))
})
