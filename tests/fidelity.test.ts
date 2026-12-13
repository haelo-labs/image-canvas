import assert from 'node:assert/strict'
import test from 'node:test'
import { transferDetail } from '../src/ai/fidelity.ts'
import { planning } from '../src/ai/intent.ts'
import { retouchRegion } from '../src/ai/masks.ts'
import { parsePlan } from '../src/ai/protocol.ts'

const width = 128,
  height = 88
type Sample = (x: number, y: number, channel: number) => number
function frame(sample: Sample) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      for (let q = 0; q < 3; q++) data[i + q] = sample(x, y, q)
      data[i + 3] = 255
    }
  return { data, width, height }
}

const pattern: Sample = (x, y, c) => 126 - c * 6 + 45 * Math.sin(x / 4) + 32 * Math.cos(y / 5)
const fabric: Sample = (x, y, c) => pattern(x, y, c) + 15 * (x % 2 ? 1 : -1)
const sunset = [1.12, 0.8, 0.61]
const lit =
  (sample: Sample): Sample =>
  (x, y, c) =>
    (sample(x, y, c) + 9) * sunset[c] - 9

function error(pixels: Uint8ClampedArray, truth: Uint8ClampedArray) {
  let total = 0
  for (let i = 0; i < pixels.length; i++) total += Math.abs(pixels[i] - truth[i])
  return total / (width * height * 3)
}

test('lighting-only edit restores native fabric detail under new illumination, and retains later retouches', () => {
  const original = frame(fabric)
  const copy = original.data.slice()
  const ideal = frame(lit(fabric))
  const generated = frame(lit(pattern))
  const before = error(generated.data, ideal.data)
  const changed = transferDetail(original, generated, 'lighting')
  assert.ok(changed > width * height * 0.93)
  assert.ok(error(generated.data, ideal.data) < before * 0.1)
  assert.ok(error(generated.data, original.data) > 20)
  assert.deepEqual(original.data, copy)
  const modified: Sample = (x, y, c) => (x > 45 && x < 82 ? 55 + c * 65 : fabric(x, y, c))
  const next = frame(lit(modified))
  const prior = next.data.slice()
  transferDetail(frame(modified), next, 'lighting')
  assert.equal(next.data[(40 * width + 60) * 4], prior[(40 * width + 60) * 4])
})

test('inpainted holes, soft shadows and transparent boundaries stay generated after separation', () => {
  const original = frame(fabric),
    rendered = frame(pattern)
  for (let y = 0; y < height; y++) {
    for (let x = 48; x < 66; x++) original.data[(y * width + x) * 4 + 3] = x < 60 ? 0 : 254
    rendered.data[(y * width + 113) * 4 + 3] = 138
  }
  const input = rendered.data.slice()
  const changed = transferDetail(original, rendered, 'separation')
  assert.ok(changed > (width * height) / 2)
  for (let y = 0; y < height; y++) {
    for (const x of [47, 48, 59, 64, 65, 66, 112, 113, 114]) {
      const i = (y * width + x) * 4
      assert.deepEqual(rendered.data.slice(i, i + 4), input.slice(i, i + 4))
    }
    const i = (y * width + 24) * 4
    assert.deepEqual(rendered.data.slice(i, i + 4), original.data.slice(i, i + 4))
  }
})

test('displaced shapes, unrelated replacement colors and newly lit smooth areas are not retextured', () => {
  const original = frame(fabric)
  for (const mode of ['separation', 'lighting'] as const) {
    const displaced = frame((x, y, c) => fabric(x + 13, y + 15, c))
    assert.equal(transferDetail(original, displaced, mode), 0)
    const changed = frame((_x, _y, c) => [120, 55, 215][c])
    assert.equal(transferDetail(original, changed, mode), 0)
  }
  assert.throws(() => transferDetail(original, { ...original, height: 56 }, 'lighting'))
})

test('localized retouch uses the full composition coordinates even for a cropped, moved, resized plate', () => {
  const doc = { width: 2000, height: 1000 }
  const plate = { x: 200, y: 120, width: 400, height: 600 }
  const size = { width: 800, height: 1200 }
  const region = retouchRegion([220, 150, 300, 240], doc, plate, size)!
  assert.deepEqual(region.focus, { x: 200, y: 200, width: 360, height: 160 })
  assert.equal(region.patch.x, region.focus.x - region.feather)
  assert.equal(region.patch.width, region.focus.width + 2 * region.feather)
  assert.ok(region.crop.width > region.patch.width)
  assert.equal(region.crop.x, 0)
  assert.equal(retouchRegion([0, 0, 100, 100], doc, plate, size), undefined)
  assert.equal(retouchRegion([10, 40, 1002, 100], doc, plate, size), undefined)
})

test('planner explicitly excludes changes to content from the illumination and separation paths', () => {
  const plan = planning('Remove the jacket while keeping the cap')
  for (const field of ['localBox', 'lightingOnly', 'separationOnly']) assert.match(plan, new RegExp(field))
  const localBox = [220, 150, 300, 240]
  assert.deepEqual(parsePlan(JSON.stringify({ action: 'edit', localBox })).localBox, localBox)
  for (const invalid of [
    [500, 300, 400, 900],
    [0, 50, 900],
    [0, 0, 1, 2000],
  ])
    assert.throws(() => parsePlan(JSON.stringify({ action: 'edit', localBox: invalid })))
  assert.throws(() => parsePlan('{"action":"edit","lightingOnly":"yes"}'))
})

test('lost fine lettering needs matching fabric all around it before recovery', () => {
  const panel: Sample = (x, y) =>
    Math.abs(x - 64) < 11 && Math.abs(y - 44) < 10 ? 70 : 98 + 33 * Math.cos(x / 3) + 38 * Math.sin(y / 3)
  const stroke = (x: number, y: number) =>
    x >= 61 && x <= 66 && y >= 41 && y <= 46 && (x === 61 || x === 66 || y === 44)
  const printed = frame((x, y, c) => (stroke(x, y) ? 226 : panel(x, y, c)))
  const plain = frame((x, y, c) => (panel(x, y, c) + 9) * 0.74 - 9)
  const occluded = { ...plain, data: plain.data.slice() }
  transferDetail(printed, plain, 'lighting')
  for (let y = 0; y < height; y++) printed.data[(y * width + 76) * 4 + 3] = 0
  transferDetail(printed, occluded, 'lighting')
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (!stroke(x, y)) continue
      const i = (y * width + x) * 4
      assert.ok(plain.data[i] > 126 && plain.data[i] < 170)
      assert.ok(occluded.data[i] < 68)
    }
})
