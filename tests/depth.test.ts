import test from 'node:test'
import assert from 'node:assert/strict'
import { Mesh, Vector3 } from 'three'
import { metres, refineScene } from '../src/spatial/depth.ts'
import { constrain, frameBox, projectBox, reconstruct } from '../src/spatial/model.ts'
import { sculptScene } from '../src/spatial/geometry.ts'
import { initialRectangle } from './fixtures/measurement.ts'
import { fixture } from './fixtures/spatial.ts'

const photo = { width: 4284, height: 5712 }
test('reconstruction uses one consistent scale, explicit focus and measured depths without ground snapping', () => {
  const objects = fixture.objects.map((s, i) => (i === 8 ? { ...s, depthCm: 2675 } : s))
  const scene = reconstruct(JSON.stringify({ ...fixture, objects }), photo)
  assert.equal(scene.original.target.z, -fixture.focusCm / 100)
  for (const [i, s] of scene.objects.entries()) {
    assert.equal(s.origin.z, -objects[i].depthCm / 100)
    assert.deepEqual(frameBox(initialRectangle(scene, s, s.origin)), objects[i].box)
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

function mapPixels(pixel: (x: number, y: number) => number[]) {
  const width = 192,
    height = 192
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set([...pixel(x / width, y / height), 255], (y * width + x) * 4)
  return { data, width, height }
}

const sky = [255, 255, 255],
  green = [0, 255, 0],
  blue = [0, 0, 255],
  cyan = [0, 255, 255]
function sceneOf(...objects: typeof fixture.objects) {
  return reconstruct(JSON.stringify({ ...fixture, objects, headings: [-28] }), { width: 1000, height: 1000 })
}

test('metric palette decodes intermediate hues, JPEG noise, sky and invalid samples', () => {
  assert.equal(metres(0, 255, 0), 3.23)
  assert.ok(Math.abs(metres(3, 252, 64) - 3.685) < 0.02)
  assert.equal(metres(255, 0, 255), 16.5)
  assert.equal(metres(255, 255, 255), Infinity)
  assert.equal(metres(138, 138, 138), 0)
})

test('depth refines near and far anchors without changing the registered camera boxes or shared directions', () => {
  const [walker, , tower, steps] = fixture.objects
  const layout = sceneOf(
    { ...walker, box: [300, 200, 950, 500], depthCm: 400 },
    { ...tower, box: [0, 100, 800, 700], depthCm: 700 },
  )
  const map = mapPixels((x, y) => (x >= 0.2 && x <= 0.5 && y >= 0.3 ? green : blue))
  const refined = refineScene(layout, map)
  assert.equal(refined.depthSource, 'map')
  assert.equal(refined.original, layout.original)
  assert.equal(layout.objects[0].origin.z, -4)
  assert.ok(refined.objects[0].origin.z > -4 && refined.objects[1].origin.z < -7)
  for (const [i, s] of refined.objects.entries()) {
    assert.deepEqual(frameBox(initialRectangle(refined, s, s.origin)), frameBox(layout.objects[i].box))
    const original = layout.objects[i]
    assert.deepEqual(frameBox(projectBox(refined, s, s.origin)), frameBox(projectBox(layout, original, original.origin)))
    assert.equal(s.yaw, layout.objects[i].yaw)
    assert.ok(Math.abs(s.height / s.width - layout.objects[i].height / layout.objects[i].width) < 1e-8)
  }
  const aligned = refineScene(
    sceneOf(tower, steps),
    mapPixels((_, y) => (y < 0.66 ? blue : cyan)),
  )
  assert.equal(aligned.depthSource, 'map')
  assert.equal(aligned.objects[0].yaw, aligned.objects[1].yaw)
})

test('bad aspect, flat maps, photos, transparent pixels and severe range errors leave the layout alone', () => {
  const layout = sceneOf(fixture.objects[0])
  const valid = mapPixels((_, y) => (y < 0.2 ? sky : green))
  for (const map of [
    mapPixels(() => green),
    mapPixels(() => [100, 110, 120]),
    mapPixels((_, y) => (y < 0.2 ? sky : blue)),
    { ...valid, width: 162 },
    { ...valid, data: valid.data.map((v, i) => (i % 4 === 3 ? 0 : v)) },
  ])
    assert.equal(refineScene(layout, map), layout)
})

test('depth from an off-center torso takes priority over background between limbs', () => {
  const joints = Array.from({ length: 13 }, () => [20, 70, 50])
  joints[7] = joints[8] = [20, 40, 50]
  const layout = reconstruct(
    JSON.stringify({
      ...fixture,
      objects: [{ ...fixture.objects[0], joints, box: [0, 0, 1000, 1000], depthCm: 400 }],
    }),
    { width: 192, height: 192 },
  )
  const refined = refineScene(
    layout,
    mapPixels((x) => (x < 0.3 ? green : blue)),
  )
  assert.equal(refined.depthSource, 'map')
  assert.ok(refined.objects[0].origin.z > -4)
})

test('contradictory samples cannot push a foreground object behind an overlapping surface', () => {
  const layout = sceneOf(
    { ...fixture.objects[0], depthCm: 400, box: [200, 200, 900, 450] },
    { ...fixture.objects[4], depthCm: 450, box: [400, 0, 600, 1000] },
  )
  const refined = refineScene(
    layout,
    mapPixels((x) => (x < 0.45 ? cyan : green)),
  )
  assert.ok(refined.objects[0].origin.z > refined.objects[1].origin.z)
})

test('a skyline in a depth map adds terrain detail and leaves the original estimate intact', () => {
  const layout = sceneOf({ ...fixture.objects[7], box: [100, 0, 900, 1000], depthCm: 1000 })
  const refined = refineScene(
    layout,
    mapPixels((x, y) => (y < 0.1 + 0.4 * Math.abs(0.5 - x) ? sky : blue)),
  )
  const ridge = refined.objects[0].ridge!
  assert.equal(ridge.length, 65)
  assert.ok(ridge[32] > 0.95 && ridge[0] < 0.8 && ridge[64] < 0.8)
  assert.equal(layout.objects[0].ridge, undefined)
})

test('independent depth estimates preserve a common floor and ignore object array order', () => {
  const walker = { ...fixture.objects[0], box: [150, 100, 950, 350], depthCm: 300 }
  const wall = { ...fixture.objects[2], box: [100, 200, 700, 950], depthCm: 600 }
  const layout = sceneOf(walker, wall)
  const map = mapPixels((x) => (x < 0.35 ? [128, 255, 0] : blue))
  const refined = refineScene(layout, map)
  assert.equal(refined.depthSource, 'map')
  const [person, building] = refined.objects
  assert.ok(Math.abs(person.origin.y - building.origin.y) < 0.04)
  assert.deepEqual(refineScene(sceneOf(wall, walker), map).objects.reverse(), refined.objects)
})
