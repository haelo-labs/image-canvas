import test from 'node:test'
import assert from 'node:assert/strict'
import { modelFor, normalize, payload } from '../server/gemini.ts'
import { spatialPlanSchema, type RequestData } from '../src/ai/protocol.ts'
import { parseDirections, planningPrompt, reframePrompt, spatialPrompt, SpatialPlanMismatch } from '../src/spatial/instructions.ts'
import { changes, reconstruct, type Placements } from '../src/spatial/model.ts'
import { fixture } from './fixtures/spatial.ts'

const objects = fixture.objects.slice()
// A broad silhouette covers over half the steps when placed at their foot.
objects[0] = { ...objects[0], box: [493, 601, 956, 741] }
const model = reconstruct(JSON.stringify({ ...fixture, objects }), { width: 4284, height: 5712 })
const x = model.objects[3].origin.x
const shot = { ...model.original, eye: { x, y: 0, z: 0 }, target: { ...model.original.target, x } }
const positions: Placements = model.objects.map((s) => s.origin)
positions[0] = { ...model.objects[0].origin, x, z: -3.6 }
positions[1] = null
const edits = changes(model, positions)
const camera = 'Retake the photograph facing the stone steps head-on, with the tower behind them.'
const walk = {
  id: 1,
  action: 'move',
  subject: 'the man in a white shirt and dark cap',
  destination: 'to the ground directly in front of the steps',
}
const remove = { id: 2, action: 'remove', subject: 'the seated woman', destination: '' }

test('spatial planning accepts exactly three ordered inputs and only structured text from Neon', () => {
  const images = ['AAAA', 'BBBB', 'CCCC'].map((data) => ({ mimeType: 'image/webp' as const, data }))
  const job: RequestData = { task: 'spatialPlan', images, prompt: planningPrompt(model, positions, shot) }
  const data = payload(job)
  assert.equal(modelFor(job), 'gemini-4-neon')
  assert.deepEqual(data.contents[0].parts, [
    ...images.map((inlineData) => ({ inlineData })),
    { text: job.prompt },
  ])
  assert.equal(data.generationConfig.thinkingConfig?.thinkingLevel, 'LOW')
  assert.equal(data.generationConfig.responseJsonSchema, spatialPlanSchema)
  assert.equal(data.generationConfig.responseMimeType, 'application/json')
  assert.throws(() => payload({ ...job, images: images.slice(1) }))
  assert.throws(() => payload({ ...job, images: [...images, images[0]] }))
  assert.throws(() => payload({ ...job, size: '1K' }))
  assert.throws(() => payload({ ...job, ratio: '3:4' }))
  const text = JSON.stringify({ camera, edits: [walk, remove] })
  const reply = (parts: object[]) => ({ candidates: [{ finishReason: 'STOP', content: { parts } }] })
  assert.deepEqual(normalize(reply([{ text }]), 'spatialPlan'), { text, assets: [] })
  assert.throws(() =>
    normalize(reply([{ text }, { inlineData: { mimeType: 'image/png', data: 'AA==' } }]), 'spatialPlan'),
  )
})

test('camera translation and a foreground move preserve the covered stairs as the camera landmark', () => {
  const data = JSON.parse(planningPrompt(model, positions, shot).split('\n').at(-1)!)
  assert.equal(data.camera.facingLandmark, 'Stone steps')
  assert.deepEqual(data.requiredEdits, [{ id: 1, action: 'move' }, { id: 2, action: 'remove' }])
  assert.equal(data.camera.orbitRightDegrees, 0)
  assert.notDeepEqual(data.camera.from.eye, data.camera.to.eye)
  assert.deepEqual(
    data.objects.map((o: { action: string }) => o.action),
    ['move', 'remove', ...Array(7).fill('keep')],
  )
  assert.equal(data.objects[0].to[2], -3.6)
  assert.equal(data.objects[0].to[0], data.objects[3].to[0])
  assert.equal(data.objects[0].overlapsInFrontOf, data.objects[3].id)
  assert.deepEqual(data.objects[0].sourceBox, objects[0].box)
  assert.notDeepEqual(data.objects[0].targetBox, data.objects[0].sourceBox)
  assert.equal(data.objects[1].to, null)
  assert.equal(data.objects[1].targetBox, null)
  const directions = parseDirections(JSON.stringify({ camera, edits: [remove, walk] }), model, edits, true)
  const prompt = reframePrompt(model, positions, shot, directions)
  assert.match(prompt, /directly in front of "Stone steps"/)
  assert.ok(prompt.includes('camera moved ' + (x < 0 ? 'left' : 'right')))
  assert.match(prompt, /background perspective.*parallax/)
  assert.ok(prompt.includes(camera))
  assert.ok(prompt.includes('Move ' + walk.subject))
  assert.ok(prompt.includes(walk.destination))
  assert.ok(prompt.includes('Remove ' + remove.subject))
  assert.doesNotMatch(prompt, /image 3|[{}]|XYZ/)
})

test('locked-camera edits use the same verified destinations without a camera instruction', () => {
  const data = JSON.parse(planningPrompt(model, positions, null).split('\n').at(-1)!)
  assert.equal(data.camera.changed, false)
  assert.deepEqual(data.camera.from, data.camera.to)
  const directions = parseDirections(JSON.stringify({ camera, edits: [walk, remove] }), model, edits, false)
  const prompt = spatialPrompt(model, edits, undefined, directions)
  assert.ok(!prompt.includes(camera))
  assert.match(prompt, /Keep the camera fixed/)
  assert.match(prompt, /mask in image 2/)
  assert.ok(prompt.includes(walk.destination))
})

test('incomplete, duplicate, contradictory and unknown edits cannot silently change the instructions', () => {
  for (const result of [
    { camera, edits: [remove] },
    { camera, edits: [walk, walk] },
    { camera, edits: [walk, { ...remove, id: 4 }] },
    { camera, edits: [walk, { ...remove, id: 99 }] },
    { camera, edits: [{ ...walk, action: 'remove' }, remove] },
    { camera, edits: [{ ...walk, id: '1' }, remove] },
    { camera, edits: [walk, remove, {}] },
    null,
  ])
    assert.throws(
      () => parseDirections(JSON.stringify(result), model, edits, true),
      SpatialPlanMismatch,
    )
  assert.throws(() => parseDirections('{', model, edits, true), SpatialPlanMismatch)
})

test('optional wording never blocks a fully matched edit or sends invalid text to the renderer', () => {
  for (const bad of ['', ' . . ', null, 'near image #3', '{unknown}', 'a'.repeat(751)]) {
    const directions = parseDirections(
      JSON.stringify({ camera: bad, edits: [{ ...walk, subject: bad, destination: bad }, remove] }),
      model, edits, true,
    )
    const prompt = reframePrompt(model, positions, shot, directions)
    assert.equal(directions.camera, '')
    assert.match(prompt, /Move "Walker".*to the position and scale shown/)
    assert.match(prompt, /Remove the seated woman/)
    assert.match(prompt, /visible extent/)
    assert.match(prompt, /field of view/)
    assert.doesNotMatch(prompt, /near image|unknown|a{161}/)
  }
  const directions = parseDirections(JSON.stringify({ camera, edits: [
    { ...walk, destination: 'b'.repeat(301) }, { ...remove, subject: 'a'.repeat(161) },
  ] }), model, edits, false)
  const prompt = spatialPrompt(model, edits, undefined, directions)
  assert.ok(prompt.includes(walk.subject))
  assert.match(prompt, /Remove "Seated visitor"/)
  assert.doesNotMatch(prompt, /b{301}|a{161}/)
})

test('a camera-only change uses the saved camera even when the planner gives a blank description', () => {
  const origins = model.objects.map(s => s.origin)
  const data = JSON.parse(planningPrompt(model, origins, shot).split('\n').at(-1)!)
  assert.deepEqual(data.requiredEdits, [])
  const directions = parseDirections('{"camera":"","edits":[]}', model, [], true)
  const prompt = reframePrompt(model, origins, shot, directions)
  assert.match(prompt, /field of view/)
  assert.match(prompt, /background perspective/)
  assert.doesNotMatch(prompt, /Move "|Remove "/)
  assert.throws(() => parseDirections(JSON.stringify({ camera, edits: [walk] }), model, [], true), SpatialPlanMismatch)
})

test('camera-only projection isolates parallax from explicit movement and deletion', () => {
  const data = JSON.parse(planningPrompt(model, positions, shot).split('\n').at(-1)!)
  const [walker, visitor, tower] = data.objects
  assert.notDeepEqual(walker.sourceVisibleBox, walker.cameraOnlyVisibleBox)
  assert.notDeepEqual(walker.cameraOnlyBox, walker.targetBox)
  assert.deepEqual(tower.cameraOnlyBox, tower.targetBox)
  assert(visitor.cameraOnlyBox)
  assert.equal(visitor.targetBox, null)
  assert.equal(data.camera.rangeRatio, 1)
  assert.deepEqual(data.camera.eyeRightUpForward, data.camera.aimRightUpForward)
  assert.equal(walker.targetLandmarks.head.length, 2)
  const directions = parseDirections(JSON.stringify({ camera, edits: [remove, walk] }), model, edits, true)
  const prompt = reframePrompt(model, positions, shot, directions)
  assert.match(prompt, /field of view/)
  assert.match(prompt, /foot contact/)
  assert.match(prompt, /visible extent/)
  assert.match(prompt, /lettering/)
})

test('planner camera contradictions and off-frame destinations yield to measured evidence', () => {
  const offscreen = [{ ...positions[0]!, x: 200 }, ...positions.slice(1)]
  const directions = parseDirections(
    JSON.stringify({ camera: 'Keep the original camera angle and rotate the tower.', edits: [remove, walk] }),
    model,
    edits,
    true,
  )
  const prompt = reframePrompt(model, offscreen, shot, directions)
  assert.doesNotMatch(prompt, /rotate the tower|directly in front of the steps/)
  assert.match(prompt, /outside the frame/)
  assert.match(prompt, /camera moved/)
})
