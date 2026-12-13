import test from 'node:test'
import assert from 'node:assert/strict'
import type { Framing, Reconstruction, Subject } from '../src/spatial/model.ts'
import { lens } from '../src/spatial/projection.ts'
import { visibility } from '../src/spatial/visibility.ts'
import { reprojection, reprojectPixels } from '../src/spatial/reprojection.ts'

const n = 96
const original: Framing = {
  eye: { x: 0, y: 0, z: 0 },
  target: { x: 0, y: 0, z: -5 },
  horizon: 0.5,
  focal: 1,
}
function model(objects: Subject[] = [], frame = original): Reconstruction {
  const values = new Float32Array(n * n).fill(5),
    owners = new Uint8Array(n * n)
  const confidence = new Float32Array(n * n).fill(1)
  const scene: Reconstruction = {
    focal: frame.focal,
    horizon: frame.horizon,
    original: frame,
    aspect: 1,
    objects,
    depthSource: 'map',
    field: { width: n, height: n, values, owners, confidence },
  }
  if (objects.length) {
    const view = visibility(
      scene,
      objects.map((s) => s.origin),
      frame,
      n,
      n,
    )
    values.set(view.depth)
    owners.set(view.ids)
  }
  return scene
}

const translate = (x: number): Framing => ({
  ...original,
  eye: { ...original.eye, x },
  target: { ...original.target, x },
})
const index = (x: number, y = 0.5) => Math.floor(y * n) * n + Math.floor(x * n)
const fraction = (i: number) => ((i % n) + 0.5) / n
const near = (a: number, b: number) => assert(Math.abs(a - b) < 1e-6, a + ' vs ' + b)

test('an unchanged lens maps each pixel back to its exact source, including boundary pixels', () => {
  const map = reprojection(model(), [], original, n)!
  assert.equal(map.coverage, 1)
  const data = Uint8ClampedArray.from({ length: 4 * n * n }, (_, i) => i % 251)
  const image = { data, width: n, height: n }
  assert.deepEqual(reprojectPixels(map, image), image)
})

test('proper double perspective division agrees with an independent plane intersection under camera motion', () => {
  const first = { ...original, principalX: 0.56, horizon: 0.45, roll: -0.08, target: { x: 0, y: 0.5, z: -5 } }
  const last = {
    ...original,
    principalX: 0.58,
    horizon: 0.46,
    roll: 0.03,
    eye: { x: 0.22, y: -0.11, z: 0.02 },
    target: { x: -0.06, y: 0.55, z: -5 },
    focal: 1.07,
  }
  const scene = model([], first)
  const source = lens(first, 1),
    target = lens(last, 1)
  for (let i = 0; i < n * n; ++i) {
    const ray = source.unproject(fraction(i), (Math.floor(i / n) + 0.5) / n, 1)
    scene.field!.values[i] = -5 / ray.z
  }
  const map = reprojection(scene, [], last, n)!
  assert(map.accepted)
  for (const i of [index(0.5), index(0.17, 0.34), index(0.79, 0.82)]) {
    const x = fraction(i),
      y = (Math.floor(i / n) + 0.5) / n
    const unit = target.unproject(x, y, 1)
    const depth = (-5 - last.eye.z) / (unit.z - last.eye.z)
    const point = source.project(target.unproject(x, y, depth))!
    near(map.source[i * 2], point.x)
    near(map.source[i * 2 + 1], point.y)
  }
})

test('depth discontinuities leave a transparent disocclusion and nearer projected surfaces win overlap', () => {
  const scene = model()
  for (let i = 0; i < n * n; i++) scene.field!.values[i] = fraction(i) < 0.5 ? 2 : 6
  const right = reprojection(scene, [], translate(0.16), n)!
  assert(right.accepted && right.coverage < 0.95)
  const gap = index(0.45)
  assert.equal(right.newlyRevealed[gap], 1)
  assert.equal(right.source[gap * 2], -1)
  const opaque = new Uint8ClampedArray(n * n * 4).fill(255)
  const rendered = reprojectPixels(right, { width: n, height: n, data: opaque })!
  assert.equal(rendered.data[gap * 4 + 3], 0)
  assert.equal(rendered.data[index(0.33) * 4 + 3], 255)
  const left = reprojection(scene, [], translate(-0.16), n)!
  const overlap = index(0.55)
  near(left.source[2 * overlap], fraction(overlap) - 0.16 / 2)
  near(left.source[2 * index(0.82)], fraction(index(0.82)) - 0.16 / 6)
})

test('moving an owner preserves its source samples, deletion never copies them onto the background', () => {
  const wall: Subject = {
    name: 'wall',
    kind: 'wall',
    width: 8,
    height: 8,
    depth: 0.1,
    yaw: 0,
    footprintRatio: 0.1 / 8,
    box: { x: 0, y: 0, width: 1, height: 1 },
    origin: { x: 0, y: -4, z: -6 },
    parts: [],
    count: 1,
  }
  const block: Subject = {
    ...wall,
    kind: 'custom',
    name: 'block',
    width: 0.7,
    height: 0.78,
    footprintRatio: 0.1 / 0.7,
    origin: { x: -0.55, y: -0.39, z: -3.05 },
  }
  const scene = model([wall, block])
  const destination = { ...block.origin, x: 0.55 }
  const moved = reprojection(scene, [wall.origin, destination], original, n)!
  const old = index(0.32),
    current = index(0.68)
  assert(moved.accepted)
  assert.equal(moved.newlyRevealed[old], 1)
  near(moved.source[2 * current], fraction(current) - 1.1 / 3)
  const removed = reprojection(scene, [wall.origin, null], original, n)!
  assert.equal(removed.newlyRevealed[old], 1)
  near(removed.source[2 * current], fraction(current))
})

test('low confidence, missing depth, invalid ownership and extreme lens changes fall back gracefully', () => {
  const scene = model()
  assert.equal(reprojection({ ...scene, field: undefined }, [], original, n), undefined)
  assert.equal(reprojection(scene, [], translate(3), n), undefined)
  assert.equal(reprojection(scene, [], { ...original, target: { x: 5, y: 0, z: -1 } }, n), undefined)
  assert.equal(reprojection(scene, [], { ...original, focal: 1.8 }, n), undefined)
  scene.field!.confidence.fill(0.2, 0, (n * n) / 2)
  scene.field!.values[index(0.4, 0.78)] = Infinity
  scene.field!.owners[index(0.33, 0.72)] = 251
  const map = reprojection(scene, [], original, n)!
  assert(!map.accepted && map.coverage < 0.51)
  assert.equal(map.newlyRevealed[index(0.4, 0.78)], 1)
  assert.equal(map.newlyRevealed[index(0.33, 0.72)], 1)
  assert.equal(
    reprojectPixels(map, { data: new Uint8ClampedArray(n * n * 4), width: n, height: n }),
    undefined,
  )
})

test('a partial reference needs connected measured surfaces, discards uncertain regions, and keeps holes transparent', () => {
  const slab: Subject = {
    name: 'Panel',
    kind: 'wall',
    width: 2.5,
    height: 4,
    depth: 0.12,
    footprintRatio: 0.12 / 2.5,
    origin: { x: 0, y: -2, z: -5.06 },
    box: { x: 0.25, y: 0.1, width: 0.5, height: 0.8 },
    count: 1,
    parts: [],
    yaw: 0,
  }
  const scene = model([slab])
  const empty = reprojection(model(), [], original, n, 'reference')!
  assert.equal(empty.accepted, false)
  assert.equal(empty.coverage, 0)
  const map = reprojection(scene, [slab.origin], translate(0.24), n, 'reference')!
  assert(map.accepted)
  assert(map.coverage < 0.5 && map.coverage > 0.3)
  assert.deepEqual(
    map.regions?.map((r) => r.id),
    [1],
  )
  assert.equal(map.newlyRevealed[index(0.5)], 0)
  assert.equal(map.newlyRevealed[index(0.74)], 1)
  const source = { width: n, height: n, data: new Uint8ClampedArray(n * n * 4).fill(255) }
  const shifted = reprojectPixels(map, source)!
  assert.equal(shifted.data[index(0.5) * 4 + 3], 255)
  assert.equal(shifted.data[index(0.74) * 4 + 3], 0)
  scene.field!.confidence.fill(0.78)
  assert.equal(reprojection(scene, [slab.origin], original, n, 'reference')?.accepted, false)
  scene.field!.confidence.fill(1)
  for (let i = 0; i < n * n; i++) if (i % n < 0.55 * n) scene.field!.confidence[i] = 0
  assert.deepEqual(reprojection(scene, [slab.origin], original, n, 'reference')?.regions, [])
})

test('source layer disagreements and old edit footprints never become target texture', () => {
  const wall: Subject = {
    name: 'Wall',
    kind: 'wall',
    width: 9,
    height: 9,
    depth: 0.1,
    footprintRatio: 0.1 / 9,
    origin: { x: 0, y: -4.5, z: -6 },
    box: { x: 0, y: 0, width: 1, height: 1 },
    count: 1,
    parts: [],
    yaw: 0,
  }
  const subject: Subject = {
    ...wall,
    name: 'Box',
    kind: 'custom',
    width: 0.4,
    height: 0.4,
    footprintRatio: 0.25,
    box: { x: 0.31, y: 0.31, width: 0.38, height: 0.38 },
    origin: { x: 0, y: -0.2, z: -3 },
  }
  const scene = model([wall, subject])
  const ids = new Uint8Array(n * n)
  ids[index(0.2)] = 2
  scene.silhouettes = { width: n, height: n, ids }
  const removed = reprojection(scene, [wall.origin, null], original, n, 'reference')!
  assert(removed.accepted)
  assert.equal(removed.newlyRevealed[index(0.5)], 1)
  assert.equal(removed.newlyRevealed[index(0.33)], 1)
  assert.equal(removed.newlyRevealed[index(0.2)], 1)
  assert.equal(removed.newlyRevealed[index(0.86)], 0)
})
