import test from 'node:test'
import assert from 'node:assert/strict'
import { Box3, Mesh, Raycaster, Vector2, Vector3, type Group } from 'three'
import { sculpt, sculptScene } from '../src/spatial/geometry.ts'
import { fitSubject } from '../src/spatial/fit.ts'
import { frameBox, reconstruct, type Position, type Subject } from '../src/spatial/model.ts'
import { primitives } from '../src/spatial/observations.ts'
import { localMesh, projector } from '../src/spatial/projection.ts'
import { visibility } from '../src/spatial/visibility.ts'
import { fixture } from './fixtures/spatial.ts'

const raw = { name: 'Subject', box: [300, 250, 650, 650], depthCm: 500, thickness: 75, yaw: 35, count: 4 }
const size = { width: 1280, height: 720 }
function sample(kind: Subject['kind'], custom: object = {}) {
  const data = { objects: [{ ...raw, kind, ...custom }] }
  return reconstruct(JSON.stringify(data), size)
}

function triangles(group: Group) {
  let total = 0
  group.traverse((o) => {
    if (o instanceof Mesh) {
      total += (o.geometry.index ?? o.geometry.attributes.position).count / 3
      assert.ok(o.geometry.attributes.position.array.every(Number.isFinite))
      assert.ok(o.geometry.attributes.normal.array.every(Number.isFinite))
    }
  })
  return total
}

function near(a: number, b: number, tolerance = 1e-5) {
  assert.ok(Math.abs(a - b) < tolerance, a + ' vs ' + b)
}

test('rotated treads, furniture and elevated contact anchors agree with raycast mesh surfaces', () => {
  for (const kind of [
    'table',
    'platform',
    'chair',
    'stairs',
    'sofa',
    'bed',
    'shelf',
    'cabinet',
    'floor',
    'vehicle',
  ] as const) {
    const s = sample(kind, { structure: { seat: 44, bays: 3 } }).objects[0]
    for (const detail of [1, 2.8]) {
      const {
        group,
        features: { anchors, supports },
      } = sculpt(s, detail)
      group.updateMatrixWorld()
      assert.ok(supports.length)
      for (const surface of supports) {
        const { center, width, depth, yaw, name } = surface
        near(yaw, s.yaw)
        assert.ok(width > 0 && depth > 0)
        assert.deepEqual(center, anchors[name])
        const point = new Vector3().copy(center).add(s.origin)
        const ray = new Raycaster(point.clone().add(new Vector3(0, 0.001, 0)), new Vector3(0, -1, 0))
        const hits = ray.intersectObject(group)
        assert.ok(hits.length, kind + ' ' + name)
        near(hits[0].point.y, point.y)
      }
      if (kind === 'stairs') {
        near(anchors.landing.y, s.height)
        near(anchors.bottom.y, 0)
        for (let k = 1; k <= s.count; k++) near(anchors['tread' + k].y, (k * s.height) / s.count)
      }
    }
  }
})

test('tier proportions and entry positions are adjustable, and no storey is disconnected', () => {
  const modern = sample('building', { yaw: 0, structure: { opening: 29, stories: [55, 25, 10, 10] } }).objects[0]
  const {
    group,
    features: { anchors },
  } = sculpt(modern)
  assert.ok(anchors.entrance.x < 0 && anchors.roof1Left.y > modern.height * 0.5)
  group.updateMatrixWorld()
  for (let i = 1; i < 100; i++) {
    const from = new Vector3().copy(modern.origin).add(new Vector3(0, (modern.height * i) / 100, 1))
    const hits = new Raycaster(from, new Vector3(0, 0, -1)).intersectObject(group)
    assert.ok(hits.length, 'gap at ' + i)
  }
  const temple = sample('pagoda', { structure: { pitch: 32, overhang: 47, taper: 33 } }).objects[0]
  const { group: tower, features } = sculpt(temple)
  const { xyz } = localMesh(tower)
  const point = new Vector3()
  for (const name of ['spireTip', 'roof1Left', 'roof2Right', 'roof3Left', 'roof4Right']) {
    let best = Infinity
    const target = new Vector3().copy(features.anchors[name])
    for (let i = 0; i < xyz.length; i += 3) best = Math.min(best, point.fromArray(xyz, i).distanceTo(target))
    assert.ok(best < 1e-5, name)
  }
})

test('a fence opening spans both rails and post rows, and wall openings admit a doorway', () => {
  for (const kind of ['fence', 'wall'] as const) {
    const s = sample(kind, { structure: { opening: 37, openingWidth: 22 } }).objects[0]
    const {
      group,
      features: { anchors },
    } = sculpt(s)
    group.updateMatrixWorld()
    const forward = new Vector3(Math.sin(s.yaw), 0, Math.cos(s.yaw))
    const point = new Vector3().copy(anchors.opening).add(s.origin).addScaledVector(forward, 4)
    for (let i = 1; i <= 9; i++) {
      point.y = s.origin.y + (s.height * (i + 0.5)) / 10
      const hits = new Raycaster(point, forward.clone().negate()).intersectObject(group)
      assert.equal(hits.length > 0, kind === 'wall' && i >= 8)
    }
  }
})

test('vehicle heading is rigid and wheelbase adjusts between four grounded contacts', () => {
  function measure(wheelbase: number) {
    const s = sample('vehicle', { structure: { wheelbase, cabin: 55, taper: 37 }, thickness: 220 }).objects[0]
    const { anchors } = sculpt(s).features
    for (const end of ['Front', 'Rear'])
      for (const side of ['Left', 'Right']) near(anchors['wheel' + end + side + 'Contact'].y, 0)
    const axis = new Vector3().copy(anchors.wheelFrontLeft).sub(anchors.wheelRearLeft)
    near(Math.atan2(axis.x, axis.z), s.yaw)
    return axis.length()
  }
  assert.ok(measure(72) > measure(53) * 1.25)
})

test('both tire and hub rims stay circular in world space after independent width and height fits', () => {
  for (const [yaw, thickness, height] of [
    [-58, 220, 1.3],
    [90, 260, 0.8],
    [13, 115, 2.7],
  ]) {
    const s = { ...sample('vehicle', { yaw, thickness }).objects[0], height }
    const forward = new Vector3(Math.sin(s.yaw), 0, Math.cos(s.yaw))
    for (const detail of [1, 3.8]) {
      const {
        group,
        features: { anchors },
      } = sculpt(s, detail)
      const { xyz } = localMesh(group)
      for (const end of ['Front', 'Rear'])
        for (const side of ['Left', 'Right']) {
          const name = 'wheel' + end + side
          const center = new Vector3().copy(anchors[name])
          const contact = new Vector3().copy(anchors[name + 'Contact'])
          near(contact.y, 0)
          const outward = new Vector3(forward.z, 0, -forward.x).multiplyScalar(side === 'Right' ? 1 : -1)
          const point = new Vector3()
          let tire = 0,
            hub = 0,
            low = Infinity
          for (let i = 0; i < xyz.length; i += 3) {
            point.fromArray(xyz, i)
            if (point.dot(forward) * center.dot(forward) < 0 || point.sub(center).dot(outward) <= 0) continue
            const radius = Math.hypot(point.y, point.dot(forward))
            if (radius < 1e-5) continue // center of cap
            low = Math.min(low, point.y + center.y)
            if (radius < center.y * 0.8) {
              near(radius, 0.6 * center.y)
              hub++
            } else {
              near(radius, center.y)
              tire++
            }
          }
          near(low, 0)
          assert.ok(tire >= 40 && hub >= 40)
        }
    }
  }
})

test('both shoe contacts are on the sole and touch ground through yaw and detail changes', () => {
  for (const kind of ['walking', 'person', 'seated'] as const) {
    const s = sample(kind, { yaw: -61, box: [150, 435, 840, 570] }).objects[0]
    for (const detail of [1, 3.8]) {
      const {
        group,
        features: { anchors },
      } = sculpt(s, detail)
      const { xyz } = localMesh(group)
      const point = new Vector3()
      for (const shoe of [anchors.shoeLeft, anchors.shoeRight]) {
        const target = new Vector3().copy(shoe)
        near(target.y, 0)
        let distance = Infinity
        for (let i = 0; i < xyz.length; i += 3)
          distance = Math.min(distance, point.fromArray(xyz, i).distanceTo(target))
        near(distance, 0)
      }
    }
  }
})

test('joint anchors use observed pose and reject a collapsed skeleton', () => {
  const joints = [
    [50, 94, 58],
    [27, 81, 61],
    [75, 82, 35],
    [18, 66, 74],
    [82, 65, 56],
    [8, 52, 92],
    [94, 48, 70],
    [36, 48, 46],
    [67, 48, 53],
    [34, 26, 52],
    [72, 27, 48],
    [31, 5, 50],
    [73, 6, 54],
  ]
  function pose(points?: number[][]) {
    const s = sample('person', { joints: points, box: [150, 435, 840, 570], yaw: 0 }).objects[0]
    return sculpt(s).features.anchors
  }
  const measured = pose(joints)
  assert.ok(measured.shoulderLeft.z > measured.shoulderRight.z)
  near(measured.shoeLeft.y, 0)
  assert.deepEqual(pose(Array(13).fill([10, 10, 90])), pose())
})

test('profile, mirrored and repeated components are deterministic and bounded, with safe invalid profiles', () => {
  const parts = primitives.map((shape, i) => ({
    shape,
    values: [5, 10 + i * 7, 45, 9, 10, 12, 17],
    spacing: 7,
    repeat: 100,
    mirror: true,
    profile: shape === 'lathe' ? [40, 0, 85, 40, 40, 100] : [0, 0, 100, 0, 50, 100],
  }))
  const s = sample('custom', { parts }).objects[0]
  const a = sculpt(s),
    b = sculpt(s)
  assert.deepEqual(localMesh(a.group), localMesh(b.group))
  assert.ok(triangles(a.group) < 40000)
  const anchors = Object.keys(a.features.anchors).filter((k) => k.startsWith('part'))
  assert.ok(anchors.length <= 48 && anchors.includes('part11Mirror'))
  const tiny = { shape: 'lathe', values: [50, 50, 50, 70, 70, 70, 0], profile: [1e-12, 0, 1e-12, 50, 1e-12, 100] }
  const fallback = sculpt(sample('custom', { parts: [tiny] }).objects[0])
  assert.ok(localMesh(fallback.group).xyz.every(Number.isFinite))
  for (const profile of [
    [1, 1, 1, 1, 1, 1],
    [0, 0, 75, 75, 75, 0, 0, 75],
  ]) {
    const part = { shape: 'extrusion', values: [50, 50, 50, 70, 70, 70, 10], profile }
    const model = sculpt(sample('custom', { parts: [part] }).objects[0])
    assert.equal(triangles(model.group), 12)
    assert.ok(!new Box3().setFromObject(model.group, true).isEmpty())
  }
})

test('silhouette extent and contact anchors remain aligned through motion and idle detail changes', () => {
  for (const kind of ['pagoda', 'stairs', 'vehicle', 'walking', 'chair', 'table', 'conifer', 'sphere'] as const) {
    const scene = sample(kind)
    const s = scene.objects[0]
    const low = sculpt(s),
      high = sculpt(s, 3.8)
    const camera = projector(scene.original, scene.aspect)
    function bounds(group: Group) {
      const r = camera.bounds(localMesh(group), s.origin)!
      return [r.x * size.width, r.y * size.height, (r.x + r.width) * size.width, (r.y + r.height) * size.height]
    }
    const from = bounds(low.group),
      to = bounds(high.group)
    from.forEach((value, i) => near(value, to[i], 1))
    function projected(p: Position) {
      return camera.project(new Vector3().copy(s.origin).add(p))!
    }
    for (const [name, point] of Object.entries(low.features.anchors)) {
      const a = projected(point),
        b = projected(high.features.anchors[name])
      assert.ok(Math.hypot((a.x - b.x) * size.width, (a.y - b.y) * size.height) < 1, kind + ' ' + name)
    }
  }
})

test('adaptive scene allocation stays below two million visible triangles even with a crowded subject list', () => {
  const crowded = Array.from({ length: 24 }, (_, i) => ({ ...fixture.objects[i % 2], name: 'Visitor ' + i }))
  const scene = reconstruct(JSON.stringify({ objects: crowded }), size)
  const models = sculptScene(scene.objects)
  const moving = models.reduce((n, m) => n + triangles(m.proxy), 0)
  const full = models.reduce((n, m) => n + triangles(m.full ?? m.proxy), 0)
  assert.ok(moving < full && full <= 2_000_000)
})

test('horizontal slab reconstruction separates perspective depth from vertical thickness under pitch and roll', () => {
  for (const kind of ['floor', 'ceiling', 'platform'] as const) {
    const camera = { focal: 1000, pitch: 8, roll: 4, horizon: 475 }
    const data = { ...raw, kind, yaw: 20, thickness: 75, structure: { thickness: kind === 'platform' ? 10 : 2 } }
    const original = reconstruct(JSON.stringify({ ...camera, objects: [data] }), size)
    const view = projector(original.original, original.aspect)
    const { yaw } = original.objects[0]
    const c = Math.cos(yaw),
      s = Math.sin(yaw)
    const truth = {
      ...original.objects[0],
      origin: { x: 0.4, y: kind === 'ceiling' ? 1.45 : -1.55, z: -6 },
      width: 4 * c + 3 * s,
      depth: 4 * s + 3 * c,
      height: kind === 'platform' ? 0.4 : 0.08,
    }
    const target = view.bounds(localMesh(sculpt(truth).group), truth.origin)!
    const input = { ...data, box: frameBox(target), depthCm: Math.round(view.depthAt(truth.origin) * 100) }
    const observed = reconstruct(JSON.stringify({ ...camera, objects: [input] }), size)
    const solved = fitSubject(observed, observed.objects[0])
    near(view.depthAt(solved.origin), view.depthAt(observed.objects[0].origin))
    near(solved.height, truth.height, 0.005)
    near(solved.origin.y, truth.origin.y, 0.015)
    const projected = view.bounds(localMesh(sculpt(solved).group), solved.origin)!
    for (const [i, v] of frameBox(projected).entries()) near(v, input.box[i], 1.01)
  }
})

test('cropped floor remains finite below the lens, with a thin surface and a visible far edge', () => {
  const data = { ...raw, kind: 'floor', id: 1, yaw: 0, box: [650, 0, 1000, 1000], edges: 'vccc' }
  const chair = { ...raw, kind: 'chair', id: 2, depthCm: 400, box: [460, 350, 820, 570] }
  const relations = [{ a: 2, b: 1, kind: 'restsOn', confidence: 95 }]
  const scene = reconstruct(JSON.stringify({ focal: 1000, horizon: 450, objects: [data, chair], relations }), size)
  const s = fitSubject(scene, scene.objects[0])
  const view = projector(scene.original, scene.aspect)
  const projected = view.bounds(localMesh(sculpt(s).group), s.origin)!
  near(s.origin.y + s.height, scene.objects[1].origin.y, 0.05)
  near(projected.y, 0.65, 0.002)
  assert.ok(projected.x <= 0 && projected.x + projected.width >= 1)
  assert.ok(s.height < 0.25 && s.depth > 2 && s.depth < 9.5)
})

test('depth and object IDs agree with independent Three raycasts across near clipping and occlusion', () => {
  const part = {
    shape: 'extrusion',
    values: [20, 50, 45, 25, 40, 25, 12],
    profile: [0, 0, 100, 0, 50, 100],
    mirror: true,
  }
  const rect = { name: 'subject', depthCm: 500, box: [230, 180, 750, 850], yaw: 12, thickness: 50 }
  const data = {
    horizon: 420,
    pitch: 9,
    roll: 8,
    principal: [530, 550],
    focal: 1100,
    objects: [
      { ...rect, kind: 'stairs', count: 6 },
      { ...rect, kind: 'vehicle', depthCm: 420, box: [480, 400, 850, 900], yaw: -52, thickness: 180 },
      {
        ...rect,
        kind: 'fence',
        depthCm: 390,
        thickness: 5,
        box: [430, 120, 670, 550],
        structure: { opening: 45, openingWidth: 18 },
      },
      { ...rect, kind: 'custom', depthCm: 300, box: [200, 150, 480, 550], parts: [part] },
    ],
  }
  const scene = reconstruct(JSON.stringify(data), size)
  const meshes = scene.objects.map((s) => {
    const { group } = sculpt(s)
    group.updateMatrixWorld(true)
    return group
  })
  const ray = new Raycaster()
  const width = 256,
    height = 144
  for (const eye of [scene.original.eye, { x: -1, y: 0.22, z: 0.15 }, { x: 0.12, y: -0.04, z: -2.95 }]) {
    const frame = { ...scene.original, eye }
    const view = projector(frame, scene.aspect)
    const actual = visibility(
      scene,
      scene.objects.map((s) => s.origin),
      frame,
      width,
      height,
    )
    for (let y = 2; y < height; y += 5)
      for (let x = 3; x < width; x += 7) {
        const k = x + width * y
        ray.setFromCamera(new Vector2((2 * (x + 0.5)) / width - 1, 1 - (2 * (y + 0.5)) / height), view.camera)
        const hit = ray.intersectObjects(meshes, true).find((h) => {
          const d = view.depthAt(h.point)
          return d >= view.camera.near && d <= view.camera.far
        })
        if (!hit) {
          assert.equal(actual.ids[k], 0)
          continue
        }
        let node = hit.object
        while (node.parent) node = node.parent
        assert.equal(actual.ids[k], meshes.findIndex((m) => m === node) + 1)
        near(actual.depth[k], view.depthAt(hit.point))
      }
  }
})
