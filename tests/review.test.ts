import test from 'node:test'
import assert from 'node:assert/strict'
import { depthRatio, modelFor, payload } from '../server/google.ts'
import { parsePlan, planner, type Photo, type RequestData } from '../src/ai/protocol.ts'
import type { ImageDocument } from '../src/document/model.ts'
import { chooseReview, wantsReview } from '../src/spatial/cache.ts'
import { matchOffset, mapRegion, padded } from '../src/spatial/details.ts'
import { locatePrint } from '../src/spatial/lettering.ts'
import { reconstruct } from '../src/spatial/model.ts'
import { boundaryScore, parseReview, reviewedSubjects } from '../src/spatial/review.ts'
import { fixture } from './fixtures/spatial.ts'

const image: Photo = { mimeType: 'image/png', data: 'AA==' }
const request = (task: RequestData['task'], count: number): RequestData => ({
  task,
  prompt: 'Check the image',
  images: Array(count).fill(image),
})

test('visual review is per snapshot and step, with explicit planner budgets and bounded inputs', () => {
  const doc = { width: 10, height: 10, name: '', layers: [] } as ImageDocument
  assert.equal(wantsReview(doc, 'layout'), false)
  chooseReview(doc, 'layout', true)
  assert.ok(wantsReview(doc, 'layout'))
  assert.ok(!wantsReview({ ...doc }, 'layout') && !wantsReview(doc, 'render'))
  chooseReview(doc, 'render', true)
  assert.ok(!wantsReview(doc, 'layout') && wantsReview(doc, 'render'))
  chooseReview(doc, 'render', false)
  assert.ok(!wantsReview(doc, 'render'))
  for (const [task, count, level] of [
    ['layoutReview', 2, 'HIGH'],
    ['renderReview', 3, 'MEDIUM'],
    ['scene', 1, 'MEDIUM'],
    ['spatialPlan', 3, 'LOW'],
  ] as const) {
    const input = request(task, count)
    assert.equal(modelFor(input), planner)
    const config = payload(input).generationConfig
    assert.equal(config.thinkingConfig?.thinkingLevel, level)
    assert.equal(config.responseMimeType, 'application/json')
    assert.throws(() => payload(request(task, count - 1)))
    assert.throws(() => payload(request(task, 8)))
    if (task === 'scene' || task === 'spatialPlan')
      assert.equal(
        payload({ ...input, highReasoning: true }).generationConfig.thinkingConfig?.thinkingLevel,
        'HIGH',
      )
    else assert.throws(() => payload({ ...input, highReasoning: true }))
  }
})

test('depth guidance uses registered aspect ratios only', () => {
  const png = Buffer.alloc(24)
  png.set([137, 80, 78, 71, 13, 10, 26, 10])
  png.writeUInt32BE(1536, 16)
  png.writeUInt32BE(2048, 20)
  assert.equal(depthRatio({ ...image, data: png.toString('base64') }), '3:4')
  png.writeUInt32BE(1470, 16)
  assert.equal(depthRatio({ ...image, data: png.toString('base64') }), undefined)
  assert.equal(depthRatio(image), undefined)
})

test('review suggestions cannot invent subjects, redirect an assembly, or change measurements in place', () => {
  const scene = reconstruct(JSON.stringify(fixture), { width: 540, height: 720 })
  const before = JSON.stringify(scene)
  const review = (corrections: unknown[]) => reviewedSubjects(scene, JSON.stringify({ corrections })).objects
  const rejected = review([
    { id: 8, confidence: 99, box: [100, 100, 50, 20] },
    { id: 3, confidence: 79, count: 4 },
    { id: 9, confidence: 101, depthCm: 200 },
    { id: 999, confidence: 100, count: 1 },
    { id: 1, confidence: 100, box: [1, 2, 900, 930] },
  ])
  assert.deepEqual(rejected, scene.objects)
  const changed = review([
    { id: 3, confidence: 97, count: 4 },
    { id: 3, confidence: 98, count: 5 },
  ])
  assert.equal(changed[2].count, 4)
  assert.equal(JSON.stringify(scene), before)
  assert.throws(() => review(Array(9).fill({ id: 1, confidence: 100 })))
})

test('output review exposes only known, high confidence issues and never provider prose', () => {
  const parse = (...issues: unknown[]) => parseReview(JSON.stringify({ issues }))
  assert.equal(parse({ kind: '__proto__', confidence: 90 }, { kind: 'identity', confidence: 79 }), undefined)
  assert.equal(
    parse(
      { kind: 'lettering', confidence: 80 },
      { kind: 'lettering', confidence: 100 },
      { kind: 'framing', confidence: 91, text: 'untrusted' },
    ),
    'Check lettering and camera angle in the result. Undo keeps your previous photo.',
  )
  assert.throws(() => parseReview('{}'))
})

test('retouch boxes must have an ordered bounded area', () => {
  const input = { action: 'edit', localBox: [100, 200, 540, 610], lightingOnly: false }
  assert.deepEqual(parsePlan(JSON.stringify(input)), input)
  for (const localBox of [[-1, 2, 3, 4], [1, 2, 1, 3], [1, 3, 2, 2], [1, 2, 3, 1001], [1, 2, 3], 'all'])
    assert.throws(() => parsePlan(JSON.stringify({ ...input, localBox })))
  assert.throws(() => parsePlan(JSON.stringify({ ...input, separationOnly: 'true' })))
})

function pixels(width: number, height: number, color: (x: number, y: number) => number) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data.fill(color(i % width, Math.floor(i / width)), i * 4, i * 4 + 3)
    data[i * 4 + 3] = 255
  }
  return { data, width, height } as ImageData
}

test('edge evidence detects alignment, independent of the reviewer confidence', () => {
  const size = 64
  const photo = pixels(size, size, (x) => (x >= 32 ? 255 : 0))
  const score = (left: number) =>
    boundaryScore(
      Uint8Array.from({ length: size * size }, (_, i) => Number(i % size >= left)),
      photo,
      1,
    )
  assert.ok(score(32).n > 18 && score(32).score > score(34).score)
})

test('detail registration tolerates local translation and exposure, skips blank or transparent patches', () => {
  const pattern = (x: number, y: number) => 70 + ((x * y * 31 + x * 7 + y * 2) % 70)
  const reference = pixels(30, 20, pattern)
  const target = pixels(38, 28, (x, y) => 34 + pattern(x - 6, y - 3))
  const match = matchOffset(reference, target, 4)
  assert.ok(match && match.dx === 2 && match.dy === -1 && match.score > 0.98)
  target.data.fill(0)
  assert.equal(matchOffset(reference, target, 4), undefined)
  assert.equal(
    matchOffset(
      pixels(30, 20, () => 55),
      target,
      4,
    ),
    undefined,
  )
  const frame = { x: 0, y: 0, width: 1, height: 1 }
  assert.deepEqual(padded(frame, 0.3), frame)
  assert.deepEqual(mapRegion(frame, frame, { ...frame, width: 0.3 }), { ...frame, width: 0.3 })
})

test('print registration finds translated labels with changed strokes and declines repeated or missing text', () => {
  const ink = (x: number, y: number, replace: boolean) => {
    if (x < 6 || y < 5 || x >= 31 || y >= 23) return 32
    const gap = (y - 5) % 7 >= 4 || x > 30 - 4 * Math.floor((y - 5) / 7)
    if (gap) return 32
    return (x + (replace ? 1 : 0)) % 5 === 0 ? 70 : 216
  }
  const reference = pixels(36, 28, (x, y) => ink(x, y, false))
  const search = (repeat: boolean) =>
    pixels(108, 70, (x, y) => {
      if (repeat && x >= 58) return ink(x - 64, y - 18, true)
      return ink(x - 12, y - 18, true)
    })
  const match = locatePrint(reference, search(false))
  assert.ok(match && Math.abs(match.x - 12) <= 1 && Math.abs(match.y - 18) <= 1)
  assert.equal(locatePrint(reference, search(true)), undefined)
  assert.equal(
    locatePrint(
      reference,
      pixels(80, 60, () => 32),
    ),
    undefined,
  )
  assert.equal(
    locatePrint(
      pixels(36, 28, () => 100),
      search(false),
    ),
    undefined,
  )
})
