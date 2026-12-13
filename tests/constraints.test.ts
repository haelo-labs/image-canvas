import { photoEvidence } from '../src/spatial/photo-evidence.ts'
import { preview, protects, recoverOcclusion } from '../src/spatial/occlusion.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Box3, PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from 'three'
import { solveScene, settle } from '../src/spatial/constraints.ts'
import { fitApproaches } from '../src/spatial/assembly.ts'
import { sculpt } from '../src/spatial/geometry.ts'
import { constrain } from '../src/spatial/model.ts'
import { groundDrag } from '../src/spatial/motion.ts'
import { meshBounds, proxy } from '../src/spatial/projection.ts'
import { visibility } from '../src/spatial/visibility.ts'
import { inset, plus } from '../src/spatial/support.ts'
import { solve } from '../src/spatial/least-squares.ts'
import type { Relation } from '../src/spatial/evidence.ts'
import type { Reconstruction, Subject } from '../src/spatial/model.ts'

const original = { eye: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: -6 }, focal: 1, horizon: 0.47 }
function subject(
  id: number,
  kind: Subject['kind'],
  x: number,
  y: number,
  z: number,
  width: number,
  height: number,
  depth: number,
  yaw = 0,
): Subject {
  const ratio = depth / width,
    sin = Math.abs(Math.sin(yaw)),
    cos = Math.abs(Math.cos(yaw))
  const s: Subject = {
    name: kind,
    kind,
    box: { x: 0, y: 0, width: 1, height: 1 },
    origin: { x, y, z },
    yaw,
    hasFront: true,
    width: width * cos + depth * sin,
    depth: width * sin + depth * cos,
    height,
    footprintRatio: ['person', 'seated'].includes(kind) ? undefined : ratio,
    parts: [],
    count: 4,
    observation: {
      id,
      visibility: 'complete',
      edges: ['visible', 'visible', 'visible', 'visible'],
      landmarks: [],
      strategy: 'solid',
      confidence: 0.95,
    },
  }
  s.box = meshBounds(original, 1, s, s.origin)!
  return s
}
function scene(objects: Subject[], ...relations: Relation[]): Reconstruction {
  return { ...original, original, objects, relations, aspect: 1, depthSource: 'layout' }
}
function link(a: number, kind: Relation['kind'], b: number, anchorA?: string, anchorB?: string): Relation {
  return { a, b, kind, confidence: 0.98, anchorA, anchorB }
}
const at = (s: Subject, name: string) => plus(s.origin, proxy(s).anchors[name])
const near = (x: number, y: number, tolerance = 0.006) => assert(Math.abs(x - y) < tolerance, x + ' vs ' + y)

test('ordinary off-center drags follow the exact horizontal plane even on a rotated workspace', () => {
  const camera = new PerspectiveCamera(38, 1.5, 0.02, 500)
  camera.position.set(3.2, 4.1, 2.5)
  camera.lookAt(-0.2, 0, -4)
  camera.updateMatrixWorld()
  const ray = new Raycaster()
  const plane = new Plane(new Vector3(0, 1, 0), -0.5)
  function intersect(dx: number, dy: number) {
    ray.setFromCamera(new Vector2(0.26 + dx / 600, -0.1 - dy / 400), camera)
    return ray.ray.intersectPlane(plane, new Vector3())!
  }
  const hit = intersect(0, 0),
    origin = { x: 0.24, y: -0.88, z: -6 }
  const move = groundDrag(camera, 800, hit, origin)
  for (const [dx, dy] of [
    [36, -42],
    [-58, 24],
    [0, 0],
  ]) {
    const delta = intersect(dx, dy).sub(hit),
      p = move(dx, dy)
    near(p.x, origin.x + delta.x, 1e-10)
    near(p.z, origin.z + delta.z, 1e-10)
    assert.equal(p.y, origin.y)
  }
  // An ordinary grab can also reach the horizon during a long upward drag.
  let previous = move(0, 0)
  for (let dy = -1; dy >= -900; dy--) {
    const next = move(0, dy)
    assert.ok(next.z < previous.z && Math.hypot(next.x - previous.x, next.z - previous.z) < 0.05)
    previous = next
  }
})

test('one-pixel drags on a standing figure stay bounded on both sides of the workspace horizon', () => {
  const s = subject(1, 'person', -0.3, -1.28, -4.3, 0.57, 1.76, 0.35, (27 * Math.PI) / 180)
  const model = scene([s]),
    mesh = sculpt(s).group
  const center = new Box3().setFromObject(mesh, true).getCenter(new Vector3())
  const camera = new PerspectiveCamera(38, 1.5, 0.02, 500)
  const polar = Math.PI * 0.494
  camera.position.copy(center).add(new Vector3(0, 4 * Math.cos(polar), 4 * Math.sin(polar)))
  camera.lookAt(center)
  camera.updateMatrixWorld()
  const ray = new Raycaster()
  for (const y of [377, 379, 416]) {
    ray.setFromCamera(new Vector2(0, 1 - y / 400), camera)
    const hit = ray.intersectObject(mesh, true)[0].point
    const move = groundDrag(camera, 800, hit, s.origin)
    const first = constrain(model, s, move(0, 1))
    assert.ok(first.z > s.origin.z && first.z - s.origin.z < 0.02)
    let previous = move(0, -120)
    for (let dy = -119; dy <= 120; dy++) {
      const next = move(0, dy)
      assert.ok(next.z > previous.z && next.z - previous.z < 0.02)
      assert.equal(next.y, s.origin.y)
      previous = next
    }
    assert.deepEqual(move(0, 0), s.origin)
  }
})

test('bounded optimization honors one-sided equations and limits outliers', () => {
  const row = { terms: [[0, 100]] as [number, number][], offset: -100 }
  near(solve([{ ...row, limit: true }], 1)[0], 0)
  near(solve([row], 1)[0], 1)
  near(solve([row, row, row, row, { ...row, offset: 10000 }], 1)[0], 1, 0.012)
  assert.equal(solve([{ ...row, offset: 10000 }], 1)[0], -2.5)
})

test('the solve links stacked supports without flattening unrelated objects or mutating input', () => {
  const floor = subject(4, 'floor', 0, -1.65, -6, 4, 0.1, 4)
  const table = subject(7, 'table', 0, -1.49, -6, 1.8, 0.74, 0.9)
  const cup = subject(18, 'custom', 0.17, -0.8, -6, 0.09, 0.1, 0.09)
  const other = subject(1, 'person', -1.2, -1.98, -6, 0.44, 1.71, 0.33)
  const input = scene(
    [floor, table, cup, other],
    link(7, 'restsOn', 4),
    link(18, 'restsOn', 7, 'base', 'tabletop'),
  )
  const snapshot = structuredClone(input)
  const result = solveScene(input)
  const [a, b, c, d] = result.scene.objects
  assert.equal(result.accepted, 2)
  near(at(a, 'top').y, b.origin.y)
  near(at(b, 'tabletop').y, c.origin.y)
  assert.equal(d, other)
  assert.deepEqual(input, snapshot)
  assert.deepEqual(solveScene(input), result)
})

test('a rotated table cannot support a point inside its world bounding box but outside its surface', () => {
  const desk = subject(9, 'table', 0, -1.5, -6, 2, 0.8, 0.8, Math.PI / 4)
  const book = subject(13, 'custom', 0.67, -0.63, -5.33, 0.2, 0.04, 0.14)
  const input = scene([desk, book], link(13, 'restsOn', 9))
  assert(inset(proxy(desk).supports[0], desk.origin, book.origin) < 0)
  assert.equal(solveScene(input).scene, input)
  assert.deepEqual(settle(input, [desk.origin, book.origin], 1, { ...book.origin, x: 0.7 }), {
    ...book.origin,
    x: 0.7,
  })
})

test('a seated person contacts the finite seat at pelvis height, with a named stair tread as an alternative', () => {
  const chair = subject(1, 'chair', 0, -1.5, -5, 0.67, 1, 0.64)
  const person = subject(2, 'seated', 0, -1.34, -4.93, 0.53, 1.29, 0.62)
  const seat = solveScene(scene([chair, person], link(2, 'seatedOn', 1, 'pelvis', 'seat')))
  const [c, p] = seat.scene.objects
  near(at(c, 'seat').y, at(p, 'pelvis').y)
  assert(at(p, 'feet').y < at(c, 'seat').y - 0.2)
  const steps = subject(3, 'stairs', 0, -1.6, -5, 1.6, 0.72, 1.7)
  const tread = at(steps, 'tread3'),
    pelvis = proxy(person).anchors.pelvis
  const visitor = { ...person, origin: { x: 0, y: tread.y - pelvis.y + 0.05, z: tread.z - pelvis.z } }
  visitor.box = meshBounds(original, 1, visitor, visitor.origin)!
  const input = scene([steps, visitor], link(2, 'seatedOn', 3, 'pelvis', 'tread3'))
  const [s, v] = solveScene(input).scene.objects
  near(at(s, 'tread3').y, at(v, 'pelvis').y)
  assert.equal(solveScene({ ...input, relations: [link(2, 'seatedOn', 3, 'pelvis', 'tread1')] }).accepted, 0)
})

test('ground contacts, architectural edges, opening and centerline solve in one consistent frame', () => {
  const stairs = subject(11, 'stairs', -0.04, -1.56, -5, 1.45, 0.7, 1.55)
  const platform = subject(8, 'platform', 0, -1.6, -7.25, 4.5, 0.72, 3)
  const rail = subject(5, 'fence', 0, -0.86, -5.82, 4.4, 0.94, 0.15)
  const input = scene(
    [stairs, platform, rail],
    link(11, 'restsOn', 0),
    link(8, 'restsOn', 0),
    link(11, 'meetsEdge', 8, 'landing', 'frontEdge'),
    link(11, 'sharesCenterline', 8),
    link(5, 'restsOn', 8),
    link(5, 'openingFor', 11, 'opening', 'landing'),
  )
  const solved = solveScene(input)
  const [s, b, r] = solved.scene.objects
  assert.equal(solved.accepted, 6)
  near(s.origin.y, b.origin.y)
  near(at(s, 'landing').y, at(b, 'frontEdge').y)
  near(at(s, 'landing').z, at(b, 'frontEdge').z)
  near(at(s, 'landing').x, at(b, 'frontEdge').x)
  near(r.origin.y, at(b, 'top').y)
  near(at(r, 'opening').x, at(s, 'landing').x)
  assert(r.structure!.openingWidth! > 0.3)
})

test('wall attachments stay on the finite wall and preserve the window location', () => {
  const wall = subject(1, 'wall', 0, -1.6, -6, 4, 3, 0.18)
  const window = subject(2, 'window', 0.84, -0.53, -5.8, 1, 1.24, 0.08)
  const [w, v] = solveScene(scene([wall, window], link(2, 'attachedTo', 1))).scene.objects
  near(at(v, 'back').z, at(w, 'wall').z)
  near(v.origin.x, window.origin.x, 0.03)
  const outside = { ...window, origin: { ...window.origin, x: 4 } }
  assert.equal(solveScene(scene([wall, outside], link(2, 'attachedTo', 1))).accepted, 0)
})

test('ordered evidence corrects a depth reversal without changing the source silhouette', () => {
  const a = subject(20, 'sphere', 0, -0.8, -5.08, 0.6, 0.6, 0.6)
  const b = subject(3, 'sphere', 0.1, -0.8, -5, 0.6, 0.6, 0.6)
  const input = scene([a, b], link(3, 'behind', 20))
  const [first, second] = solveScene(input).scene.objects
  assert(first.origin.z > second.origin.z)
  near(meshBounds(original, 1, first, first.origin)!.x, a.box.x, 0.001)
})

test('axis changes keep a rigid footprint and resolve near-parallel and near-perpendicular directions', () => {
  const a = subject(7, 'fence', 0, -1, -5, 2, 0.8, 0.12, -0.1)
  const b = subject(5, 'wall', 0, -1.5, -6, 4, 3, 0.18)
  const c = subject(9, 'fence', 1, -1, -5, 2, 0.8, 0.12, 1.52)
  const result = solveScene(scene([a, b, c], link(7, 'parallelTo', 5), link(9, 'perpendicularTo', 5)))
  const [rail, wall, side] = result.scene.objects
  near(rail.yaw, wall.yaw)
  near(side.yaw, Math.PI / 2)
  near(rail.footprintRatio!, a.footprintRatio!)
})

test('unsupported references, conflicts and ordered cycles are rejected before fitting', () => {
  const items = [1, 2, 3].map((id) => subject(id, 'custom', 0, -0.8 + id * 0.08, -6, 1, 0.08, 1))
  const input = scene(
    items,
    link(1, 'restsOn', 2),
    link(2, 'restsOn', 3),
    link(3, 'restsOn', 1),
    link(1, 'inFrontOf', 3),
    link(3, 'inFrontOf', 1),
    link(2, 'parallelTo', 3),
    link(3, 'perpendicularTo', 2),
    link(1, 'restsOn', 23),
    link(2, 'connectedTo', 3, 'unknown'),
    { ...link(2, 'alignedWith', 3), confidence: 0.1 },
  )
  assert.deepEqual(solveScene(input), { scene: input, accepted: 0, rejected: 10 })
})

test('release uses current placements and finite surfaces, ignores removed objects and preserves tiny moves', () => {
  const floor = subject(11, 'floor', 0, -1.7, -6, 5, 0.1, 5)
  const platform = subject(10, 'platform', 1.3, -1.6, -6, 1.4, 0.23, 1.4)
  const person = subject(3, 'person', -1, -1.6, -6, 0.5, 1.7, 0.38)
  const model = scene([floor, platform, person])
  const target = { x: 0, y: -1.6, z: -6 },
    pad = { ...platform.origin, x: 0 }
  const positions = [floor.origin, pad, person.origin]
  const onPad = settle(model, positions, 2, target)
  near(onPad.y, -1.37)
  assert.deepEqual(settle(model, [floor.origin, null, person.origin], 2, target), target)
  near(settle(model, [floor.origin, pad, onPad], 2, { ...onPad, x: -1 }).y, -1.6)
  const tiny = { ...person.origin, x: person.origin.x + 0.0001 }
  assert.deepEqual(settle(model, positions, 2, tiny), tiny)
})

test('trusted visible surface observations prevent a contradictory relation from reversing occlusion', () => {
  const a = subject(1, 'sphere', 0, -0.5, -4.7, 1, 1, 1)
  const b = subject(2, 'sphere', 0, -0.5, -5, 1, 1, 1)
  const model = scene([a, b], link(2, 'inFrontOf', 1))
  assert.equal(solveScene(model).accepted, 1)
  const width = 128,
    height = 128
  const view = visibility(model, [a.origin, b.origin], original, width, height)
  const confidence = new Float32Array(view.ids.length).fill(1)
  model.field = { values: view.depth, owners: view.ids, confidence, width, height }
  assert.equal(solveScene(model).scene, model)
  confidence.fill(0)
  assert.equal(solveScene(model).accepted, 1)
})

test('inferred shared elevation reduces camera-ray range ambiguity for a perturbed subject', () => {
  const a = subject(1, 'person', -0.7, -1.6, -4, 0.4, 1.7, 0.34)
  const b = subject(2, 'person', 0, -1.6, -5, 0.4, 1.7, 0.34)
  const c = subject(3, 'person', 0.88, -1.76, -6.6, 0.44, 1.87, 0.374)
  const model = scene([a, b, c], link(1, 'restsOn', 0), link(2, 'restsOn', 0), link(3, 'restsOn', 0))
  const [first, second, third] = solveScene(model).scene.objects
  near(first.origin.y, second.origin.y)
  near(first.origin.y, third.origin.y)
  near(third.origin.z, -6, 0.09)
  const error = meshBounds(original, 1, third, third.origin)!
  near(error.width, c.box.width, 0.002)
  near(error.height, c.box.height, 0.002)
})

test('a high-confidence near miss must resolve to a real finite contact', () => {
  const host = subject(1, 'platform', 0, -1.3, -7, 4, 0.3, 2)
  const book = subject(2, 'custom', 0, -0.98, -8.04, 0.08, 0.07, 0.05)
  const object = scene([host, book], link(2, 'restsOn', 1))
  assert.ok(inset(proxy(host).supports[0], host.origin, book.origin) < 0)
  const result = solveScene(object)
  assert.equal(result.accepted, 1)
  const [base, placed] = result.scene.objects
  assert.ok(inset(proxy(base).supports[0], base.origin, placed.origin) >= 0)
  near(placed.origin.y, at(base, 'top').y)
  assert.equal(solveScene({ ...object, relations: [{ ...object.relations![0], confidence: 0.68 }] }).accepted, 0)
})

test('independent pairs keep their valid contacts when a different assembly fails photo validation', () => {
  const floor = subject(1, 'platform', -1, -1.3, -7, 1.4, 0.3, 2)
  const left = subject(2, 'custom', -1, -0.96, -7, 0.3, 0.45, 0.3)
  const table = subject(3, 'table', 1, -1.3, -7, 1.4, 0.7, 1)
  const right = subject(4, 'custom', 1, -0.57, -7, 0.3, 0.45, 0.3)
  const input = scene([floor, left, table, right], link(2, 'restsOn', 1), link(4, 'restsOn', 3))
  const result = solveScene(input, (s) => s.objects[1] === left)
  assert.equal(result.accepted, 1)
  assert.equal(result.rejected, 1)
  assert.equal(result.scene.relations![0].a, 4)
  assert.equal(result.scene.objects[0], floor)
  near(result.scene.objects[3].origin.y, at(result.scene.objects[2], 'tabletop').y)
})

test('a visible landing resolves the depth ambiguity of a cropped deck without moving stairs', () => {
  const deck = subject(1, 'platform', 0, -1.6, -7.2, 7, 0.8, 6)
  deck.box = { x: 0, y: 0.53, width: 1, height: 0.168 }
  deck.observation = {
    ...deck.observation!,
    group: 5,
    visibility: 'cropped',
    edges: ['visible', 'cropped', 'visible', 'cropped'],
  }
  const stairs = subject(2, 'stairs', -1.6, -1.6, -6.4, 1.35, 0.8, 1.2)
  stairs.observation = { ...stairs.observation!, group: 5 }
  const input = scene([deck, stairs], link(2, 'meetsEdge', 1, 'landing', 'frontEdge'))
  const visible = (s: Reconstruction) =>
    visibility(
      s,
      s.objects.map((o) => o.origin),
      s.original,
      160,
      160,
    ).objects[1]
  assert.equal(visible(input).visible, 0)
  const fitted = fitApproaches(input)
  const view = visible(fitted)
  assert.ok(view.visible > view.area * 0.9)
  assert.equal(fitted.objects[1], stairs)
  near(at(fitted.objects[0], 'frontEdge').z, at(stairs, 'landing').z, 0.05)
  const unlinked = scene([deck, stairs])
  assert.equal(fitApproaches(unlinked), unlinked)
})

test('measured stairs hidden by an ungrouped deck recover without fabricated links', () => {
  const deck = subject(1, 'platform', 0, -1.6, -7.2, 7, 0.8, 6)
  deck.box = { x: 0, y: 0.53, width: 1, height: 0.168 }
  deck.observation = {
    ...deck.observation!,
    visibility: 'cropped',
    edges: ['visible', 'cropped', 'visible', 'cropped'],
  }
  const stairs = subject(2, 'stairs', -1.6, -1.6, -6.4, 1.35, 0.8, 1.2)
  stairs.observation = {
    ...stairs.observation!,
    visibility: 'occluded',
    edges: ['visible', 'visible', 'visible', 'hidden'],
  }
  const input = scene([deck, stairs])
  const initial = preview(input).objects[1]
  assert.ok(initial.visible < 0.2 * initial.area)
  const restored = recoverOcclusion(input)
  const area = preview(restored).objects[1]
  assert.ok(area.visible > 0.85 * area.area)
  assert.equal(restored.objects[1], stairs)
  assert.equal(restored.relations?.length, 0)
  assert.equal(protects(restored)!(input), false)
  const hidden = scene([deck, stairs], link(2, 'behind', 1))
  assert.equal(recoverOcclusion(hidden), hidden)
})

test('an almost buried subject triggers a bounded correction on its blocker only', () => {
  const wall = subject(1, 'wall', 0, -1.5, -5.7, 4, 2.4, 0.1)
  const person = subject(2, 'seated', 0, -1.4, -6.5, 0.7, 1.4, 0.7)
  const input = scene([wall, person])
  const initial = preview(input).objects[1]
  assert.ok(initial.visible < 0.2 * initial.area)
  const restored = recoverOcclusion(input)
  assert.equal(restored.objects[1], person)
  const area = preview(restored).objects[1]
  assert.ok(area.visible > 0.5 * area.area)
  const adjusted = restored.objects[0]
  assert.ok(adjusted.width < 1.37 * wall.width)
  const box = meshBounds(original, 1, adjusted, adjusted.origin)!
  near(box.width, wall.box.width, 1e-6)
  near(box.height, wall.box.height, 1e-6)
  // Sparse texture away from both bodies leaves no usable colour samples
  // near the seated figure. Visibility must still guard the review pass.
  const data = new Uint8ClampedArray(128 * 128 * 4).fill(255)
  for (let y = 5; y < 35; y++) data.set([0, 0, 0, 255], 4 * (128 * y + 5))
  const evidence = photoEvidence(restored, undefined, { width: 128, height: 128, data })
  assert.equal(evidence?.accepts(input), false)
  const inferred = scene([wall, { ...person, observation: { ...person.observation!, visibility: 'inferred' } }])
  assert.equal(recoverOcclusion(inferred), inferred)
})
