import test from 'node:test'
import assert from 'node:assert/strict'
import { sculptScene } from '../src/spatial/geometry.ts'
import { refineMeshes } from '../src/spatial/hybrid.ts'
import { lens, localMesh } from '../src/spatial/projection.ts'
import { reconstruct, type Reconstruction } from '../src/spatial/model.ts'
import { visibility } from '../src/spatial/visibility.ts'
import type { LocalDepth } from '../src/spatial/localDepth.ts'

// Two overlapping solids at different distances. Add a known, low-relief
// corrugation to the measurements only, then hide its scale and offset.
function fixture() {
  const width = 320,
    height = 240
  const scene: Reconstruction = reconstruct(
    JSON.stringify({
      horizon: 500,
      focal: 1000,
      focusCm: 500,
      objects: [
        { name: 'Rear', kind: 'custom', box: [80, 60, 890, 720], depthCm: 700, thickness: 15 },
        { name: 'Front', kind: 'custom', box: [280, 580, 930, 930], depthCm: 380, thickness: 25 },
      ],
    }),
    { width, height },
  )
  const models = sculptScene(scene.objects)
  const base = models.map((m) => localMesh(m.full ?? m.proxy))
  const positions = scene.objects.map((s) => s.origin)
  const render = (meshes = base) => visibility(scene, positions, scene.original, width, height, meshes)
  const baseline = render()
  const truth = baseline.depth.map((z, i) => {
    const x = i % width,
      y = Math.floor(i / width)
    return baseline.ids[i] && x > 40 && x < 280 && y > 45 && y < 185
      ? z * (1 + 0.006 * Math.sin(x / 4) * Math.cos(y / 6))
      : z
  })
  const local: LocalDepth = { width, height, backend: 'WebAssembly', inverse: truth.map((z) => 1.8 + 11 / z) }
  const field = {
    width,
    height,
    owners: baseline.ids.slice(),
    confidence: new Float32Array(truth.length).fill(1),
    values: truth.map((z) => (Number.isFinite(z) ? z : 0)),
  }
  return { scene, models, base, render, baseline, local, field, truth }
}

test('hybrid recovers measured relief, keeps source ownership and leaves editing and guide geometry intact', (t) => {
  const { scene, models, base, render, baseline, local, field, truth } = fixture()
  scene.field = field
  const original = structuredClone(scene)
  const { meshes } = refineMeshes(scene, models, local)
  assert.equal(meshes.size, 2)
  assert.deepEqual(scene, original)
  for (const [i, proposal] of meshes) {
    assert.ok(proposal.added > 0)
    assert.ok(proposal.xyz.every(Number.isFinite))
    assert.ok(proposal.mesh.geometry.attributes.normal.array.every(Number.isFinite))
    assert.ok(proposal.indices.every((k) => k < proposal.xyz.length / 3))
    assert.deepEqual(localMesh(models[i].full ?? models[i].proxy), base[i])
  }
  const trial = render(base.map((m, i) => meshes.get(i) ?? m))
  assert.deepEqual(trial.ids, baseline.ids)
  let before = 0,
    after = 0
  for (let i = 0; i < truth.length; i++) {
    if (!baseline.ids[i]) continue
    before += Math.abs(baseline.depth[i] - truth[i])
    after += Math.abs(trial.depth[i] - truth[i])
    assert.ok(Math.abs(trial.depth[i] / baseline.depth[i] - 1) <= 0.0061)
  }
  t.diagnostic('Synthetic relief absolute error reduction ' + (100 * (1 - after / before)).toFixed(2) + '%')
  assert.ok(after < before * 0.9)
})

test('incoherent, reversed, missing and malformed evidence cannot replace geometry', () => {
  const { scene, models, local } = fixture()
  for (const inverse of [
    local.inverse.map((x) => 8 - x),
    local.inverse.map((_, i) => i % 2),
    new Float32Array(local.inverse.length),
    local.inverse.slice(1),
    local.inverse.slice().fill(NaN, 0, 1),
  ]) {
    assert.equal(refineMeshes(scene, models, { ...local, inverse }).meshes.size, 0)
  }
})

test('a confident prior or layer ownership conflict vetoes local relief', () => {
  const { scene, models, local, field, baseline } = fixture()
  const solve = (patch: Partial<Reconstruction>) => refineMeshes({ ...scene, ...patch }, models, local)
  assert.equal(solve({ field: { ...field, values: baseline.depth } }).meshes.size, 0)
  assert.equal(
    solve({ field: { ...field, owners: field.owners.map((id) => (id ? 3 - id : 0)) } }).meshes.size,
    0,
  )
  assert.equal(
    solve({ silhouettes: { ...field, ids: field.owners.map((id) => (id ? 3 - id : 0)) } }).meshes.size,
    0,
  )
  assert.equal(solve({ field: { ...field, confidence: field.confidence.fill(0) } }).meshes.size, 0)
})

test('survey vertices and open boundaries remain exact when a measured patch is densified', () => {
  const { scene, local } = fixture()
  const camera = lens(scene.original, scene.aspect)
  const { width, height } = local
  const side = 13
  const objects = scene.objects.map((s) => {
    const xyz: number[] = [],
      indices: number[] = []
    const { box, origin } = s
    for (let y = 0; y < side; y++)
      for (let x = 0; x < side; x++) {
        const p = camera.unproject(
          box.x + (x * box.width) / (side - 1),
          box.y + (y * box.height) / (side - 1),
          -origin.z,
        )
        xyz.push(p.x - origin.x, p.y - origin.y, p.z - origin.z)
        const i = y * side + x
        if (x && y && !(x === 4 && y === 5)) indices.push(i - side - 1, i - 1, i, i - side - 1, i, i - side)
      }
    return { ...s, surface: { xyz: new Float32Array(xyz), indices: new Uint32Array(indices) } }
  })
  const measured = { ...scene, objects }
  const base = objects.map((s) => s.surface)
  const positions = objects.map((s) => s.origin)
  const render = (meshes = base) => visibility(measured, positions, scene.original, width, height, meshes)
  const before = render()
  const values = before.depth.map((z, i) => (before.ids[i] ? z * (1 + 0.008 * Math.cos((i % width) / 4)) : 0))
  const field = { width, height, owners: before.ids, confidence: values.map(() => 1), values }
  const inverse = values.map((z) => (z ? 1 + 16 / z : 0))
  const { meshes } = refineMeshes({ ...measured, field }, sculptScene(objects), { ...local, inverse })
  assert.ok(meshes.size > 0)
  for (const [i, proposal] of meshes) {
    assert.ok(proposal.added > 0)
    assert.deepEqual(proposal.xyz.slice(0, base[i].xyz.length), base[i].xyz)
  }
  assert.deepEqual(render(base.map((m, i) => meshes.get(i) ?? m)).ids, before.ids)
})
