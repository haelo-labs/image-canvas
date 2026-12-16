import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Reconstruction } from '../src/spatial/model.ts'
import { editedGLB } from '../src/spatial/walkExport.ts'

const manifest = '/api/photo360/view/f24b0708-c754-43b1-b54c-b54d82ccb541/scene.json'
const signal = new AbortController().signal
const positions = [{ x: 1, y: 0, z: -5 }, { x: -1, y: 0, z: -8 }]
const scene = { objects: positions.map(origin => ({ origin })) } as Reconstruction
const tail = Buffer.from('0400000042494e0001020304', 'hex')

function fixture() {
  const json = Buffer.from(JSON.stringify({
    asset: { version: '2.0' },
    scene: 0, scenes: [{ nodes: [0, 4] }],
    nodes: [
      { name: 'world', children: [1, 2, 3, 5] },
      { name: 'subject_0', mesh: 0, translation: [0, 0, 1] },
      { name: 'shadow_0', mesh: 1, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 1] },
      { name: 'subject_1', mesh: 2 },
      { name: 'shadow_1', mesh: 3 },
      { name: '環境', mesh: 4 },
    ],
  }))
  const pad = Buffer.alloc((4 - json.length % 4) % 4, 32)
  const header = Buffer.from('676c54460200000000000000000000004a534f4e', 'hex')
  header.writeUInt32LE(header.length + json.length + pad.length + tail.length, 8)
  header.writeUInt32LE(json.length + pad.length, 12)
  return Buffer.concat([header, json, pad, tail])
}

test('unedited walk exports an exact copy using one local binary request', async t => {
  const bytes = fixture()
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(bytes))
  const file = await editedGLB(manifest, scene, positions, signal)
  assert.equal(file.type, 'model/gltf-binary')
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes)
  assert.equal(mock.mock.callCount(), 1)
  const [url, options] = mock.mock.calls[0].arguments
  assert.equal(url, manifest.replace('scene.json', 'scene.glb'))
  assert.equal(options?.mode, 'same-origin')
  assert.equal(options?.redirect, 'error')
  assert.equal(options?.signal, signal)
})

test('walk export moves subjects and shadows together and detaches removed objects', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(fixture()))
  const file = await editedGLB(manifest, scene, [{ x: 1.5, y: 1, z: -7 }, null], signal)
  const bytes = Buffer.from(await file.arrayBuffer())
  const end = 20 + bytes.readUInt32LE(12)
  assert.equal(end % 4, 0)
  assert.equal(bytes.readUInt32LE(8), bytes.length)
  assert.deepEqual(bytes.subarray(end), tail)
  const { nodes, scenes } = JSON.parse(bytes.toString('utf8', 20, end))
  assert.deepEqual(scenes[0].nodes, [0])
  assert.deepEqual(nodes[0].children, [1, 2, 5])
  assert.deepEqual(nodes[1].translation, [0.5, 1, -1])
  assert.deepEqual(nodes[2].matrix.slice(12), [0.5, 1, -1, 1])
  assert.deepEqual(nodes[5], { name: '環境', mesh: 4 })
})

test('walk export translates nodes with baked world coordinates', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(fixture()))
  const file = await editedGLB(manifest, scene, [null, { x: -3, y: 0, z: -4 }], signal)
  const bytes = Buffer.from(await file.arrayBuffer())
  const { nodes } = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)))
  assert.deepEqual(nodes[3].translation, [-2, 0, 4])
  assert.deepEqual(nodes[4].translation, [-2, 0, 4])
})

test('walk export rejects stale placements, broken GLBs and non-local URLs', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(fixture()))
  await assert.rejects(editedGLB('https://example.invalid' + manifest, scene, positions, signal))
  await assert.rejects(editedGLB(manifest, scene, positions, AbortSignal.abort()))
  assert.equal(mock.mock.callCount(), 0)
  await assert.rejects(editedGLB(manifest, scene, [], signal), /saved mesh/)
  mock.mock.mockImplementation(async () => new Response(fixture().subarray(0, 60)))
  await assert.rejects(editedGLB(manifest, scene, positions, signal), /saved mesh/)
})
