import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import test from 'node:test'
import { Matrix4, Vector3 } from 'three'
import { constrain, reconstruct, type Framing, type Subject } from '../src/spatial/model.ts'
import { meshBounds } from '../src/spatial/projection.ts'
import { refineLayout } from '../src/spatial/reconstruction.ts'

const root = process.env.SPATIAL_HANDOFF || resolve(homedir(), 'Desktop/Image Canvas Launch/Spatial Handoff')
const read = (file: string) => readFileSync(resolve(root, file), 'utf8')
const size = { width: 540, height: 720 }
const aspect = size.width / size.height

interface Measurement {
  expected: number[]
  baselineMAE: number
}

function errorPx(subject: Subject, frame: Framing, measurement: Measurement) {
  const box = meshBounds(frame, aspect, subject, subject.origin)
  assert.ok(box)
  const edges = [box.x, box.y, box.x + box.width, box.y + box.height]
  return (
    edges.reduce(
      (total, x, i) => total + Math.abs(x - measurement.expected[i]) * (i % 2 ? size.height : size.width),
      0,
    ) / edges.length
  )
}

test(
  'optional handoff regression fits four synthetic subjects and preserves small drags',
  {
    skip: !existsSync(root) && 'Set SPATIAL_HANDOFF to the Spatial Handoff directory',
  },
  (t) => {
    // Fit only the wire observations. Open the reference views after reconstruction.
    const scene = refineLayout(reconstruct(read('analysis/synthetic-input.json'), size))
    assert.equal(scene.objects.length, 4)
    const { states } = JSON.parse(read('scene.json'))
    const matrix = new Matrix4().fromArray(states.original.camera.worldToCamera)
    const local = (point: number[]) => new Vector3().fromArray(point).applyMatrix4(matrix)
    const camera = states.reframed.camera
    assert.equal(camera.aspect, aspect)
    const heldOut: Framing = {
      eye: local(camera.eye),
      target: local(camera.target),
      focal: 0.5 / Math.tan((camera.fovY * Math.PI) / 360),
      horizon: 0.5 - camera.offset.offsetY,
    }
    const results: { name: string; first: Measurement; heldOut: Measurement }[] = JSON.parse(
      read('analysis/fit.json'),
    ).results
    assert.deepEqual(
      scene.objects.map((s) => s.name),
      results.map((r) => r.name),
    )

    for (const view of ['first', 'heldOut'] as const) {
      const frame = view === 'first' ? scene.original : heldOut
      let before = 0,
        after = 0
      scene.objects.forEach((s, i) => {
        const observation = results[i][view]
        const error = errorPx(s, frame, observation)
        assert.ok(error < observation.baselineMAE, `${view} ${s.name} error ${error} px`)
        before += observation.baselineMAE
        after += error
      })
      const mean = (sum: number) => sum / scene.objects.length
      t.diagnostic(`${view} mean absolute edge error ${mean(before).toFixed(5)} → ${mean(after).toFixed(5)} px`)
      assert.ok(mean(after) < 1)
    }

    // The fitted pagoda's old analytical cuboid overflowed the frame, reversing a small drag.
    for (const s of scene.objects) {
      const requested = { ...s.origin, x: s.origin.x + 0.01 }
      assert.deepEqual(constrain(scene, s, requested), requested, s.name)
    }
  },
)
