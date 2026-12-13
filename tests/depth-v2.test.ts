import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSurfaces, refineScene } from '../src/spatial/depth.ts'
import { estimateScale } from '../src/spatial/depthCalibration.ts'
import { reconstruct, type Reconstruction } from '../src/spatial/model.ts'
import { lens, meshBounds } from '../src/spatial/projection.ts'
import { visibility } from '../src/spatial/visibility.ts'

const solid = {
  name: 'Ball',
  kind: 'sphere',
  box: [220, 220, 780, 780],
  thickness: 100,
  depthCm: 450,
  yaw: 0,
}
const size = { width: 144, height: 144 }
function scene(objects: object[], camera = {}) {
  return reconstruct(JSON.stringify({ horizon: 500, focal: 1000, ...camera, objects }), size)
}

function render(model: Reconstruction) {
  return visibility(
    model,
    model.objects.map((s) => s.origin),
    model.original,
    size.width,
    size.height,
  )
}

// Encode a continuous subset of the requested palette independently of the
// decoder. Missing samples stand for sky, not a far object.
function map(sample: (i: number, x: number, y: number) => number, n = size.width) {
  const data = new Uint8ClampedArray(n * n * 4)
  for (let i = 0; i < n * n; i++) {
    const d = sample(i, ((i % n) + 0.5) / n, (Math.floor(i / n) + 0.5) / n)
    const rgb = !Number.isFinite(d)
      ? [255, 255, 255]
      : d < 3.23
        ? [(128 * (3.23 - d)) / 0.76, 255, 0]
        : d < 4.14
          ? [0, 255, (128 * (d - 3.23)) / 0.91]
          : d < 5.28
            ? [0, 255, 128 + (127 * (d - 4.14)) / 1.14]
            : d < 6.73
              ? [0, 255 - (127 * (d - 5.28)) / 1.45, 255]
              : [0, (128 * (8.71 - d)) / 1.98, 255]
    data.set([...rgb, 255], 4 * i)
  }
  return { data, width: n, height: n }
}

test('visible surface depths correct range errors while preserving a pitched, rolled source silhouette', () => {
  const model = scene([solid], { pitch: 8, roll: -6, principal: [440, 540] })
  const { depth } = render(model)
  const source = model.objects[0]
  const camera = lens(model.original, model.aspect)
  const b = meshBounds(model.original, model.aspect, source, source.origin)!
  for (const scale of [0.9, 1, 1.1]) {
    const result = refineScene(
      model,
      map((i) => depth[i] * scale),
    )
    const s = result.objects[0]
    assert.equal(result.depthSource, 'map')
    assert.ok(Math.abs(camera.depthAt(s.origin) / camera.depthAt(source.origin) - scale) < 0.012)
    const actual = meshBounds(result.original, result.aspect, s, s.origin)!
    for (const key of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(b[key] - actual[key]) < 0.00001)
    assert.ok(result.field!.values.every(Number.isFinite))
    assert.ok(result.field!.confidence.every((n) => n >= 0 && n <= 1))
    assert.equal(result.field!.owners[0], 0)
  }
})

test('normalizes radial range only when it explains the within-object variation', () => {
  const board = scene([{ ...solid, kind: 'custom', box: [110, 110, 890, 890], thickness: 8 }], {
    focal: 640,
    principal: [470, 500],
    pitch: 3,
  })
  const { depth } = render(board)
  const { horizon, principalX = 0.5, focal } = board.original
  for (const radial of [false, true]) {
    const data = map(
      (i, x, y) => depth[i] * (radial ? Math.hypot(1, (x - principalX) / focal, (y - horizon) / focal) : 1),
    )
    const result = refineScene(board, data)
    assert.ok(result.field)
    let sum = 0,
      count = 0
    result.field.values.forEach((value, i) => {
      if (!value) return
      count++
      sum += Math.abs(value / depth[i] - 1)
    })
    assert.ok(count > 10_000 && sum / count < 0.003, 'residual range error ' + sum / count)
  }
})

test('a fully occluded subject contributes no depth sample and receives no range adjustment', () => {
  const model = scene([solid, { ...solid, depthCm: 720, box: [310, 310, 670, 670] }])
  const { depth, ids } = render(model)
  assert.ok(!ids.includes(2))
  const result = refineScene(
    model,
    map((i) => depth[i] * 0.92),
  )
  assert.ok(result.field)
  assert.equal(result.objects[1], model.objects[1])
  assert.ok(!result.field.owners.includes(2))
})

test('torso measurements on the right and bottom borders stay in the last pixel', () => {
  const width = 32,
    height = 32,
    n = width * height
  const values = new Float32Array(n).fill(5),
    owners = new Uint8Array(n),
    confidence = new Float32Array(n).fill(1)
  const field = { width, height, values, owners, confidence }
  const view = { ids: owners, depth: new Float32Array(n).fill(4) }
  // Conflicting depth across the proxy forces the explicit torso fallback.
  // The left column differs from the right, exposing accidental row wrapping.
  const region: number[] = []
  for (let y = 0; y < height; y++) {
    values[width * y] = 3
    if (y < 4 || y >= 28) continue
    for (let x = 10; x < 22; x++) {
      const k = x + y * width
      owners[k] = 1
      values[k] = y < 16 ? 3 : 6
      region.push(k)
    }
  }
  for (const right of [true, false]) {
    const joints = Array.from({ length: 13 }, (_, i) =>
      right ? [100, i < 7 ? 70 : 30, 50] : [i % 2 ? 40 : 60, 0, 50],
    )
    const subject = scene([{ ...solid, kind: 'person', box: [0, 0, 1000, 1000], joints }]).objects[0]
    assert.equal(estimateScale(subject, field, view, region)?.ratio, 1.25)
  }
})

test('shifted, truncated and inconsistent depth images are discarded', () => {
  const model = scene([solid])
  const { depth } = render(model)
  const shifted = map((i) => (i % size.width < 18 ? Infinity : depth[i - 18] * 1.15))
  assert.equal(refineScene(model, shifted), model)
  assert.equal(refineScene(model, { ...shifted, data: shifted.data.slice(4) }), model)
  assert.equal(
    refineScene(
      model,
      map((i) => ((i + Math.floor(i / size.width)) % 2 ? 3 : 7)),
    ),
    model,
  )
})

test('hybrid geometry seals the measured silhouette, preserving depth discontinuities and missing pixels', () => {
  const rock = {
    ...solid,
    name: 'Rock',
    kind: 'custom',
    strategy: 'hybrid',
    thickness: 16,
    box: [120, 120, 880, 880],
    id: 21,
  }
  const model = scene([rock])
  const { depth } = render(model)
  const mapDepth = map(
    (i, x, y) =>
      !Number.isFinite(depth[i]) || Math.hypot(x - 0.34, y - 0.5) < 0.06
        ? Infinity
        : (x < 0.5 ? 3.86 : 4.48) + 0.2 * y,
    size.width,
  )
  const refined = refineScene(model, mapDepth)
  const result = buildSurfaces(refined)
  const s = result.objects[0],
    mesh = s.surface
  assert.ok(mesh)
  assert.equal(refined.objects[0].surface, undefined)
  assert.ok(mesh.indices.length / 3 <= 24_000)
  assert.ok(mesh.xyz.every(Number.isFinite))
  const edges = new Map<number, number>()
  const stride = mesh.xyz.length / 3
  const camera = lens(result.original, result.aspect)
  const side = Array.from(
    { length: stride },
    (_, i) =>
      camera.project({
        x: s.origin.x + mesh.xyz[3 * i],
        y: s.origin.y + mesh.xyz[3 * i + 1],
        z: s.origin.z + mesh.xyz[3 * i + 2],
      })!.x < 0.5,
  )
  for (let k = 0; k < mesh.indices.length; k += 3) {
    for (let j = 0; j < 3; j++) {
      const a: number = mesh.indices[k + j],
        b: number = mesh.indices[k + ((j + 1) % 3)]
      assert.ok(a < stride && b < stride)
      assert.equal(side[a], side[b], 'no triangle bridges the range jump')
      const key = Math.min(a, b) * stride + Math.max(a, b)
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
  }
  assert.ok([...edges.values()].every((n) => n === 2))
  const output = render(result)
  const center = 72 * size.width
  assert.ok(Math.abs(output.depth[center + 34] - 3.96) < 0.03)
  assert.ok(Math.abs(output.depth[center + 95] - 4.58) < 0.03)
  assert.equal(output.ids[center + 49], 0, 'does not fill an occlusion with a false face')
  assert.equal(
    buildSurfaces({ ...refined, relations: [{ a: 21, b: 0, kind: 'restsOn', confidence: 1 }] }).objects[0].surface,
    undefined,
  )
  const flat = refineScene(
    model,
    map((i) => (Number.isFinite(depth[i]) ? 4.3 : Infinity)),
  )
  assert.equal(buildSurfaces(flat), flat)
})

test('depth relief improves a continuous ridge without perforating its original silhouette', () => {
  const hill = scene([
    { ...solid, kind: 'terrain', id: 3, strategy: 'hybrid', box: [220, 150, 780, 850], thickness: 36 },
  ])
  const prior = render(hill)
  const observed = map((i, x, y) => prior.depth[i] * (1 + 0.07 * Math.sin(32 * x + 3 * y)))
  const measured = refineScene(hill, observed)
  const result = buildSurfaces(measured)
  const mesh = result.objects[0].surface
  assert.ok(mesh && mesh.indices.length / 3 < 24000)
  const after = render(result)
  let missing = 0,
    beforeError = 0,
    afterError = 0
  for (let i = 0; i < prior.ids.length; i++) {
    if (!prior.ids[i]) continue
    if (!after.ids[i]) missing++
    const d = measured.field!.values[i]
    if (!d || !after.ids[i]) continue
    beforeError += Math.abs(d - prior.depth[i])
    afterError += Math.abs(d - after.depth[i])
  }
  assert.ok(missing < 0.005 * prior.objects[0].visible)
  assert.ok(afterError < 0.9 * beforeError)
})

test('three independent depth matches survive an unmeasured foreground region', () => {
  const model = scene([
    { ...solid, box: [90, 90, 360, 360], depthCm: 360 },
    { ...solid, box: [610, 110, 850, 350], depthCm: 440 },
    { ...solid, box: [100, 610, 330, 840], depthCm: 510 },
    { ...solid, box: [620, 620, 890, 890], depthCm: 575 },
  ])
  const { depth, ids } = render(model)
  const result = refineScene(
    model,
    map((i) => (ids[i] === 4 ? Infinity : depth[i] * 1.12)),
  )
  assert.equal(result.depthSource, 'map')
  for (let i = 0; i < 3; i++) {
    const ratio = result.objects[i].width / model.objects[i].width
    assert.ok(Math.abs(ratio - 1.12) < 0.02, 'scale ' + ratio)
  }
  assert.equal(result.objects[3], model.objects[3])
  assert.ok(!result.field!.owners.includes(4))
})
