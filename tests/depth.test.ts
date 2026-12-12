import test from 'node:test'
import assert from 'node:assert/strict'
import { refineScene } from '../src/spatial/depth.ts'
import { frameBox, projectBox, reconstruct, shotProjection } from '../src/spatial/model.ts'
import { surfaceGeometry } from '../src/spatial/surface.ts'

const width = 80,
  height = 60
const objects = [
  { name: 'building', kind: 'building', distance: 630, thickness: 70, box: [150, 50, 850, 950] },
  { name: 'post', kind: 'custom', distance: 60, thickness: 60, box: [300, 450, 900, 550] },
]
const scene = reconstruct(JSON.stringify({ horizon: 425, focal: 1200, objects }), { width, height })
const values = Float32Array.from({ length: width * height }, (_, i) => {
  const x = i % width,
    y = Math.floor(i / width)
  if (y >= 18 && y < 54 && x >= 36 && x < 44) return 7
  if (y < 9 || y >= 51) return 0
  return 3 + Math.sin(x * 0.5 + y * 0.3) * 0.06
})
const refined = refineScene(scene, { width, height, values })
const field = refined.field!
const origins = refined.objects.map((s) => s.origin)

test('dense depth keeps source registration while separating occluded objects', () => {
  assert.equal(scene.field, undefined)
  assert.ok(origins[1].z > origins[0].z)
  for (const [i, s] of refined.objects.entries())
    assert.deepEqual(frameBox(projectBox(refined, s, s.origin)), objects[i].box)
  assert.equal(field.owners[30 * width + 40], 2)
  assert.equal(field.owners[30 * width + 20], 1)
  assert.equal(field.owners[5 * width + 20], 0)
  assert.ok(Math.abs(field.values[30 * width + 13] - field.values[30 * width + 17]) < 0.01)
})

test('the textured mesh and camera agree pixel for pixel on an off-center shot', () => {
  const { geometry } = surfaceGeometry(refined, field)
  const p = geometry.getAttribute('position'),
    uv = geometry.getAttribute('uv')
  const shot = shotProjection(refined.original, refined.aspect)
  for (let i = 0; i < values.length; i += 7) {
    const point = shot.project({ x: p.getX(i), y: p.getY(i), z: p.getZ(i) })!
    assert.ok(Math.abs(point.x - uv.getX(i)) < 1e-6)
    assert.ok(Math.abs(point.y + uv.getY(i) - 1) < 1e-6)
  }
  const faces = geometry.index!.array
  for (let i = 0; i < faces.length; i += 3) {
    const z = [0, 1, 2].map((j) => field.values[faces[i + j]])
    assert.ok(Math.max(...z) / Math.min(...z) < 1.036)
  }
  geometry.dispose()
})

test('moving and deleting a foreground object leaves the backdrop fixed and undo restores the mesh', () => {
  const { geometry, place } = surfaceGeometry(refined, field)
  const p = geometry.getAttribute('position')
  const original = p.array.slice()
  const count = geometry.index!.count
  place([origins[0], { ...origins[1], x: origins[1].x + 0.5 }])
  const post = 30 * width + 40,
    wall = 30 * width + 20
  assert.ok(Math.abs(p.getX(post) - original[post * 3] - 0.5) < 1e-6)
  assert.equal(p.getX(wall), original[wall * 3])
  place([origins[0], null])
  assert.ok(geometry.drawRange.count < count)
  for (const i of geometry.index!.array.slice(0, geometry.drawRange.count)) assert.notEqual(field.owners[i], 2)
  place(origins)
  assert.equal(geometry.drawRange.count, count)
  assert.deepEqual(p.array, original)
  geometry.dispose()
})

test('invalid or featureless depth falls back to the original reconstruction', () => {
  for (const bad of [values.slice(2), new Float32Array(values.length), new Float32Array(values.length).fill(NaN)])
    assert.equal(refineScene(scene, { width, height, values: bad }), scene)
})
