import test from 'node:test'
import assert from 'node:assert/strict'
import { calibrate } from '../src/spatial/calibration.ts'
import { fitScene } from '../src/spatial/fit.ts'
import { reconstruct, frameBox } from '../src/spatial/model.ts'
import { refineLayout } from '../src/spatial/reconstruction.ts'
import { meshBounds, projectedAnchors } from '../src/spatial/projection.ts'
import { photoEvidence } from '../src/spatial/photo-evidence.ts'

const frame = { width: 200, height: 200 }
const board = {
  id: 1,
  name: 'Sign',
  kind: 'custom',
  box: [240, 300, 770, 710],
  thickness: 8,
  yaw: 0,
  depthCm: 400,
  confidence: 85,
}
const layout = (objects: unknown[]) => reconstruct(JSON.stringify({ objects, horizon: 500, focal: 1000 }), frame)

test('RGB evidence refines a shifted visible contour without replacing the observations', () => {
  const scene = layout([board])
  const data = new Uint8ClampedArray(frame.width * frame.height * 4).fill(255)
  // Measured independently of the shape generator, with a different color
  // on each side. The right edge is the same brightness as its background.
  for (let y = 0; y < 200; y++)
    for (let x = 0; x < 200; x++)
      data.set(x >= 65 && x < 145 && y >= 50 && y < 155 ? [255, 50, 45] : [45, 50, 255], 4 * (y * 200 + x))
  const before = refineLayout(scene)
  const after = refineLayout(scene, undefined, undefined, undefined, { ...frame, data })
  const bounds = (s: typeof after) => meshBounds(s.original, s.aspect, s.objects[0], s.objects[0].origin)!
  assert.ok(Math.abs(bounds(before).x * 200 - 65) > 4)
  assert.ok(Math.abs(bounds(after).x * 200 - 65) < 1.1)
  assert.ok(Math.abs((bounds(after).x + bounds(after).width) * 200 - 145) < 1.1)
  assert.deepEqual(after.objects[0].box, scene.objects[0].box)
  assert.equal(after.initial![0], scene.objects[0])
  assert.equal(photoEvidence(after, undefined, { ...frame, data })!.accepts(before), false)
  // The same edge may separate two solids, rather than a subject and sky.
  const wall = { ...board, id: 2, kind: 'wall', depthCm: 920, box: [0, 0, 1000, 1000] }
  const foreground = refineLayout(layout([board, wall]), undefined, undefined, undefined, { ...frame, data })
  assert.ok(Math.abs(bounds(foreground).x * 200 - 65) < 1.1)
  data.fill(255)
  assert.equal(photoEvidence(scene, undefined, { ...frame, data }), undefined)
  data[3] = 0
  assert.equal(photoEvidence(scene, undefined, { ...frame, data }), undefined)
})

test('camera estimation rejects an outlier endpoint and requires independent support for each axis', () => {
  // These two pencils of lines intersect at (-500,500) and (1500,500).
  const lines = [
    [1, 100, 200, 500, 0, 90],
    [1, 100, 380, 600, 280, 90],
    [1, 100, 620, 600, 720, 90],
    [1, 100, 100, 200, 900, 80],
    [2, 900, 200, 500, 0, 90],
    [2, 900, 380, 400, 280, 90],
    [2, 900, 620, 400, 720, 90],
  ]
  const camera = calibrate({ horizon: 500, focal: 820, lines }, 1)
  assert.ok(Math.abs(camera.focal - 1) < 0.04)
  assert.ok(Math.abs(camera.roll!) < 1e-6)
  assert.equal(calibrate({ horizon: 500, focal: 820, lines: lines.slice(0, -1) }, 1).focal, 0.82)
  assert.equal(
    calibrate({ horizon: 500, focal: 820, lines: [...lines.slice(0, -1), [2, 400, 280, 900, 380, 90]] }, 1).focal,
    0.82,
  )
})

test('visible detail regions are bounded, normalized and independent of arbitrary scene JSON', () => {
  const good = { name: 'Printed letters', box: [250, 350, 400, 550], text: '  The Mile  ' }
  const scene = layout([
    {
      ...board,
      details: [
        good,
        { ...good, box: [0, 0, 90, 90] },
        { ...good, box: [350, 500, 250, 450] },
        { name: 'Icon', box: [520, 315, 600, 380] },
        good,
      ],
    },
  ])
  assert.deepEqual(scene.objects[0].observation!.details, [
    { name: 'Printed letters', box: { x: 0.35, y: 0.25, width: 0.2, height: 0.15 }, text: 'The Mile' },
    { name: 'Icon', box: { x: 0.315, y: 0.52, width: 0.065, height: 0.08 } },
  ])
  assert.equal(
    layout([{ ...board, details: [good], visibility: 'inferred' }]).objects[0].observation!.details,
    undefined,
  )
})

test('independent tier corners refine shared heading and structural taper', () => {
  const obs = {
    ...board,
    kind: 'pagoda',
    count: 3,
    depthCm: 850,
    box: [80, 100, 820, 800],
    yaw: 28,
    structure: { taper: 54 },
    thickness: 80,
    confidence: 100,
    axis: 1,
  }
  const reference = fitScene(layout([obs]))
  const s = reference.objects[0]
  const points = projectedAnchors(reference.original, 1, s, s.origin)
  const marks = [
    'roof1Left',
    'roof1Right',
    'roof2Left',
    'roof2Right',
    'roof3Left',
    'roof3Right',
    'entrance',
    'spireTip',
  ].map((name) => ({
    name,
    xy: [Math.round(points[name]!.x * 1000), Math.round(points[name]!.y * 1000)],
    confidence: 95,
  }))
  const changed = {
    ...obs,
    box: frameBox(meshBounds(reference.original, 1, s, s.origin)!),
    structure: { taper: 42 },
    landmarks: marks,
  }
  const objects = [changed, { ...board, axis: 1, id: 2, kind: 'stairs', box: [845, 270, 935, 460] }]
  const proposed = reconstruct(JSON.stringify({ objects, headings: [18], horizon: 500, focal: 1000 }), frame)
  const fitted = fitScene(proposed)
  assert.ok(Math.abs(fitted.objects[0].yaw - s.yaw) < (5 * Math.PI) / 180)
  assert.equal(fitted.objects[1].yaw, fitted.objects[0].yaw)
  assert.ok(fitted.objects[0].structure!.taper! > 0.42)
  assert.equal(proposed.objects[0].structure!.taper, 0.42)
  const ignored = fitScene(layout([{ ...changed, landmarks: marks.map((m) => ({ ...m, inferred: true })) }]))
  assert.equal(ignored.objects[0].structure!.taper, 0.42)
})
