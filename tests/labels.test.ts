import assert from 'node:assert/strict'
import test from 'node:test'
import { matchLabel, plateLabels, rememberLabels, restoreLabel } from '../src/ai/labels.ts'

const width = 64,
  height = 48
const box = { x: 19, y: 17, width: 23, height: 12 }
const offset = (x: number, y: number) => 4 * (y * width + x)
function sample(dx = 0, dy = 0, light = 1, rewrite = false) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const u = x - dx,
        v = y - dy
      const inside = u >= box.x && u < box.x + box.width && v >= box.y && v < box.y + box.height
      const value = inside
        ? (rewrite ? v : u) % 4
          ? 61
          : 222
        : 89 + Math.sin(u * 0.62) * 32 + Math.cos(v * 0.78) * 25
      const i = offset(x, y)
      data.fill((value + 9) * light - 9, i, i + 3)
      data[i + 3] = 255
    }
  return { data, width, height }
}

test('wrong but sharp strokes recover from the registered surroundings in split and lighting edits', () => {
  for (const mode of ['separation', 'lighting'] as const) {
    const light = mode === 'lighting' ? 0.65 : 1
    const source = sample(),
      generated = sample(3, -2, light, true),
      truth = sample(3, -2, light)
    const match = matchLabel(source, generated, box, mode)!
    assert.equal(match.dx, 3)
    assert.equal(match.dy, -2)
    restoreLabel(source, generated, box, match)
    for (let y = box.y; y < box.y + box.height; y++)
      for (let x = box.x; x < box.x + box.width; x++) {
        const i = offset(x + 3, y - 2)
        assert.ok(Math.abs(generated.data[i] - truth.data[i]) <= 1)
      }
  }
})

test('covered glyphs, uncertain shifts and untextured context reject transfer', () => {
  const source = sample()
  assert.equal(matchLabel(source, sample(6, 7), box, 'lighting'), undefined)
  const flat = sample()
  flat.data.fill(255)
  assert.equal(matchLabel(source, flat, box, 'lighting'), undefined)
  source.data[offset(24, 22) + 3] = 253
  assert.equal(matchLabel(source, sample(), box, 'separation'), undefined)
})

test('label metadata follows plate crops and disjoint edits but drops when a retouch touches the label', () => {
  const image = {} as ImageBitmap
  const scene = { x: 0, y: 0, width: 2000, height: 1000 }
  const plate = { x: 200, y: 100, width: 800, height: 400 }
  const label = { x: 0.2, y: 0.2, width: 0.1, height: 0.05 }
  rememberLabels(image, [label])
  assert.deepEqual(plateLabels(image, scene, plate), [{ x: 0.25, y: 0.25, width: 0.25, height: 0.125 }])
  assert.deepEqual(plateLabels(image, scene, scene, box), [label])
  assert.deepEqual(plateLabels(image, scene, scene, plate), [])
  assert.deepEqual(plateLabels(image, scene, box), [])
  assert.deepEqual(plateLabels({} as ImageBitmap, scene, plate), [])
})
