import test from 'node:test'
import assert from 'node:assert/strict'
import { normalize } from '../server/gemini.ts'
import { originalOptics, readOptics, rememberOptics } from '../src/document/optics.ts'
import { calibrate } from '../src/spatial/calibration.ts'
import { lens } from '../src/spatial/lens.ts'
import { reconstruct, sameFraming } from '../src/spatial/model.ts'
import { maxSceneChars } from '../src/spatial/observations.ts'
import { fitScene } from '../src/spatial/fit.ts'
import { refineLayout } from '../src/spatial/reconstruction.ts'
import { meshBounds } from '../src/spatial/projection.ts'

const photo = { width: 900, height: 600 }
const base = { name: 'Cabinet', kind: 'cabinet', box: [90, 130, 760, 370], yaw: 28, thickness: 42, depthCm: 480 }
const scene = (objects: unknown[], options = {}) => reconstruct(JSON.stringify({ objects, ...options }), photo)
const close = (x: number, y: number) => assert.ok(Math.abs(x - y) < 1e-8, x + ' vs ' + y)

function exif(little: boolean, jpeg: boolean) {
  const b = new ArrayBuffer(136 + (jpeg ? 12 : 0))
  if (jpeg) new Uint8Array(b).set([255, 216, 255, 225, 0, b.byteLength - 4, 69, 120, 105, 102, 0, 0])
  const v = new DataView(b, jpeg ? 12 : 0)
  const short = (i: number, n: number) => v.setUint16(i, n, little)
  const long = (i: number, n: number) => v.setUint32(i, n, little)
  function tag(i: number, key: number, type: number, value: number) {
    short(i, key)
    short(i + 2, type)
    long(i + 4, 1)
    if (type === 3) short(i + 8, value)
    else long(i + 8, value)
  }
  short(0, little ? 0x4949 : 0x4d4d)
  short(2, 42)
  long(4, 8)
  short(8, 3)
  tag(10, 0x112, 3, 6)
  tag(22, 0x8769, 4, 50)
  tag(34, 0x8825, 4, 110)
  short(50, 4)
  tag(52, 0xa002, 4, 6048)
  tag(64, 0xa003, 4, 4032)
  tag(76, 0xa405, 3, 32)
  tag(88, 0x920a, 5, 126)
  // GPS directory deliberately contains a conflicting lens tag.
  short(110, 1)
  tag(112, 0xa405, 3, 300)
  long(126, 65)
  long(130, 10)
  return b
}

test('oriented TIFF and JPEG read only numeric camera tags and ignore GPS and corrupt segments', () => {
  for (const little of [true, false])
    for (const jpeg of [true, false]) {
      const b = exif(little, jpeg)
      assert.deepEqual(readOptics(b), {
        width: 6048,
        height: 4032,
        orientation: 6,
        equivalent: 32,
        millimetres: 6.5,
      })
      for (const length of [0, 5, 32, 63]) assert.equal(readOptics(b.slice(0, length)), undefined)
    }
})

test('camera priors survive a proportional decode but never a changed frame, composite or generated layer', () => {
  const image = { width: 600, height: 900 } as ImageBitmap
  const layer = { id: 'a', name: 'a', opacity: 1, visible: true, image, x: 0, y: 0, width: 600, height: 900 }
  const doc = { name: 'a', width: 600, height: 900, layers: [layer] }
  const data = readOptics(exif(false, true))
  rememberOptics(image, { width: 6048, height: 4032 }, data)
  assert.equal(originalOptics(doc), undefined)
  rememberOptics(image, { width: 4032, height: 6048 }, data)
  assert.equal(originalOptics(doc), data)
  for (const changed of [
    { width: 599 },
    { layers: [layer, layer] },
    { layers: [{ ...layer, generated: true }] },
    { layers: [{ ...layer, x: 1 }] },
  ])
    assert.equal(originalOptics({ ...doc, ...changed }), undefined)
  assert.equal(calibrate({}, 1.5, { millimetres: 6.5 }).focal, 1)
  const f = calibrate({ focal: 1000 }, 1.5, data).focal
  assert.ok(f > 1 && f < 32 / 24)
  assert.equal(calibrate({ focal: 1000 }, 1.5, { equivalent: 500 }).focal, 1)
})

test('optical axis, principal point, physical horizon and camera roll project independently', () => {
  const aspect = 1.5,
    pitch = (12 * Math.PI) / 180,
    roll = (8 * Math.PI) / 180
  const line = 0.46 - (1.1 * Math.tan(pitch)) / Math.cos(roll) - Math.tan(roll) * aspect * 0.06
  const frame = calibrate({ focal: 1100, principal: [560, 460], pitch: 12, roll: 8, horizon: line * 1000 }, aspect)
  const view = lens(frame, aspect)
  const axis = view.project(frame.target)!
  close(axis.x, 0.56)
  close(axis.y, 0.46)
  for (const x of [-3, 0, 4]) {
    const point = view.project({ x, y: 0, z: -5 })!
    close(point.y, line + Math.tan(roll) * (point.x - 0.5) * aspect)
  }
  for (const [x, y, d] of [
    [-0.2, 0.4, 6],
    [0.8, 0.9, 0.8],
    [0.2, 1.3, 25],
  ]) {
    const q = view.project(view.unproject(x, y, d))!
    close(q.x, x)
    close(q.y, y)
    close(q.depth, d)
  }
  assert.ok(!sameFraming(frame, { ...frame, roll: 0 }) && !sameFraming(frame, { ...frame, principalX: 0.5 }))
  const legacy = calibrate({ horizon: 300 }, aspect)
  close(legacy.target.y, 0)
  close(legacy.horizon, 0.3)
})

test('orthogonal vanishing directions condition focal and pitch only when credible', () => {
  const frame = calibrate({ horizon: 350, focal: 900, vanishing: [-500, 350, 1500, 350] }, 1)
  close(frame.focal, 0.9 + 0.55 * (Math.sqrt(1 - 0.15 ** 2) - 0.9))
  assert.ok(frame.target.y < 0)
  close(frame.horizon, 0.5)
  for (const vanishing of [[100, 100, 100, 200], [500, 0, 1000, 1500], [120, 500], null])
    assert.deepEqual(calibrate({ vanishing }, 1), calibrate({}, 1))
})

test('detailed features, parts, IDs, unknown edges and cross references stay bounded and unambiguous', () => {
  const mark = { name: 'base', xy: [100, 200, 300, 200], confidence: 92 }
  const part = { shape: 'box', values: [50, 50, 50, 120, -32, 3, 500], repeat: { toString: 0 } }
  const objects = Array.from({ length: 10 }, (_, i) => ({
    ...base,
    id: i + 1,
    parts: Array(18).fill(part),
    edges: 'vhhc',
    structure: { wheelbase: 200, bays: 33 },
    landmarks: Array(15).fill(mark),
  }))
  const link = { kind: 'restsOn', a: 1, b: 2, confidence: 89 }
  const layout = scene(objects, { relations: Array(50).fill(link) })
  assert.equal(layout.relations!.length, 32)
  assert.equal(
    layout.objects.reduce((n, s) => n + s.observation!.landmarks.length, 0),
    96,
  )
  const s = layout.objects[0]
  assert.deepEqual(s.observation!.edges, ['visible', 'hidden', 'hidden', 'cropped'])
  assert.deepEqual(s.observation!.landmarks[0].end, { x: 0.3, y: 0.2 })
  assert.deepEqual(s.structure, { wheelbase: 1, bays: 8 })
  assert.equal(s.parts.length, 12)
  assert.deepEqual(s.parts[0], { shape: 'box', values: [50, 50, 50, 100, 1, 3, 180] })
  const duplicate = scene(
    [objects[0], objects[1], objects[0], { ...base, id: 8, visibility: 'inferred', landmarks: [mark] }],
    {
      relations: [
        link,
        { ...link, a: 8, b: 2, anchorB: 'constructor' },
        { ...link, a: 8, b: 5 },
        { ...link, a: 8, b: 8 },
      ],
    },
  )
  assert.deepEqual(duplicate.relations, [])
  assert.equal(new Set(duplicate.objects.map((s) => s.observation?.id)).size, 4)
  assert.ok(duplicate.objects[3].observation!.landmarks[0].inferred)
  assert.equal(fitScene(duplicate).objects[3], duplicate.objects[3])
  assert.throws(() => scene(Array(25).fill(base)))
})

test('client and server agree on structured output limits without truncating valid JSON', () => {
  const reply = (text: string) => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] })
  const good = JSON.stringify({ objects: [base], extra: 'x'.repeat(65000) })
  assert.equal(reconstruct(normalize(reply(good), 'scene').text, photo).objects.length, 1)
  const long = good.padEnd(maxSceneChars + 1, ' ')
  assert.throws(() => normalize(reply(long), 'scene'), /too large/)
  assert.throws(() => reconstruct(long, photo))
})

test('mesh refinement preserves observations, rigid heading and optical distance on a tilted photo', () => {
  const layout = scene([base], { horizon: 390, roll: -3, pitch: 6, principal: [490, 500], focal: 1050 })
  const raw = JSON.stringify(layout)
  const result = refineLayout(layout)
  const s = result.objects[0],
    source = layout.objects[0]
  assert.equal(JSON.stringify(layout), raw)
  assert.equal(result.initial![0], source)
  const view = lens(layout.original, layout.aspect)
  close(view.depthAt(s.origin), 4.8)
  close(s.yaw, source.yaw)
  close(s.width / s.depth, source.width / source.depth)
  const b = meshBounds(result.original, result.aspect, s, s.origin)!
  for (const k of ['x', 'y', 'width', 'height'] as const) assert.ok(Math.abs(b[k] - s.box[k]) < 0.0005)
  const job = new AbortController()
  job.abort()
  assert.throws(() => refineLayout(layout, undefined, job.signal), { name: 'AbortError' })
})

test('contradictory support evidence survives for inspection without becoming a snapping or planning rule', () => {
  const layout = scene(
    [
      { ...base, id: 1 },
      { ...base, id: 2 },
    ],
    {
      relations: [
        { kind: 'restsOn', a: 1, b: 2, confidence: 100 },
        { kind: 'restsOn', a: 2, b: 1, confidence: 100 },
      ],
    },
  )
  const model = refineLayout(layout)
  assert.equal(model.observedRelations!.length, 2)
  assert.equal(layout.relations!.length, 2)
  assert.deepEqual(model.relations, [])
})
