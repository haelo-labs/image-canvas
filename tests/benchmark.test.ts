import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate, summary } from './benchmark.ts'
import { fixtures, observe } from './fixtures/benchmark.ts'

test('actual silhouettes, holdout views, contacts and detail levels on 15 synthetic scenes', () => {
  const cases = fixtures()
  assert.equal(cases.length, 15)
  const rows = cases.map((f) => evaluate(f, 'clean', undefined, true))
  const controlled = rows.filter((r) => r.category === 'controlled')
  const after = summary(controlled, 'result')
  const before = summary(controlled, 'prefit')
  assert.equal(after.objects, 13)
  assert.ok(after.edgePx! < 1 && after.otherPx! < 1)
  assert.ok(after.iou! > 95 && after.otherIou! > 95)
  assert.ok(after.landmarkPx! < 1)
  assert.ok(after.edgePx! < before.edgePx! && after.otherIou! > before.otherIou!)
  const all = summary(rows, 'result')
  assert.equal(all.objects, 29)
  assert.equal(all.parallelDeg, 0)
  assert.equal(all.missed, 0)
  assert.ok(all.contactCm! < 1)
  assert.ok(summary(rows, 'prefit').edgeGapCm! > 10)
  assert.ok(all.edgeGapCm !== null && all.edgeGapCm < 1)
  assert.ok(all.overlapPixels > 0 && all.reversed === 0)
  assert.equal(all.newOverlaps, 0)
  for (const r of rows) {
    const d = r.detail!
    assert.ok(d.triangles > 0 && d.triangles <= 2_000_000, r.name)
    assert.ok(
      d.drift.every((v) => Number.isFinite(v) && v < 1),
      r.name,
    )
    assert.ok(r.result.first.errors.every(Number.isFinite) && r.result.other.errors.every(Number.isFinite))
  }
})

test('a simulated lower occlusion also hides any landmarks in that region', () => {
  let removed = 0
  for (const f of fixtures()) {
    const clean = JSON.parse(observe(f, 'clean').text)
    const partial = JSON.parse(observe(f, 'missingEdge').text)
    for (const [i, o] of partial.objects.entries()) {
      assert.equal(o.edges[2], 'h')
      assert.ok(o.box[2] < clean.objects[i].box[2])
      for (const {
        xy: [x, y],
      } of o.landmarks)
        assert.ok(x >= 0 && x <= 1000 && y >= 0 && y <= o.box[2], f.name)
      removed += clean.objects[i].landmarks.length - o.landmarks.length
    }
  }
  assert.ok(removed > 0)
})

test('asymmetric heading errors on the two outer facades recover the shared axis', () => {
  const f = fixtures().find((f) => f.name === 'Shopfronts')!
  const row = evaluate(f, 'sharedYaw')
  const before = summary([row], 'prefit'),
    after = summary([row], 'result')
  assert.equal(before.parallelDeg, 15)
  assert.equal(after.parallelDeg, 0)
  assert.ok(after.otherIou! > 95 && after.otherIou! > before.otherIou!)
})

test('missing camera evidence preserves a usable fit while exposing held-out projection error', () => {
  const f = fixtures().find((f) => f.name === 'Angled office')!
  const raw = JSON.parse(observe(f, 'missingCamera').text)
  for (const key of ['principal', 'pitch', 'roll', 'focusCm']) assert.ok(!(key in raw))
  const row = evaluate(f, 'missingCamera')
  const after = summary([row], 'result')
  assert.ok(after.edgePx! < 1 && after.otherIou! > summary([row], 'prefit').otherIou!)
  assert.ok(after.otherPx! > summary([evaluate(f)], 'result').otherPx!)
})

test('camera-ray depth perturbations are measurable in an independent view and recoverable with reliable RGB maps', () => {
  const cases = fixtures().filter((f) => ['Standing', 'Grove', 'Two landings'].includes(f.name))
  for (const f of cases) {
    const job = observe(f, 'clean')
    assert.doesNotMatch(job.text, /"origin"|"second"|"target"|"eye"|"xyz"/)
    const clean = evaluate(f)
    const invalid = evaluate(f, 'invalidMap')
    assert.equal(invalid.map, false)
    assert.deepEqual(invalid.result, clean.result)
    for (const [mode, withMap] of [
      ['near', 'mapNear'],
      ['far', 'mapFar'],
    ] as const) {
      const wrong = summary([evaluate(f, mode)], 'result')
      const corrected = summary([evaluate(f, withMap)], 'result')
      assert.ok(corrected.otherPx! < wrong.otherPx! && corrected.otherIou! > wrong.otherIou!, f.name)
      assert.ok(corrected.edgePx! < 1 && corrected.iou! > 95)
    }
  }
})

test('hidden boundaries, yaw errors, wrong templates and contradictory relations remain bounded', () => {
  const f = fixtures().find((f) => f.name === 'Overlapping walkers')!
  for (const mode of ['missingEdge', 'yaw', 'boxOnly', 'contradiction'] as const) {
    const row = evaluate(f, mode)
    for (const view of [row.result.first, row.result.other]) {
      assert.ok(view.errors.every((n) => Number.isFinite(n) && n < 720))
      assert.ok(view.overlaps.every((n) => n >= 0 && n <= 1))
    }
    if (mode === 'contradiction') assert.ok(row.rejected >= 2)
  }
})
