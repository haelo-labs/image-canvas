import assert from 'node:assert/strict'
import test from 'node:test'
import {
  Box3, BoxGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, SphereGeometry,
  Texture, Vector3,
} from 'three'
import { changes, constrain } from '../src/spatial/model.ts'
import { localMesh, proxy } from '../src/spatial/projection.ts'
import { movedSilhouettes } from '../src/spatial/silhouette.ts'
import { silhouetteIoU, visibility } from '../src/spatial/visibility.ts'
import { adaptVolumeScene, loadVolumeScene } from '../src/spatial/volumeScene.ts'

const meta = {
  eye: [0, 1, 0], target: [0, 1, -6], aspect: 1.5, horizon: 0.47, principalX: 0.52,
  fov: 2 * Math.atan(0.5) * 180 / Math.PI, subjects: [{ name: 'Vase' }],
}

function fixture() {
  const root = new Group()
  const transform = new Group()
  transform.position.set(0.1, 0, -6)
  root.add(transform)
  const texture = new Texture()
  const material = new MeshStandardMaterial({ map: texture, vertexColors: true })
  const subject = new Mesh(new BoxGeometry(1, 2, 1), material)
  subject.name = 'subject_0'
  subject.position.y = 1
  const shadow = new Mesh(new PlaneGeometry(4, 4), new MeshBasicMaterial())
  shadow.name = 'shadow_0'
  shadow.rotation.x = -Math.PI / 2
  const wall = new Mesh(new BoxGeometry(12, 4, 1), material)
  wall.name = 'wall_0'
  wall.position.set(0, 2, -8)
  transform.add(subject, shadow, wall)
  return { root, subject, shadow, wall, texture }
}

test('360° import preserves camera, colors and poses with independent translation and deletion', () => {
  const { root, subject, shadow, wall, texture } = fixture()
  const { data, models, environment, dispose } = adaptVolumeScene(root, meta)
  const s = data.objects[0]
  const model = models[0]
  assert.equal(s.name, 'Vase')
  assert.equal(data.silhouettes, undefined)
  assert(Math.abs(data.focal - 1) < 1e-10)
  assert.deepEqual(data.original.eye, { x: 0, y: 1, z: 0 })
  assert.equal(data.original.horizon, meta.horizon)
  assert.equal(data.original.principalX, meta.principalX)
  assert.deepEqual([s.width, s.height, s.depth], [1, 2, 1])
  assert.deepEqual(proxy(s).anchors.base, { x: 0, y: 0, z: 0 })
  assert.equal(model.proxy.children[0], subject)
  assert.equal(model.group.children[1], shadow)
  assert.equal(environment.getObjectByName('wall_0'), wall)
  assert.equal(environment.getObjectByName('subject_0'), undefined)
  assert.equal(model.triangles, 12)
  assert(subject.material instanceof MeshBasicMaterial)
  assert.equal(subject.material.vertexColors, true)
  assert.equal(subject.material.map, texture)
  assert.equal(subject.castShadow, true)
  assert.equal(shadow.castShadow, false)
  assert.equal(wall.receiveShadow, true)
  assert.deepEqual(new Box3().setFromObject(model.proxy, true).min.toArray(), [-0.4, 0, -6.5])
  assert(Math.abs(s.box.width - 1 / (5.5 * meta.aspect)) < 1e-6)
  assert.deepEqual(changes(data, [s.origin]), [])
  const dest = constrain(data, s, { ...s.origin, x: 1.25 })
  model.group.position.copy(dest)
  assert.deepEqual(subject.getWorldPosition(new Vector3()).toArray(), [1.25, 1, -6])
  assert.deepEqual(shadow.getWorldPosition(new Vector3()).toArray(), [1.25, 0, -6])
  assert.deepEqual(wall.getWorldPosition(new Vector3()).toArray(), [0.1, 2, -14])
  const movement = changes(data, [dest])[0]
  assert(movement.action === 'move' && movement.target.x > s.box.x)
  assert.equal(changes(data, [null])[0].action, 'remove')
  dispose()
})

test('360° edits carry predicted source pixels beyond the projected mesh with the correct subject', () => {
  const { root, subject } = fixture()
  const second = subject.clone()
  second.name = 'subject_1'
  second.position.x += 2
  subject.parent!.add(second)
  const { data, dispose } = adaptVolumeScene(root, {
    ...meta, subjects: [{}, {}],
    // Same cross-row fixture as scripts/photo360/test_geometry.py.
    silhouettes: { width: 3, height: 2, runs: [17, 16, 34, 17, 16] },
  })
  assert.deepEqual(data.silhouettes, { width: 3, height: 2, ids: Uint8Array.of(1, 0, 2, 2, 1, 0) })
  const positions = data.objects.map(s => ({ ...s.origin }))
  positions[0].x += 0.45
  const after = visibility(data, positions, data.original, 125, 83)
  const bits = new Uint8Array(after.ids.length)
  movedSilhouettes(data, positions, after, bits)
  const destination = 20 * 125 + 27
  assert.equal(after.ids[destination], 0)
  assert.equal(bits[destination], 1)
  assert.equal(bits[20 * 125 + 104], 0)
  dispose()
})

test('360° import rejects invalid source masks before applying any partial coverage', () => {
  const size = { width: 3, height: 2 }
  for (const silhouettes of [
    null, { width: 900, height: 600, runs: [8640000] }, { width: 2, height: 3, runs: [96] },
    ...[[], [1, 96], [98], [80], [112], [96.5], ['96'], [2 ** 32 + 96]].map(runs => ({ ...size, runs })),
  ]) assert.throws(() => adaptVolumeScene(fixture().root, { ...meta, silhouettes }), /incomplete/)
})

test('360° visibility uses a reduced copy without changing the editable mesh', () => {
  const { root, subject } = fixture()
  const dense = new SphereGeometry(1, 280, 180)
  const sphere = new Mesh(dense, subject.material)
  sphere.position.copy(subject.position)
  sphere.name = subject.name
  subject.parent!.add(sphere)
  subject.removeFromParent()
  const { data, models, dispose } = adaptVolumeScene(root, meta)
  const full = localMesh(models[0].proxy)
  assert.equal(full.indices.length, dense.index!.count)
  assert(proxy(data.objects[0]).indices.length < full.indices.length)
  const positions = [data.objects[0].origin]
  for (const x of [-2, 0, 2]) {
    const frame = { ...data.original, eye: { x, y: 1, z: 0 } }
    const a = visibility(data, positions, frame, 480, 320)
    const b = visibility(data, positions, frame, 480, 320, [full])
    assert(silhouetteIoU(a.ids, b.ids) > 0.98)
  }
  dispose()
})

test('360° mesh resources are released on error and exactly once on editor close', () => {
  for (const valid of [true, false]) {
    const { root, texture, subject } = fixture()
    let released = 0
    for (const resource of [texture, subject.material, subject.geometry]) {
      resource.addEventListener('dispose', () => released++)
    }
    if (valid) {
      const scene = adaptVolumeScene(root, meta)
      scene.dispose()
      scene.dispose()
    } else {
      assert.throws(() => adaptVolumeScene(root, { ...meta, subjects: [{}, {}] }), /incomplete/)
    }
    assert.equal(released, 3)
  }
})

test('360° import rejects external paths and pre-aborted opens without any requests', async t => {
  const calls = t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected network') })
  const id = '/api/photo360/view/5da3d268-d38e-4825-995c-d0714d1f1081/scene.json'
  const signal = new AbortController().signal
  await assert.rejects(loadVolumeScene('https://external.invalid' + id, signal), /unavailable/)
  await assert.rejects(loadVolumeScene(id, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(calls.mock.callCount(), 0)
})
