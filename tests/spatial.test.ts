import test from 'node:test'
import assert from 'node:assert/strict'
import { Box3, Vector3 } from 'three'
import { payload, normalize } from '../server/gemini.ts'
import {
  cameraView,
  changes,
  constrain,
  frameBox,
  projectBox,
  reconstruct,
  reconstructPrompt,
  sceneSchema,
  shotProjection,
} from '../src/spatial/model.ts'
import { cameraIntent } from '../src/ai/intent.ts'
import { parsePlan } from '../src/ai/protocol.ts'
import { reframePrompt, renderFrame, spatialPrompt } from '../src/spatial/render.ts'
import { photoCamera } from '../src/spatial/viewport.ts'
import { sculpt } from '../src/spatial/geometry.ts'
import { fixture } from './fixtures/spatial.ts'

const photo = { width: 4284, height: 5712 }
const scene = reconstruct(JSON.stringify(fixture), photo)
const origins = scene.objects.map((s) => s.origin)
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`)

test('a camera request changes the shot independently of layer movement or rotation', () => {
  for (const [prompt, degrees] of [
    ['reframe the photo as if it was taken from the left edge', -35],
    ['Take the shot from the right', 25],
    ['Orbit the camera 45 degrees to the left', -45],
  ] as const) {
    const intent = cameraIntent(prompt)!
    assert.equal(intent.action, 'reframe')
    assert.equal(intent.target, 'scene')
    near(shotProjection(cameraView(scene, intent), scene.aspect).azimuth, degrees)
  }
  for (const prompt of [
    'rotate the person to the left',
    'move the boat to the left of the camera',
    'reframe as 16:9',
    'light from the right',
    'do not reframe the camera from the left',
  ])
    assert.equal(cameraIntent(prompt), undefined)
})

test('planned camera shots validate angles, lens changes and scene depth', () => {
  const plan = parsePlan('{"action":"reframe","azimuth":28,"elevation":22,"zoomPercent":115}')
  const camera = cameraView(scene, plan)
  near(shotProjection(camera, scene.aspect).elevation, 22)
  near(camera.focal, scene.focal * 1.15)
  assert.throws(() => parsePlan('{"action":"reframe","azimuth":181}'))
  assert.throws(() => parsePlan('{"action":"reframe","elevation":-91}'))
  assert.throws(() => parsePlan('{"action":"reframe","zoomPercent":0}'))
  assert.throws(() => parsePlan('{"action":"edit","azimuth":20}'))
})

test('scene analysis uses exactly one picture, a fixed schema and a text response', () => {
  const input = {
    task: 'scene' as const,
    prompt: 'Spatial scene',
    images: [{ mimeType: 'image/jpeg' as const, data: 'AAAA' }],
  }
  const config = payload(input).generationConfig
  assert.equal(config.responseJsonSchema, sceneSchema)
  assert.doesNotMatch(JSON.stringify(config.responseJsonSchema), /"minItems"|"maxItems"|"enum"/)
  assert.equal(config.responseMimeType, 'application/json')
  assert.throws(() => payload({ ...input, images: [] }))
  assert.throws(() => payload({ ...input, images: [...input.images, ...input.images] }))
  const text = JSON.stringify(fixture)
  const reply = { candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] }
  assert.equal(normalize(reply, 'scene').text, text)
  assert.throws(() => normalize(reply, 'image'))
})

test('scene output limits and tuple lengths are enforced locally', () => {
  const tower = fixture.objects[2]
  const part = { shape: 'box', values: [20, 40, 50, 70, 80, 40, 0] }
  const items = [
    { ...tower, box: [1, 2, 3] },
    { ...tower, kind: 'unknown' },
    { ...tower, parts: [{ ...part, values: [20, 40] }], joints: Array(13).fill([10, 20]) },
    { ...tower, parts: Array(18).fill(part) },
  ]
  const { objects } = reconstruct(JSON.stringify({ ...fixture, objects: items }), photo)
  assert.equal(objects.length, 2)
  assert.equal(objects[0].joints, undefined)
  assert.deepEqual(objects[0].parts, [])
  assert.equal(objects[1].parts.length, 12)
  assert.match(reconstructPrompt, /1 to 24/)
  assert.match(reconstructPrompt, /pagoda/)
})

test('the locked perspective camera reproduces the measured frame at each depth', () => {
  for (const size of [photo, { width: 2000, height: 550 }]) {
    const model = reconstruct(JSON.stringify(fixture), size)
    const camera = photoCamera(model)
    model.objects.forEach((s, i) => {
      const p = s.origin
      assert.deepEqual(frameBox(projectBox(model, s, p)), fixture.objects[i].box)
      const foot = new Vector3(p.x, p.y, p.z).project(camera)
      near(foot.x * 0.5 + 0.5, s.box.x + s.box.width / 2)
      near(0.5 - foot.y * 0.5, s.box.y + s.box.height)
    })
  }
  assert.ok(origins[0].z > origins[2].z)
  assert.ok(origins[1].z > origins[3].z)
  assert.deepEqual(changes(scene, origins), [])
})

test('dragging changes perspective and location, constrains the shot and describes only moved objects', () => {
  const s = scene.objects[0]
  const p = constrain(scene, s, { ...s.origin, x: -0.7, z: s.origin.z * 2 })
  const moves = changes(scene, [p, ...origins.slice(1)])
  assert.equal(moves.length, 1)
  assert.equal(moves[0].action, 'move')
  near(moves[0].target.height, s.box.height / 2)
  near(moves[0].target.width, s.box.width / 2)
  const prompt = spatialPrompt(scene, moves)
  assert.match(prompt, /"distanceRatio":2/)
  assert.match(prompt, /Walker/)
  assert.doesNotMatch(prompt, /Seated visitor/)
  for (const x of [-500, 500])
    for (const z of [-200, 200]) {
      const c = constrain(scene, s, { x, y: s.origin.y, z })
      const r = projectBox(scene, s, c)
      assert.ok(r.x >= -1e-8 && r.x + r.width <= 1.000001 && r.y >= -1e-8 && r.y + r.height <= 1.000001)
      near(c.y, s.origin.y)
    }
})

test('each object has volume, a ground anchor, and at least one selectable solid', () => {
  const custom = {
    ...fixture.objects[0],
    kind: 'custom',
    parts: [{ shape: 'box', values: [50, 40, 70, 25, 20, 20, 4] }],
  }
  const pose = {
    ...fixture.objects[0],
    joints: [
      [50, 92, 50],
      [23, 81, 50],
      [75, 81, 50],
      [15, 63, 40],
      [73, 69, 34],
      [1, 52, 60],
      [82, 59, 61],
      [37, 49, 44],
      [63, 49, 45],
      [40, 28, 47],
      [60, 26, 52],
      [25, 4, 50],
      [61, 4, 52],
    ],
  }
  const objects = [...fixture.objects, custom, pose]
  const model = reconstruct(JSON.stringify({ ...fixture, objects }), photo)
  assert.equal(model.objects.length, objects.length)
  for (const s of model.objects) {
    const { group } = sculpt(s)
    const box = new Box3().setFromObject(group, true)
    const size = box.getSize(new Vector3())
    near(box.min.y, s.origin.y)
    near(size.x, s.width)
    near(size.y, s.height)
    near(size.z, s.depth)
    assert.ok(size.z > 0 && group.children[0].children.length > 0)
  }
})

test('rejects empty or malformed analysis and limits untrusted geometry', () => {
  for (const input of [
    '{}',
    'invalid',
    '{"objects":[]}',
    JSON.stringify({ objects: Array(25).fill(fixture.objects[0]) }),
  ])
    assert.throws(() => reconstruct(input, photo))
  const obj = { ...fixture.objects[2], count: 100000, parts: [{ shape: 'mesh', values: [] }], joints: [{}] }
  const model = reconstruct(JSON.stringify({ objects: [{}, null, obj] }), photo)
  assert.equal(model.objects.length, 1)
  assert.equal(model.objects[0].count, 12)
  assert.equal(model.objects[0].joints, undefined)
  assert.deepEqual(model.objects[0].parts, [])
})

test('removed objects use only their original footprint alongside moved subjects', () => {
  const positions = [null, { ...origins[1], x: 0.1 }, ...origins.slice(2)]
  const edits = changes(scene, positions)
  assert.deepEqual(
    edits.map((e) => e.action),
    ['remove', 'move'],
  )
  const prompt = spatialPrompt(scene, edits)
  const { subjects: actions } = JSON.parse(prompt.split('\n').at(-1)!)
  assert.equal(actions[0].action, 'remove')
  assert.equal(actions[0].subject, scene.objects[0].name)
  assert.deepEqual(actions[0].from, fixture.objects[0].box)
  assert.equal(actions[0].finalAnchor, undefined)
  assert.equal(actions[0].to, undefined)
  assert.ok(actions[1].to)
})

test('locked and reframed shots share stable subject IDs and the same starting camera and world anchors', () => {
  const positions = [null, { ...origins[1], x: 0.1, z: -6 }, ...origins.slice(2)]
  const padded = renderFrame({ width: 720, height: 540 })
  const frame = { ...scene.original, eye: { x: -1, y: 0, z: 0 } }
  const locked = JSON.parse(spatialPrompt(scene, changes(scene, positions), padded.box).split('\n').at(-1)!)
  const moved = JSON.parse(reframePrompt(scene, positions, frame).split('\n').at(-1)!)
  assert.deepEqual(locked.photoArea, [4, 11, 996, 989])
  assert.deepEqual(locked.original, moved.original)
  assert.deepEqual(moved.original.eye, { x: 0, y: 0, z: 0 })
  assert.deepEqual(moved.camera.eye, frame.eye)
  for (const i of [0, 1]) {
    const before = locked.subjects[i],
      after = moved.subjects[i]
    assert.equal(before.id, after.id)
    assert.deepEqual(before.originalAnchor, after.originalAnchor)
    assert.ok(Math.abs(before.originalAnchor.x - origins[i].x) < 0.0001)
    assert.deepEqual(before.finalAnchor, after.finalAnchor)
  }
  assert.equal(moved.subjects[1].finalAnchor.x, 0.1)
  assert.equal(moved.subjects[1].finalAnchor.z, -6)
})

test('camera requests share an aligned frame and translate coordinates into padding', () => {
  const portrait = renderFrame(photo)
  assert.deepEqual(portrait.size, { width: 1536, height: 2048 })
  assert.deepEqual([portrait.x, portrait.y], [0, 0])
  for (const [width, height] of [
    [5712, 4284],
    [720, 540],
    [101, 800],
    [8192, 1024],
    [512, 512],
    [37, 37],
  ]) {
    const frame = renderFrame({ width, height })
    for (const edge of [frame.width, frame.height]) assert(edge >= 512 && edge <= 2048 && edge % 32 === 0)
    assert(frame.x >= 0 && frame.y >= 0)
    assert(frame.x + frame.size.width <= frame.width && frame.y + frame.size.height <= frame.height)
  }
  const odd = renderFrame({ width: 720, height: 540 })
  assert.deepEqual(odd.box({ x: 0, y: 0, width: 1, height: 1 }), [4, 11, 996, 989])
})

test('reframed coordinates match the live camera on both sides, with pan and an off-center horizon', () => {
  for (const x of [-2, 2]) {
    const frame = {
      eye: { x, y: 1.1, z: 0.4 },
      target: { x: 0.15, y: -0.6, z: -5 },
      horizon: 0.41,
      focal: 1.12,
    }
    const camera = photoCamera({ ...scene, ...frame })
    camera.position.copy(frame.eye)
    camera.lookAt(new Vector3().copy(frame.target))
    camera.updateMatrixWorld()
    const projection = shotProjection(frame, scene.aspect)
    assert.equal(Math.sign(projection.azimuth), Math.sign(x))
    for (const p of origins) {
      const expected = new Vector3().copy(p).project(camera)
      const actual = projection.project(p)!
      near(actual.x, 0.5 + expected.x / 2)
      near(actual.y, 0.5 - expected.y / 2)
    }
    const positions = [null, { ...origins[1], x: -0.2 }, ...origins.slice(2)]
    const prompt = reframePrompt(scene, positions, frame)
    assert.match(prompt, x < 0 ? /camera is on the LEFT/ : /camera is on the RIGHT/)
    const { subjects, leftToRight } = JSON.parse(prompt.split('\n').at(-1)!)
    assert.ok(leftToRight.includes(subjects[2].subject))
    assert.ok(!leftToRight.includes(subjects[0].subject))
    assert.equal(subjects[0].action, 'remove')
    assert.equal(subjects[0].finalBox, undefined)
    assert.equal(subjects[1].action, 'move')
    assert.equal(subjects[2].action, 'keep in world')
    assert.ok(Array.isArray(subjects[2].finalBox))
    assert.ok(subjects[1].depth < subjects[2].depth)
  }
})
