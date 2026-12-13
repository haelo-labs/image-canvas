import test from 'node:test'
import assert from 'node:assert/strict'
import { Box3, Vector3 } from 'three'
import { payload, normalize, modelFor } from '../server/gemini.ts'
import {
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
import { parsePlan, ratios } from '../src/ai/protocol.ts'
import { renderFrame } from '../src/spatial/render.ts'
import { reframePrompt, spatialPrompt } from '../src/spatial/instructions.ts'
import { photoCamera } from '../src/spatial/viewport.ts'
import { sculpt } from '../src/spatial/geometry.ts'
import { fitScene } from '../src/spatial/fit.ts'
import { initialRectangle, measuredMesh } from './fixtures/measurement.ts'
import { fixture } from './fixtures/spatial.ts'

const photo = { width: 4284, height: 5712 }
const scene = reconstruct(JSON.stringify(fixture), photo)
const origins = scene.objects.map((s) => s.origin)
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`)

test('a camera request changes the shot independently of layer movement or rotation', () => {
  for (const prompt of [
    'reframe the photo as if it was taken from the left edge',
    'Take the shot from the right',
    'Orbit the camera 45 degrees to the left',
    'Reframe from above',
    'Tilt the camera up',
  ])
    assert.deepEqual(cameraIntent(prompt), { action: 'reframe', target: 'scene' })
  for (const prompt of [
    'rotate the person to the left',
    'move the boat to the left of the camera',
    'reframe as 16:9',
    'light from the right',
    'do not reframe the camera from the left',
  ])
    assert.equal(cameraIntent(prompt), undefined)
})

test('the planner can select a scene reframe without inventing camera parameters', () => {
  assert.deepEqual(parsePlan('{"action":"reframe","target":"scene"}'), { action: 'reframe', target: 'scene' })
  assert.throws(() => parsePlan('{"action":"reframe","azimuth":28}'))
})

test('scene analysis uses exactly one picture, a fixed schema and a text response', () => {
  const input = {
    task: 'scene' as const,
    prompt: 'Spatial scene',
    images: [{ mimeType: 'image/jpeg' as const, data: 'AAAA' }],
  }
  const config = payload(input).generationConfig
  assert.equal(modelFor(input), 'gemini-4-neon')
  assert.equal(config.thinkingConfig?.thinkingLevel, 'MEDIUM')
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

test('typed and spatial reframes use Nano Banana 3 High and preserve reference order at every ratio', () => {
  const image = { mimeType: 'image/png' as const, data: 'AAAA' }
  const guide = { mimeType: 'image/webp' as const, data: 'BBBB' }
  const job = {
    task: 'reframe' as const,
    size: '2K' as const,
    ratio: '3:4' as const,
    prompt: 'Reframe',
    images: [image, guide],
  }
  for (const ratio of [undefined, ...ratios]) {
    for (const images of [[image], [image, guide]]) {
      const request = { ...job, images, ratio }
      assert.equal(modelFor(request), 'gemini-nano-banana-3')
      const { contents, generationConfig } = payload(request)
      assert.deepEqual(contents[0].parts, [...images.map((inlineData) => ({ inlineData })), { text: 'Reframe' }])
      assert.equal(generationConfig.thinkingConfig?.thinkingLevel, 'HIGH')
      assert('imageConfig' in generationConfig)
      assert.equal(generationConfig.imageConfig?.imageSize, '2K')
      assert.equal(generationConfig.imageConfig?.aspectRatio, ratio)
    }
  }
  assert.throws(() => payload({ ...job, images: [] }))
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
      assert.deepEqual(frameBox(initialRectangle(model, s, p)), fixture.objects[i].box)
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
  near(initialRectangle(scene,s,p).height, s.box.height / 2)
  near(initialRectangle(scene,s,p).width, s.box.width / 2)
  const measured = measuredMesh(scene,s,p)
  near(moves[0].target.height, measured.height)
  near(moves[0].target.width, measured.width)
  near(moves[0].target.x, measured.x)
  near(moves[0].target.y, measured.y)
  const prompt = spatialPrompt(scene, moves)
  assert.match(prompt, /to the position and scale shown/)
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
  assert.match(prompt, /Remove "Walker"/)
  assert.match(prompt, /Move "Seated visitor"/)
  assert.doesNotMatch(prompt, /Move "Walker"/)
  assert.equal('target' in edits[0], false)
  assert.equal('target' in edits[1], true)
})

test('locked and reframed shots use the same named moves and deletions', () => {
  const positions = [null, { ...origins[1], x: 0.1, z: -6 }, ...origins.slice(2)]
  const padded = renderFrame({ width: 720, height: 540 })
  const frame = { ...scene.original, eye: { x: -1, y: 0, z: 0 } }
  const locked = spatialPrompt(scene, changes(scene, positions), padded.box)
  const moved = reframePrompt(scene, positions, frame)
  assert.match(locked, /mask in image 2/)
  assert.match(locked, /image 3 only for final positions/)
  assert.match(moved, /Match the camera angle and crop in image 2, including the background/)
  for (const prompt of [locked, moved]) {
    assert.match(prompt, /Remove "Walker"/)
    assert.match(prompt, /Move "Seated visitor"/)
    assert.doesNotMatch(prompt, /originalAnchor|[{}]|finalAnchor/)
  }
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
    assert.match(prompt, x < 0 ? /photographer's left/ : /photographer's right/)
    assert.match(prompt, /including the background/)
    assert.ok(prompt.includes('Remove "' + scene.objects[0].name + '"'))
    assert.ok(prompt.includes('Move "' + scene.objects[1].name + '"'))
  }
})

test('panning to face the stairs names the correct landmark and omits unrelated objects', () => {
  const subject = scene.objects[3]
  const x = subject.origin.x
  const shot = { ...scene.original, eye: { x, y: 0, z: 0 }, target: { ...scene.original.target, x } }
  const prompt = reframePrompt(scene, origins, shot)
  assert.ok(prompt.startsWith('Retake the photo in image 1 with the camera moved ' + (x < 0 ? 'left' : 'right')))
  assert.match(prompt, /directly in front of "Stone steps"\./)
  assert.match(prompt, /crop in image 2/)
  assert.doesNotMatch(prompt, /Walker|Tower|degrees|magnification/)
  const removed = origins.map((p, i) => (i === 3 ? null : p))
  const withoutSteps = reframePrompt(scene, removed, shot)
  assert.doesNotMatch(withoutSteps, /in front of "Stone steps"/)
  assert.match(withoutSteps, /Remove "Stone steps"/)
  const facingAway = { ...scene, objects: scene.objects.map((s, i) => (i === 3 ? { ...s, yaw: Math.PI } : s)) }
  assert.doesNotMatch(reframePrompt(facingAway, origins, shot), /in front of "Stone steps"/)
})

test('front-facing landmarks work across scenes and skip occluded, ambiguous or unknown fronts', () => {
  const cabinet = {
    name: 'Blue cabinet',
    kind: 'custom',
    box: [250, 350, 770, 650],
    depthCm: 500,
    thickness: 50,
    yaw: 0,
  }
  function prompt(...objects: object[]) {
    const data = reconstruct(JSON.stringify({ objects }), photo)
    const frame = { ...data.original, eye: { x: 0.03, y: 0, z: 0 }, target: { ...data.original.target, x: 0.03 } }
    return reframePrompt(
      data,
      data.objects.map((s) => s.origin),
      frame,
    )
  }
  assert.match(prompt(cabinet), /directly in front of "Blue cabinet"/)
  assert.doesNotMatch(prompt({ ...cabinet, yaw: 999 }), /directly in front/)
  assert.doesNotMatch(prompt({ ...cabinet, yaw: 90 }), /directly in front/)
  assert.doesNotMatch(
    prompt(cabinet, { ...cabinet, name: 'Ball', kind: 'sphere', depthCm: 120 }),
    /directly in front/,
  )
  assert.doesNotMatch(prompt(cabinet, { ...cabinet, name: 'Cabinet door' }), /directly in front/)
})

test('camera-only instructions use one short viewpoint description and no object placements', () => {
  const theta = (35 * Math.PI) / 180
  const radius = -scene.original.target.z
  const shot = { ...scene.original, eye: { x: radius * Math.sin(theta), y: 0, z: radius * (Math.cos(theta) - 1) } }
  const prompt = reframePrompt(scene, origins, shot)
  assert.match(prompt, /35 degrees to the photographer's right/)
  assert.doesNotMatch(prompt, /Shift|Move "|Remove|magnification|% across/)
  assert.ok(prompt.length < 280)
})

test('the render prompt distinguishes raising the lens from aiming it down', () => {
  const y = -scene.original.target.z * Math.tan(Math.PI / 6)
  const raised = { ...scene.original, eye: { x: 0, y, z: 0 } }
  assert.match(reframePrompt(scene, origins, raised), /camera moved higher.*Aim the lens 30 degrees down/)
  const level = { ...raised, target: { ...raised.target, y } }
  const prompt = reframePrompt(scene, origins, level)
  assert.match(prompt, /camera moved higher/)
  assert.doesNotMatch(prompt, /Aim the lens|degrees/)
})

test('two similar subjects are identified at their original and projected locations', () => {
  const pair = reconstruct(
    JSON.stringify({ objects: [fixture.objects[0], { ...fixture.objects[0], box: [493, 220, 956, 322] }] }),
    photo,
  )
  const positions = pair.objects.map((s, i) => ({ ...s.origin, x: i ? 0.25 : -0.25 }))
  const prompt = reframePrompt(pair, positions, pair.original)
  assert.match(prompt, /Move "Walker" .originally 67% across/)
  assert.match(prompt, /Move "Walker" .originally 27% across/)
  assert.equal(prompt.match(/shown near/g)?.length, 2)
  const single = reframePrompt(scene, [{ ...origins[2], x: 0 }, ...origins.slice(1)], scene.original)
  assert.match(single, /Move "Walker"/)
  assert.doesNotMatch(single, /original camera|XYZ/)
})

test('a building extends behind its measured facade in both the preview and camera bounds', () => {
  const data = fitScene(reconstruct(JSON.stringify({ objects: [{ ...fixture.objects[2], kind: 'building', yaw: 0 }] }), photo))
  const s = data.objects[0]
  const box = new Box3().setFromObject(sculpt(s).group, true)
  near(box.max.z, s.origin.z)
  near(box.min.z, s.origin.z - s.depth)
  assert.deepEqual(shotProjection(data.original, data.aspect).bounds(s, s.origin), frameBox(s.box))
})
