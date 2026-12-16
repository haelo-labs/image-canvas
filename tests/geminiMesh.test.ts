import test from 'node:test'
import assert from 'node:assert/strict'
import { refineGeminiMeshes } from '../src/spatial/geminiMesh.ts'
import { sculptScene } from '../src/spatial/geometry.ts'
import { reconstruct } from '../src/spatial/model.ts'
import { localMesh } from '../src/spatial/projection.ts'
import { silhouetteIoU, visibility } from '../src/spatial/visibility.ts'

// An ellipsoid on a rigid plinth, next to a separate box. Shift the soft
// outline five pixels and add small ripples to the measured surface only.
function fixture(perturb = true) {
  const width = 320,
    height = 240
  const scene = reconstruct(
    JSON.stringify({
      horizon: 500,
      focal: 1000,
      focusCm: 500,
      objects: [
        {
          name: 'Sculpture',
          kind: 'custom',
          box: [295, 180, 715, 445],
          depthCm: 500,
          thickness: 80,
          parts: [
            { shape: 'sphere', values: [50, 55, 50, 90, 90, 85, 0] },
            { shape: 'box', values: [50, 5, 50, 100, 10, 100, 0] },
          ],
        },
        { name: 'Cabinet', kind: 'custom', box: [300, 650, 670, 820], depthCm: 600, thickness: 40 },
      ],
    }),
    { width, height },
  )
  const models = sculptScene(scene.objects)
  const base = models.map((m) => localMesh(m.full ?? m.proxy))
  const positions = scene.objects.map((s) => s.origin)
  const render = (meshes = base) => visibility(scene, positions, scene.original, width, height, meshes)
  const baseline = render()
  const pixels = () => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
  const normals = pixels(),
    instances = pixels()
  const target = new Uint8Array(width * height)
  const depth = new Float32Array(target.length)
  for (let i = 0; i < target.length; i++) {
    const x = i % width,
      y = Math.floor(i / width)
    const j = perturb && x > 5 && x < width / 2 && y < 154 ? i - 5 : i
    const id = (target[i] = baseline.ids[j])
    if (!id) continue
    instances.data.set(id === 1 ? [235, 32, 32, 255] : [32, 32, 235, 255], i * 4)
    const ripple = perturb ? 0.008 * Math.cos(x / 4) * Math.sin(y / 5) : 0
    depth[i] = baseline.depth[j] * (1 + ripple)
  }
  for (let i = width; i < target.length - width; i++) {
    if (!target[i] || [1, -1, width, -width].some((d) => target[i + d] !== target[i])) continue
    const x = i % width,
      y = Math.floor(i / width)
    const f = scene.focal * height
    const nx = ((depth[i + 1] - depth[i - 1]) * f) / (2 * depth[i])
    const ny = ((depth[i - width] - depth[i + width]) * f) / (2 * depth[i])
    const nz = 1 + ((x + 0.5 - width / 2) * nx + (height / 2 - y - 0.5) * ny) / f
    const k = 127.5 / Math.hypot(nx, ny, nz)
    normals.data.set([127.5 - nx * k, 127.5 + ny * k, 127.5 + nz * k, 255], i * 4)
  }
  return { scene, models, base, render, baseline, normals, instances, target, depth }
}

test('Gemini maps change the actual volume while preserving the rigid base and original meshes', () => {
  const { scene, models, base, render, baseline, normals, instances, target, depth } = fixture()
  const original = structuredClone(scene)
  const { meshes, stats } = refineGeminiMeshes(scene, models, normals, instances)
  const proposal = meshes.get(0)
  assert.ok(proposal)
  assert.equal(meshes.size, 1)
  assert.ok(proposal.adjusted > 0)
  assert.ok(proposal.xyz.every(Number.isFinite))
  assert.ok(proposal.indices.every((k) => k < proposal.xyz.length / 3))
  assert.ok(proposal.mesh.geometry.attributes.normal.array.every(Number.isFinite))
  const after = render([proposal, base[1]])
  assert.ok(silhouetteIoU(after.ids, target) > silhouetteIoU(baseline.ids, target))
  assert.ok(stats.objects[0].after < stats.objects[0].before)
  let beforeError = 0,
    afterError = 0
  for (let i = 0; i < target.length; i++) {
    if (target[i] !== 1 || baseline.ids[i] !== 1 || after.ids[i] !== 1) continue
    beforeError += Math.abs(baseline.depth[i] - depth[i])
    afterError += Math.abs(after.depth[i] - depth[i])
  }
  assert.ok(afterError < beforeError)
  assert.deepEqual(scene, original)
  assert.deepEqual(
    models.map((m) => localMesh(m.full ?? m.proxy)),
    base,
  )
  // The box is the last component in both meshes. All its original
  // vertices, including the contact plane, must survive unchanged.
  const rigid = 24 * 3
  assert.deepEqual(proposal.xyz.slice(-rigid), base[0].xyz.slice(-rigid))
  const top = Math.max(...proposal.xyz.slice(-rigid).filter((_, i) => i % 3 === 1))
  let bottom = Infinity
  for (let j = 1; j < proposal.xyz.length - rigid; j += 3) bottom = Math.min(bottom, proposal.xyz[j])
  assert.ok(Math.abs(bottom - top) < scene.objects[0].height * 0.001)
})

test('a remesh that worsens an already accurate surface is rejected', () => {
  const { scene, models, normals, instances } = fixture(false)
  const { meshes, stats } = refineGeminiMeshes(scene, models, normals, instances)
  assert.equal(meshes.size, 0)
  assert.equal(stats.objects[0].initial, 1)
  assert.equal(stats.objects[0].before, stats.objects[0].after)
})

test('absent object masks or unusable normals keep the original solids', () => {
  const { scene, models, normals, instances, baseline } = fixture()
  const blank = { ...normals, data: new Uint8ClampedArray(normals.data.length) }
  for (const [n, m] of [
    [normals, blank],
    [blank, instances],
  ]) {
    let audited = false
    const result = refineGeminiMeshes(scene, models, n, m, (before, after) => {
      assert.deepEqual(before.ids, baseline.ids)
      assert.deepEqual(after.depth, baseline.depth)
      audited = true
    })
    assert.ok(audited)
    assert.equal(result.meshes.size, 0)
  }
})

test('misaligned, truncated and incorrectly proportioned maps are rejected before fitting', () => {
  const { scene, models, normals, instances } = fixture()
  const cropped = { width: 240, height: 240, data: new Uint8ClampedArray(240 * 240 * 4) }
  assert.throws(() => refineGeminiMeshes(scene, models, normals, cropped), RangeError)
  assert.throws(() => refineGeminiMeshes(scene, models, cropped, cropped), RangeError)
  const broken = { ...normals, data: normals.data.subarray(1) }
  assert.throws(() => refineGeminiMeshes(scene, models, broken, instances), RangeError)
  assert.throws(() => refineGeminiMeshes(scene, models, normals, broken), RangeError)
})
