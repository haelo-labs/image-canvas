import test from 'node:test'
import assert from 'node:assert/strict'
import { Mesh, Vector3 } from 'three'
import { constrain, frameBox, projectBox, reconstruct } from '../src/spatial/model.ts'
import { sculptScene } from '../src/spatial/geometry.ts'
import { fixture } from './fixtures/spatial.ts'

const photo = { width: 4284, height: 5712 }
test('reconstruction uses one consistent scale, explicit focus and measured depths without ground snapping', () => {
  const objects = fixture.objects.map((s, i) => (i === 8 ? { ...s, depthCm: 2675 } : s))
  const scene = reconstruct(JSON.stringify({ ...fixture, objects }), photo)
  assert.equal(scene.original.target.z, -fixture.focusCm / 100)
  for (const [i, s] of scene.objects.entries()) {
    assert.equal(s.origin.z, -objects[i].depthCm / 100)
    assert.deepEqual(frameBox(projectBox(scene, s, s.origin)), objects[i].box)
  }
  const far = scene.objects.at(-1)!
  assert.equal(constrain(scene, far, { ...far.origin, x: 0 }).z, far.origin.z)
})

test('meshes use a shared facade direction at all levels of detail, with independent side stairs', () => {
  for (const heading of [0, -32, 41]) {
    const objects = [...fixture.objects.slice(2, 5), { ...fixture.objects[3], axis: 0, yaw: 90 }]
    const scene = reconstruct(JSON.stringify({ ...fixture, objects, headings: [heading] }), photo)
    const models = sculptScene(scene.objects)
    for (const [i, { group, proxy, full }] of models.entries()) {
      group.updateMatrixWorld(true)
      for (const mesh of [proxy, full!]) {
        const face = new Vector3(0, 0, 1).transformDirection(mesh.children[0].matrixWorld)
        const yaw = (Math.atan2(face.x, face.z) * 180) / Math.PI
        assert.ok(Math.abs(yaw - (i === 3 ? 90 : heading)) < 1e-5, scene.objects[i].name + ' faces ' + yaw)
      }
    }
  }
})

test('model terrain profiles and independent headings are checked before rendering', () => {
  const hill = { ...fixture.objects[7], ridge: Array.from({ length: 17 }, (_, i) => i * 7) }
  const steps = { ...fixture.objects[3], axis: 33, yaw: -20 }
  const objects = [hill, steps, { ...hill, ridge: [1, 2] }, { ...hill, depthCm: -1 }]
  const scene = reconstruct(JSON.stringify({ ...fixture, objects }), photo)
  assert.equal(scene.objects.length, 3)
  assert.equal(scene.objects[0].ridge![4], 0.28)
  assert.equal(scene.objects[0].ridge!.at(-1), 1)
  assert.equal(scene.objects[1].yaw, -Math.PI / 9)
  assert.equal(scene.objects[2].ridge, undefined)
})

test('the idle scene and saved guide use ten times the moving mesh detail with batched architecture', () => {
  const model = reconstruct(JSON.stringify(fixture), { width: 4284, height: 5712 })
  const models = sculptScene(model.objects)
  let moving = 0
  let total = 0,
    draws = 0
  for (const [index, s] of model.objects.entries()) {
    const { full, proxy } = models[index]
    assert.ok(full?.visible && !proxy.visible)
    proxy.traverse((o) => {
      if (o instanceof Mesh) moving += (o.geometry.index ?? o.geometry.attributes.position).count / 3
    })
    let triangles = 0
    full.traverse((o) => {
      if (!(o instanceof Mesh)) return
      draws++
      triangles += (o.geometry.index ?? o.geometry.attributes.position).count / 3
      assert.ok(o.geometry.attributes.position.array.every(Number.isFinite))
      assert.ok(o.geometry.attributes.normal.array.every(Number.isFinite))
    })
    total += triangles
    assert.ok(triangles > 0, s.kind)
  }
  assert.ok(total >= 172448 * 10)
  assert.ok(total >= moving * 10)
  assert.ok(draws <= 120)
})
