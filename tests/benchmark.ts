// Run with node --experimental-strip-types tests/benchmark.ts. To include a
// previous checkout set SPATIAL_BASELINE to its root with dependencies linked.
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fixtures, observe, perturbations, type Fixture, type Perturbation } from './fixtures/benchmark.ts'
import { type Rect } from '../src/document/model.ts'
import { reconstruct, type Reconstruction, type Framing, type Subject } from '../src/spatial/model.ts'
import { edges } from '../src/spatial/fit.ts'
import { refineLayout } from '../src/spatial/reconstruction.ts'
import type { refineScene } from '../src/spatial/depth.ts'
import { sculptScene, type sculpt } from '../src/spatial/geometry.ts'
import { localMesh, projector, proxy, projectedAnchors } from '../src/spatial/projection.ts'
import { silhouetteIoU, visibility } from '../src/spatial/visibility.ts'
import { plus, supportAt } from '../src/spatial/support.ts'

type Observed = ReturnType<typeof observe>
type Render = ReturnType<typeof visibility>
type Legacy = { reconstruct: typeof reconstruct; sculpt: typeof sculpt; refineScene: typeof refineScene }
const mean = (v: number[]) => v.reduce((sum, n) => sum + n, 0) / v.length
const frame = (model: Reconstruction, shot: Framing, { size }: Observed) =>
  visibility(
    model,
    model.objects.map((s) => s.origin),
    shot,
    size.width,
    size.height,
  )

// Only the simulated depth jobs get this separate observation. Quantize to
// 8-bit RGB before passing to the regular production decoder on both paths.
function mapFor(mode: Perturbation, { rendered }: Observed) {
  if (mode === 'invalidMap') return { width: 128, height: 128, data: new Uint8ClampedArray(128 * 128 * 4) }
  if (mode !== 'mapNear' && mode !== 'mapFar') return
  const metres = [0, 0.38, 0.8, 1.28, 1.83, 2.47, 3.23, 4.14, 5.28, 6.73, 8.71, 11.6, 16.5, 27.4, 50, 60]
  const colors = [
    0, 0x800000, 0xff0000, 0xff8000, 0xffff00, 0x80ff00, 0xff00, 0xff80, 0xffff, 0x80ff, 0xff, 0x8000ff, 0xff00ff,
    0xff80ff, 0xffc8ff, 0xffffff,
  ]
  const width = Math.round(rendered.width / 4),
    height = Math.round(rendered.height / 4)
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  for (let k = 0; k < width * height; k++) {
    const x = Math.floor((((k % width) + 0.5) * rendered.width) / width)
    const y = Math.floor(((Math.floor(k / width) + 0.5) * rendered.height) / height)
    const d = rendered.depth[x + y * rendered.width]
    const b = metres.findIndex((m) => m >= d)
    if (b <= 0) continue
    const a = b - 1,
      t = (d - metres[a]) / (metres[b] - metres[a])
    for (let c = 0; c < 3; c++) {
      const component = (i: number) => (colors[i] >> (16 - 8 * c)) & 255
      data[4 * k + c] = component(a) * (1 - t) + component(b) * t
    }
  }
  return { width, height, data }
}

function edgeError(target: Rect, actual: Rect, aspect: number) {
  const a = edges(actual)
  return mean(edges(target).map((v, i) => 720 * Math.abs(v - a[i]) * (i % 2 ? aspect : 1)))
}

function compare(
  truth: Reconstruction,
  answer: Reconstruction,
  reference: Render,
  prediction: Render,
  target: Framing,
  shot: Framing,
) {
  const raster = projector(target, truth.aspect),
    view = projector(shot, truth.aspect)
  const errors = truth.objects.map((s, i) => {
    const o = answer.objects[i]
    const expected = raster.bounds(proxy(s), s.origin),
      actual = view.bounds(proxy(o), o.origin)
    if (!expected || !actual || !proxy(o).xyz.every(Number.isFinite)) throw new Error('Invalid mesh for ' + s.kind)
    return edgeError(expected, actual, truth.aspect)
  })
  // Both masks are visible, depth-tested ID buffers. Avoid calling two
  // completely empty masks a perfect match in views where both are absent.
  const overlaps = truth.objects.flatMap((_, i) =>
    reference.objects[i].visible || prediction.objects[i].visible
      ? [silhouetteIoU(reference.ids, prediction.ids, i + 1)]
      : [],
  )
  let reversed = 0,
    comparable = 0
  for (let i = 0; i < reference.ids.length; i++) {
    const common = reference.masks[i] & prediction.masks[i]
    if (!(common & (common - 1))) continue
    if (!(common & (1 << (reference.ids[i] - 1))) || !(common & (1 << (prediction.ids[i] - 1)))) continue
    comparable++
    if (reference.ids[i] !== prediction.ids[i]) reversed++
  }
  return { errors, overlaps, reversed, comparable }
}

function heldOutLandmarks(truth: Reconstruction, answer: Reconstruction) {
  const scores: number[] = []
  truth.objects.forEach((s, i) => {
    const other = answer.objects[i]
    const a = projectedAnchors(truth.original, truth.aspect, s, s.origin)
    const b = projectedAnchors(answer.original, truth.aspect, other, other.origin)
    // All these points are explicitly withheld by the measurement generator.
    for (const name of [
      'roof1Right',
      'spireTip',
      'shoeRight',
      'head',
      'pelvis',
      'wheelRearRight',
      'bottom',
      'tabletop',
      'seat',
      'part1',
      'part2',
      'frontEdge',
    ]) {
      const p = a[name],
        q = b[name]
      if (p && q) scores.push(720 * Math.hypot((p.x - q.x) * truth.aspect, p.y - q.y))
    }
  })
  return scores
}

function physical(truth: Reconstruction, model: Reconstruction) {
  const contacts: number[] = [],
    edgeGaps: number[] = [],
    parallel: number[] = []
  let missedSupports = 0
  for (const r of truth.relations ?? []) {
    const a = model.objects[r.a - 1],
      b = model.objects[r.b - 1]
    if (r.kind === 'parallelTo') parallel.push((Math.asin(Math.abs(Math.sin(a.yaw - b.yaw))) * 180) / Math.PI)
    if (!['restsOn', 'seatedOn', 'meetsEdge'].includes(r.kind)) continue
    const contact = proxy(a).anchors[r.anchorA ?? 'base']
    const support = b && proxy(b).anchors[r.anchorB ?? 'top']
    if (!contact || (r.b && !support)) {
      missedSupports++
      continue
    }
    const point = plus(a.origin, contact)
    const elevation = r.b ? b.origin.y + support.y : truth.objects[r.a - 1].origin.y
    let horizontal = 0
    if (r.kind === 'meetsEdge') {
      // Distance to the finite horizontal edge, including any overshoot
      // past its endpoints. A landing may meet it away from its midpoint.
      const anchors = proxy(b).anchors
      const side = r.anchorB === 'leftEdge' || r.anchorB === 'rightEdge'
      const a0 = side ? anchors.back : anchors.leftEdge,
        a1 = side ? anchors.front : anchors.rightEdge
      const dx = a1.x - a0.x,
        dz = a1.z - a0.z
      const x = point.x - b.origin.x - support.x,
        z = point.z - b.origin.z - support.z
      const t = Math.max(-0.5, Math.min(0.5, (x * dx + z * dz) / (dx * dx + dz * dz || 1)))
      horizontal = Math.hypot(x - t * dx, z - t * dz)
      edgeGaps.push(100 * horizontal)
    }
    contacts.push(Math.hypot(point.y - elevation, horizontal) * 100)
    if (r.b && r.kind !== 'meetsEdge' && !supportAt(b, point, r.anchorB)) missedSupports++
  }
  // Conservative broad phase: report only *new* AABB overlaps of more
  // than 2 cm in all axes. This is a risk metric, not mesh collision proof.
  function intersects(a: Subject, b: Subject) {
    const box = (s: Subject) => {
      const { xyz } = proxy(s)
      const lo = [Infinity, Infinity, Infinity],
        hi = [-Infinity, -Infinity, -Infinity]
      const origin = [s.origin.x, s.origin.y, s.origin.z]
      for (let j = 0; j < xyz.length; j++) {
        const k = j % 3,
          v = xyz[j] + origin[k]
        lo[k] = Math.min(lo[k], v)
        hi[k] = Math.max(hi[k], v)
      }
      return { lo, hi }
    }
    const p = box(a),
      q = box(b)
    return p.lo.every((v, i) => Math.min(p.hi[i], q.hi[i]) - Math.max(v, q.lo[i]) > 0.02)
  }
  let newOverlaps = 0
  model.objects.forEach((a, i) =>
    model.objects.forEach((b, j) => {
      if (j > i && intersects(a, b) && !intersects(truth.objects[i], truth.objects[j])) newOverlaps++
    }),
  )
  return { contacts, edgeGaps, parallel, missedSupports, newOverlaps }
}

function detail(scene: Reconstruction) {
  const start = performance.now()
  const meshes = sculptScene(scene.objects)
  const generationMs = performance.now() - start
  const shot = projector(scene.original, scene.aspect)
  let triangles = 0,
    proxyBytes = 0
  const drift = meshes.map(({ proxy: p, full }, i) => {
    const s = scene.objects[i],
      low = proxy(s),
      high = localMesh(full ?? p)
    triangles += high.indices.length / 3
    proxyBytes += low.xyz.byteLength + low.indices.byteLength
    return edgeError(shot.bounds(low, s.origin)!, shot.bounds(high, s.origin)!, scene.aspect)
  })
  return { generationMs, triangles, proxyBytes, drift }
}

export function evaluate(f: Fixture, mode: Perturbation = 'clean', legacy?: Legacy, inspectDetail = false) {
  const { truth, second } = f
  const input = observe(f, mode),
    map = mapFor(mode, input)
  const initial = reconstruct(input.text, input.size)
  const t = performance.now()
  const model = refineLayout(initial, map)
  const accepted = model.relations?.length ?? 0
  const optimizationMs = performance.now() - t
  const holdout = frame(truth, second, input)
  function score(m: Reconstruction, old = false) {
    const first = compare(truth, m, input.rendered, frame(m, m.original, input), truth.original, m.original)
    const other = compare(truth, m, holdout, frame(m, second, input), second, second)
    // Legacy meshes lack semantic features. Never score new anchors on
    // old geometry. Use the current pre-fit scene as their ablation.
    return { first, other, ...(!old && { landmarks: heldOutLandmarks(truth, m), physical: physical(truth, m) }) }
  }
  let previous: ReturnType<typeof score> | undefined
  const droppedParts = new Set<string>()
  const unavailable = ['wall', 'floor', 'platform', 'chair', 'window', 'table']
  if (legacy && (mode === 'boxOnly' || !truth.objects.some((s) => unavailable.includes(s.kind)))) {
    let baseline = legacy.reconstruct(input.text, input.size)
    if (baseline.objects.length === truth.objects.length) {
      if (map) baseline = legacy.refineScene(baseline, map)
      const objects = baseline.objects.map((s, i) => {
        for (const part of initial.objects[i].parts)
          if (!s.parts.some((p) => p.shape === part.shape)) droppedParts.add(part.shape)
        const surface = localMesh(legacy.sculpt(s).group)
        if (!surface.indices.length) throw new Error('Baseline must resolve the same Three.js module')
        return { ...s, surface }
      })
      previous = score({ ...baseline, objects }, true)
    }
  }
  return {
    name: f.name,
    category: f.category,
    mode,
    optimizationMs,
    previous,
    prefit: score(initial),
    result: score(model),
    accepted,
    rejected: (initial.relations?.length ?? 0) - accepted,
    map: model.depthSource === 'map',
    droppedParts: [...droppedParts],
    detail: inspectDetail ? detail(model) : undefined,
  }
}

type Row = ReturnType<typeof evaluate>
export function summary(rows: Row[], source: 'result' | 'previous' | 'prefit') {
  const scores = rows.flatMap((r) => r[source] ?? [])
  const average = (a: number[], factor = 1) => (a.length ? Number((mean(a) * factor).toFixed(3)) : null)
  return {
    scenes: scores.length,
    objects: scores.flatMap((s) => s.first.errors).length,
    edgePx: average(scores.flatMap((s) => s.first.errors)),
    iou: average(
      scores.flatMap((s) => s.first.overlaps),
      100,
    ),
    otherPx: average(scores.flatMap((s) => s.other.errors)),
    otherIou: average(
      scores.flatMap((s) => s.other.overlaps),
      100,
    ),
    landmarkPx: average(scores.flatMap((s) => s.landmarks ?? [])),
    contactCm: average(scores.flatMap((s) => s.physical?.contacts ?? [])),
    edgeGapCm: average(scores.flatMap((s) => s.physical?.edgeGaps ?? [])),
    missed: source === 'previous' ? null : scores.reduce((n, s) => n + (s.physical?.missedSupports ?? 0), 0),
    parallelDeg: average(scores.flatMap((s) => s.physical?.parallel ?? [])),
    newOverlaps: source === 'previous' ? null : scores.reduce((n, s) => n + (s.physical?.newOverlaps ?? 0), 0),
    reversed: scores.reduce((n, s) => n + s.first.reversed + s.other.reversed, 0),
    overlapPixels: scores.reduce((n, s) => n + s.first.comparable + s.other.comparable, 0),
  }
}

async function run() {
  const root = process.env.SPATIAL_BASELINE
  const load = (name: string) => import(pathToFileURL(resolve(root!, 'src', 'spatial', name + '.ts')).href)
  const legacy: Legacy | undefined = root
    ? {
        reconstruct: (await load('model')).reconstruct,
        sculpt: (await load('geometry')).sculpt,
        refineScene: (await load('depth')).refineScene,
      }
    : undefined
  const all: Row[] = []
  for (const mode of perturbations) {
    for (const f of fixtures()) {
      if (mode === 'sharedYaw' && !f.truth.relations?.some((r) => r.kind === 'parallelTo')) continue
      all.push(evaluate(f, mode, legacy, mode === 'clean'))
    }
  }
  const clean = all.filter((r) => r.mode === 'clean')
  console.table(clean.map((r) => ({ scene: r.name, ...summary([r], 'result') })))
  const report: object[] = []
  function compareGroup(name: string, rows: Row[]) {
    const supported = rows.filter((r) => r.previous)
    if (supported.length) {
      report.push({ name, stage: 'previous', ...summary(supported, 'previous') })
      report.push({ name, stage: 'matching', ...summary(supported, 'result') })
    }
    report.push({ name, stage: 'prefit', ...summary(rows, 'prefit') })
    report.push({ name, stage: 'V2', ...summary(rows, 'result') })
  }
  compareGroup(
    'controlled',
    clean.filter((r) => r.category === 'controlled'),
  )
  compareGroup('clean', clean)
  for (const mode of perturbations.slice(1))
    compareGroup(
      mode,
      all.filter((r) => r.mode === mode),
    )
  console.table(report)
  const details = clean.map((r) => r.detail!)
  console.log({
    missingLegacy: legacy
      ? clean.filter((r) => !r.previous).map((r) => r.name)
      : 'Set SPATIAL_BASELINE for a previous checkout',
    legacyFallback: clean
      .filter((r) => r.droppedParts.length)
      .map((r) => ({ scene: r.name, ignored: r.droppedParts.join(', ') })),
    meanLocalFitMs: mean(clean.map((r) => r.optimizationMs)),
    meanGeometryMs: mean(details.map((d) => d.generationMs)),
    meanMappedMs: mean(all.filter((r) => r.mode.startsWith('map')).map((r) => r.optimizationMs)),
    mapped: all.filter((r) => r.map).length,
    maxTriangles: Math.max(...details.map((d) => d.triangles)),
    maxProxyBytes: Math.max(...details.map((d) => d.proxyBytes)),
    meanLodDriftPx: mean(details.flatMap((d) => d.drift)),
    maxLodDriftPx: Math.max(...details.flatMap((d) => d.drift)),
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run()
