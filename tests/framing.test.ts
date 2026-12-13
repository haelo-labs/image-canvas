import test from 'node:test'
import assert from 'node:assert/strict'
import { assessMotion } from '../src/spatial/fidelity.ts'
import {
  cameraBrief,
  cameraChange,
  framingEvidence,
  layoutBrief,
  reframeArea,
} from '../src/spatial/framing.ts'
import type { Framing, Reconstruction, Subject } from '../src/spatial/model.ts'
import { visibility } from '../src/spatial/visibility.ts'
import { movedSilhouettes } from '../src/spatial/silhouette.ts'

const original: Framing = { eye: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: -5 }, focal: 1, horizon: 0.5 }
const wall: Subject = {
  name: 'Facade',
  kind: 'wall',
  box: { x: 0, y: 0, width: 1, height: 1 },
  width: 9,
  height: 9,
  depth: 0.1,
  footprintRatio: 0.1 / 9,
  origin: { x: 0, y: -4.5, z: -6.05 },
  yaw: 0,
  parts: [],
  count: 1,
}
const scene: Reconstruction = {
  objects: [wall],
  focal: 1,
  aspect: 1,
  horizon: 0.5,
  original,
  depthSource: 'layout',
}

test('dolly, lens zoom, orbital rotation, aiming and lateral displacement are independent', () => {
  const move = { ...original, eye: { x: 0, y: 0, z: -1.25 } }
  const shift = cameraChange(scene, move)
  assert.equal(shift.rangeRatio, 0.75)
  assert.equal(shift.focalRatio, 1)
  assert.deepEqual(shift.eyeRightUpForward, [0, 0, 1.25])
  const zoom = cameraChange(scene, { ...original, focal: 4 / 3 })
  assert.equal(zoom.focalRatio, 1.333)
  assert.equal(zoom.rangeRatio, 1)
  const orbit = { ...original, eye: { x: 2.5, y: 0, z: 5 * Math.sqrt(0.75) - 5 } }
  assert.equal(cameraChange(scene, orbit).orbitRightDegrees, 30)
  assert.equal(cameraChange(scene, orbit).rangeRatio, 1)
  const pan = { ...original, eye: { ...original.eye, x: 1 }, target: { ...original.target, x: 1 } }
  assert.equal(cameraChange(scene, pan).orbitRightDegrees, 0)
  assert.deepEqual(cameraChange(scene, pan).aimRightUpForward, [1, 0, 0])
  const turn = { ...original, target: { ...original.target, x: 1 } }
  const brief = cameraBrief({ model: scene, frame: turn, positions: [wall.origin] })
  assert.match(brief, /camera center fixed/)
  assert.match(brief, /lens points .* degrees right/)
})

test('absolute calibration is excluded from relative tilt, roll and heading', () => {
  const pitched = { ...original, target: { x: 1, y: -1, z: -5 }, roll: 0.14, principalX: 0.4, horizon: 0.61 }
  const change = cameraChange({ ...scene, original: pitched }, pitched)
  assert.equal(change.pitchDownChange, 0)
  assert.equal(change.rollClockwiseChange, 0)
  assert.equal(change.orbitRightDegrees, 0)
  assert.equal(
    change.horizontalFov,
    Math.round(((Math.atan(0.4) + Math.atan(0.6)) * 180000) / Math.PI) / 1000,
  )
  assert.equal(
    change.verticalFov,
    Math.round(((Math.atan(0.61) + Math.atan(0.39)) * 180000) / Math.PI) / 1000,
  )
})

test('unsupported output ratios communicate exact surviving bounds without squeezing either axis', () => {
  const exact = reframeArea({ width: 4284, height: 5712 })
  assert.equal(exact.ratio, '3:4')
  assert.equal(exact.note, '')
  for (const [width, height] of [
    [733, 1000],
    [1414, 1000],
    [6000, 1000],
    [1000, 6000],
  ]) {
    const box = reframeArea({ width, height })
    assert.match(box.note, /unpadded/)
    assert.equal(Math.max(box.width, box.height), 1)
    assert(Math.abs((box.outer * box.width) / box.height - width / height) < 1e-10)
  }
})

const person: Subject = {
  ...wall,
  name: 'Visitor',
  kind: 'person',
  width: 0.5,
  height: 1.75,
  depth: 0.25,
  footprintRatio: 0.5,
  origin: { x: -0.7, y: -0.875, z: -3 },
}
test('a partially cropped person keeps visible contacts only and a fully occluded one has none', () => {
  const model = { ...scene, objects: [person, wall] }
  const crop = { ...person.origin, x: 0, y: -2.1 }
  const visible = framingEvidence(model, [crop, wall.origin], null)
  assert.equal(visible.final[0].visibleBox?.[2], 1000)
  const note = layoutBrief(model, visible, new Set([0]), true)
  assert.match(note, /bottom crop/)
  assert.doesNotMatch(note, /foot contact/)
  const hidden = framingEvidence(model, [{ ...person.origin, z: -8 }, wall.origin], null)
  assert.equal(hidden.final[0].visibility, 'hidden')
  assert.deepEqual(hidden.final[0].occludedBy, [2])
  assert.deepEqual(hidden.final[0].marks, {})
  assert.equal(hidden.final[0].visibleBox, null)
})

test('measured alpha follows the person without leaking through a nearer object', () => {
  const w = 120
  const ids = new Uint8Array(w * w)
  ids[w * 60 + 32] = 1
  const model = { ...scene, objects: [person, wall], silhouettes: { ids, width: w, height: w } }
  const shifted = { ...person.origin, x: 0 }
  const moved = [shifted, wall.origin]
  const bits = new Uint8Array(w * w)
  movedSilhouettes(model, moved, visibility(model, moved, original, w, w), bits)
  const i = bits.indexOf(1)
  assert(i >= 0 && Math.abs((i % w) - 60) < 3)
  const behind = [{ ...shifted, z: -8 }, wall.origin]
  bits.fill(0)
  movedSilhouettes(model, behind, visibility(model, behind, original, w, w), bits)
  assert.equal(bits.indexOf(1), -1)
})

const edge = 160
const pattern = new Uint8Array(edge * edge)
let seed = 9
for (let i = 0; i < pattern.length; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  pattern[i] = seed >>> 24
}
function pixels(dx = 0, flat = false) {
  const data = new Uint8ClampedArray(edge * edge * 4)
  for (let y = 0; y < edge; y++)
    for (let x = 0; x < edge; x++) {
      const i = 4 * (y * edge + x)
      data.fill(flat ? 120 : pattern[y * edge + ((x - dx + edge) % edge)], i, i + 3)
      data[i + 3] = 255
    }
  return { data, width: edge, height: edge }
}

test('the local test distinguishes full displacement from undershoot and reversed movement', () => {
  const move = { ...original, eye: { ...original.eye, x: 0.75 }, target: { ...original.target, x: 0.75 } }
  const check = (dx: number) => assessMotion(pixels(), pixels(dx), scene, [wall.origin], move)!
  assert.equal(check(-20).camera?.fraction, 1)
  assert.equal(check(-20).warning, undefined)
  assert.equal(check(-10).camera?.fraction, 0.5)
  assert.match(check(-10).warning!, /less than requested/)
  assert.match(check(10).warning!, /opposite direction/)
  assert.match(check(-30).warning!, /too far/)
  assert.equal(assessMotion(pixels(), pixels(0, true), scene, [wall.origin], move)?.camera, undefined)
  assert.equal(assessMotion(pixels(0, true), pixels(0, true), scene, [wall.origin], move)?.warning, undefined)
})

test('a deletion cannot count as camera movement and a retained subject raises a separate warning', () => {
  const score = assessMotion(pixels(), pixels(), scene, [null], null)!
  assert.equal(score.camera, undefined)
  assert.match(score.warning!, /original location/)
  assert.equal(assessMotion(pixels(), pixels(0, true), scene, [null], null)?.warning, undefined)
})

test('a camera move can remove a person from the crop before an edit brings them back', () => {
  const model = { ...scene, objects: [person, wall] }
  const frame = {
    ...original,
    eye: { ...original.eye, x: 2 },
    target: { ...original.target, x: 2 },
  }
  const moved = { ...person.origin, x: 2 }
  const evidence = framingEvidence(model, [moved, wall.origin], frame)
  assert.equal(evidence.source[0].visibility, 'visible')
  assert.equal(evidence.cameraOnly[0].visibility, 'outside')
  assert.equal(evidence.cameraOnly[0].visibleBox, null)
  assert.equal(evidence.final[0].visibility, 'visible')
  assert(evidence.final[0].marks.head)
  assert.match(layoutBrief(model, evidence, new Set([0])), /foot contact/)
})

test('the local test isolates a moved subject and rejects repeated patterns', () => {
  const moved = { ...wall.origin, x: 0.75 }
  const shot = assessMotion(pixels(), pixels(10), scene, [moved], null)!
  assert.equal(shot.camera, undefined)
  assert.equal(shot.subjects[0]?.fraction, 0.5)
  assert.match(shot.warning!, /saved position/)
  const repeating = pixels()
  for (let i = 0; i < edge * edge; i++) {
    const stripe = (i % 8) + (Math.floor(i / edge) % 8)
    repeating.data.fill(stripe < 7 ? 35 : 200, 4 * i, 4 * i + 3)
  }
  assert.equal(assessMotion(repeating, repeating, scene, [moved], null)?.subjects[0], undefined)
})
