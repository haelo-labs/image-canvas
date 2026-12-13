import { slab } from './slab.ts'
import { fitApproaches } from './assembly.ts'
import { clamp } from '../canvas/camera.ts'
import type { Rect } from '../document/model.ts'
import type { Position, Reconstruction, Subject } from './model.ts'
import { projector, proxy } from './projection.ts'
import { solve, type Equation } from './least-squares.ts'

export const edges = (r: Rect) => [r.y, r.x, r.y + r.height, r.x + r.width]
const zero = [0, 0, 0, 0]

// A truncated box cannot describe the aspect ratio of a whole body or
// canopy. Use a broad proportional prior only along missing dimensions,
// keeping the measured opposite edge fixed on the original camera ray.
function completePartial(scene: Reconstruction, s: Subject) {
  const edges = s.observation?.edges
  const human = ['walking', 'person', 'seated'].includes(s.kind)
  if (!edges || (!human && s.kind !== 'tree' && s.kind !== 'conifer') || s.joints) return s
  const [top, left, bottom, right] = edges.map((v) => v !== 'visible')
  if (!(left || right || top || bottom)) return s
  const view = projector(scene.original, scene.aspect)
  const d = view.depthAt(s.origin)
  const ratio = human ? (s.kind === 'seated' ? 0.47 : 0.33) : s.kind === 'conifer' ? 0.47 : 0.64
  let { width, height } = s
  if (left || right) width = Math.max(width, height * ratio)
  if (human && (top || bottom) && !left && !right)
    height = Math.max(height, Math.min(width / ratio, s.kind === 'seated' ? 1.55 : 2.05))
  const dx = ((Number(right) - Number(left)) * (width - s.width)) / 2
  const dy = bottom && !top ? height - s.height : 0
  const p = view.project(s.origin)
  if (!p || (width === s.width && height === s.height)) return s
  const origin = view.unproject(p.x + (dx * scene.focal) / (d * scene.aspect), p.y + (dy * scene.focal) / d, d)
  return { ...s, origin, width, height, depth: Math.min(d * 0.6, (s.depth * width) / s.width) }
}

// Freeze depth, yaw and camera. Each measured coordinate is a plane through
// the eye. With the current active extremal vertices fixed, fitting the four
// planes is a tiny linear problem even with roll, tilt and an off-axis lens.
export function fitSubject(scene: Reconstruction, s: Subject): Subject {
  const { observation: obs, box } = s
  const confidence = obs?.confidence ?? 1
  if (s.surface || confidence < 0.15 || obs?.visibility === 'inferred') return s
  s = completePartial(scene, s)
  const { origin } = s
  const horizontal = slab(scene, s)
  if (horizontal) return horizontal
  const mesh = proxy(s),
    view = projector(scene.original, scene.aspect)
  const { xyz } = mesh,
    e = view.matrix.elements
  const distance = view.depthAt(origin)
  const targets = edges(box)
  const status = obs?.edges ?? targets.map((v, i) => ((i < 2 ? v <= 0 : v >= 1) ? 'cropped' : 'visible'))
  const human = ['walking', 'person', 'seated'].includes(s.kind)
  const full = status.every((v) => v === 'visible')
  const sx = 0.42 * s.width,
    sy = 0.42 * s.height
  const sw = human ? 0.13 : 0.42,
    sh = human ? 0.11 : 0.42
  const world = view.camera.matrixWorld.elements
  const tolerance = (0.00015 + 0.003 * (1 - confidence) ** 2) / confidence
  const marks = obs?.landmarks.filter((m) => !m.inferred && m.confidence > 0.35 && mesh.anchors[m.name]) ?? []
  function state(x: number[]) {
    const p = {
      x: origin.x + world[0] * sx * x[0] + world[4] * sy * x[1],
      y: origin.y + world[1] * sx * x[0] + world[5] * sy * x[1],
      z: origin.z + world[2] * sx * x[0] + world[6] * sy * x[1],
    }
    const w = clamp(1 + sw * x[2], human ? 0.79 : 0.35, 2.05)
    let h = clamp(1 + sh * x[3], human ? 0.8 : 0.35, 2.05)
    if (human) h = clamp(h, w * 0.89, w * 1.12)
    return { p, w, h }
  }
  function evaluate(x: number[], actual = mesh) {
    const { p, w, h } = state(x)
    const indices: number[] = []
    const r = view.bounds(actual, p, actual === mesh ? w : 1, actual === mesh ? h : 1, indices)
    if (!r || r.width < 1e-6 || r.height < 1e-6) return
    const rows: Equation[] = []
    const measured = edges(r)
    let loss = 0
    function add(v: Position, horizontal: boolean, value: number, weight: number) {
      const row = horizontal ? 0 : 1
      const ndc = horizontal ? 2 * value - 1 : 1 - 2 * value
      const a = e[row] - ndc * e[3],
        b = e[row + 4] - ndc * e[7],
        c = e[row + 8] - ndc * e[11]
      const f = (weight * (horizontal ? scene.aspect : 1)) / (2 * distance * tolerance)
      const horizontalSize = a * v.x + c * v.z,
        verticalSize = b * v.y
      const offset =
        (a * origin.x + b * origin.y + c * origin.z + e[row + 12] - ndc * e[15] + horizontalSize + verticalSize) *
        f
      const terms: Equation['terms'] = [
        [0, (a * world[0] + b * world[1] + c * world[2]) * sx * f],
        [1, (a * world[4] + b * world[5] + c * world[6]) * sy * f],
        [2, horizontalSize * sw * f],
        [3, verticalSize * sh * f],
      ]
      rows.push({ terms, offset })
    }
    for (let j = 0; j < 4; j++) {
      const delta = measured[j] - targets[j]
      if (status[j] !== 'visible' && delta * (j < 2 ? 1 : -1) <= 0) continue
      // A visible eave tip remains a lower bound on the partly occluded
      // facade. Unknown edges without a nearby landmark carry no penalty.
      if (status[j] === 'hidden' && !marks.some((m) => Math.abs((j % 2 ? m.x : m.y) - targets[j]) < 0.015))
        continue
      const k = indices[j]
      loss += (delta * (j % 2 ? scene.aspect : 1)) ** 2
      add({ x: xyz[k], y: xyz[k + 1], z: xyz[k + 2] }, !!(j % 2), targets[j], 1)
    }
    for (const m of marks) {
      const v = actual.anchors[m.name]
      if (!v) continue
      const u = actual === mesh ? w : 1,
        t = actual === mesh ? h : 1
      const q = view.project({ x: p.x + v.x * u, y: p.y + v.y * t, z: p.z + v.z * u })
      if (!q) continue
      // Line observations constrain the closest point on the visible segment.
      const dx = ((m.end?.x ?? m.x) - m.x) * scene.aspect,
        dy = (m.end?.y ?? m.y) - m.y
      const along = clamp(((q.x - m.x) * scene.aspect * dx + (q.y - m.y) * dy) / (dx * dx + dy * dy || 1), 0, 1)
      const tx = m.x + (along * dx) / scene.aspect,
        ty = m.y + along * dy
      const error = Math.hypot((tx - q.x) * scene.aspect, ty - q.y)
      const weight = m.confidence * (full ? 0.32 : 0.72)
      loss += (Math.min(0.055, error) * weight) ** 2
      if (error > 0.055) continue
      const robust = weight * Math.min(1, 0.015 / Math.max(error, 1e-8))
      add(v, true, tx, robust)
      add(v, false, ty, robust)
    }
    if (human || !full)
      rows.push({
        terms: [
          [2, sw * 12],
          [3, -sh * 12],
        ],
        offset: 0,
      })
    return { loss, rows }
  }
  if (!(distance > 0)) return s
  const start = evaluate(zero)
  if (!start || !start.rows.length || start.loss < 1e-12) return s
  let best = start,
    current = zero
  for (let iteration = 0; iteration < 12; iteration++) {
    const target = solve(best.rows, 4)
    let improved = false
    for (const damping of [0.85, 0.38, 0.15]) {
      const next = current.map((v, i) => v + damping * (target[i] - v))
      const trial = evaluate(next)
      if (!trial || !(trial.loss < best.loss - 1e-13)) continue
      current = next
      best = trial
      improved = true
      break
    }
    if (!improved || best.loss < 1e-12) break
  }
  if (best === start) return s
  const { p, w, h } = state(current)
  const result = { ...s, origin: p, width: s.width * w, depth: s.depth * w, height: s.height * h }
  // Joint-driven bodies and circular wheels depend on final proportions.
  const final = s.joints || s.kind === 'vehicle' ? evaluate(current, proxy(result)) : best
  return final && final.loss < start.loss ? result : s
}

export function fitScene(scene: Reconstruction): Reconstruction {
  const objects = scene.objects.map((s) => fitSubject(scene, s))
  const view = projector(scene.original, scene.aspect)
  // Four box edges can be matched at many different headings. Only search
  // extra shape variables when several distinct observed corners constrain
  // them. Grouping by axis lets a clearly visible facade inform its approach.
  const axes = new Map<number, number[]>()
  const marks = objects.map((s, i) => {
    const obs = s.observation
    if (!obs || obs.visibility === 'inferred' || obs.confidence < 0.5 || !s.footprintRatio || s.surface) return []
    const axis = obs.axis ?? -(i + 1)
    if (!axes.has(axis)) axes.set(axis, [])
    axes.get(axis)!.push(i)
    if (['floor', 'ceiling', 'platform'].includes(s.kind)) return []
    const seen = new Set<string>()
    return obs.landmarks.filter((m) => {
      if (m.end || m.inferred || m.confidence < 0.65 || seen.has(m.name) || !proxy(s).anchors[m.name]) return false
      seen.add(m.name)
      return true
    })
  })
  function score(s: Subject, i: number) {
    const mesh = proxy(s)
    const bounds = view.bounds(mesh, s.origin)
    if (!bounds) return Infinity
    const box = edges(s.box)
    let loss = 0
    for (const [j, v] of edges(bounds).entries()) {
      if (s.observation!.edges[j] === 'visible') loss += 2 * ((v - box[j]) * (j % 2 ? scene.aspect : 1)) ** 2
    }
    for (const m of marks[i]) {
      const a = mesh.anchors[m.name],
        p = s.origin
      if (!a) return Infinity
      const q = view.project({ x: p.x + a.x, y: p.y + a.y, z: p.z + a.z })
      if (!q) return Infinity
      const error = Math.hypot((q.x - m.x) * scene.aspect, q.y - m.y)
      loss += m.confidence ** 2 * (Math.min(0.055, error) ** 2 + 0.08 * Math.min(error, 0.3) ** 2)
    }
    return loss
  }
  let budget = 42
  for (const members of axes.values()) {
    const measured = members.filter((i) => marks[i].length)
    if (measured.reduce((n, i) => n + marks[i].length, 0) < 3 || budget < 2 * measured.length) continue
    const initial = measured.map((i) => score(objects[i], i))
    let best = initial.reduce((a, b) => a + b, 0)
    if (best < 0.000025 || !Number.isFinite(best)) continue
    function orient(i: number, degrees: number) {
      const s = objects[i],
        t = s.footprintRatio!
      const yaw = s.yaw + (degrees * Math.PI) / 180
      const span = (a: number) => Math.abs(Math.cos(a)) + t * Math.abs(Math.sin(a))
      const width = s.width / span(s.yaw)
      return fitSubject(scene, {
        ...s,
        yaw,
        hasFront: true,
        width: width * span(yaw),
        depth: width * span(Math.PI / 2 - yaw),
      })
    }
    let turn = 0
    for (const step of [10, 5, 2]) {
      if (budget < 2 * measured.length) break
      for (const delta of [turn - step, turn + step]) {
        if (!delta) continue
        budget -= measured.length
        const errors = measured.map((i) => score(orient(i, delta), i))
        const next = errors.reduce((a, b) => a + b, 0) + (0.00022 * delta) ** 2
        if (next < best * 0.94 && errors.every((v, j) => v <= initial[j] + 0.000012)) {
          best = next
          turn = delta
        }
      }
    }
    if (turn) for (const i of members) objects[i] = orient(i, turn)
    for (const i of measured) {
      const s = objects[i]
      if (!['pagoda', 'building'].includes(s.kind) || marks[i].length < 3) continue
      const roofs = marks[i].filter((m) => /^roof\d+(Left|Right)$/.test(m.name))
      const candidates: ['taper' | 'overhang' | 'opening' | 'spire', number][] = []
      if (s.kind === 'pagoda' && roofs.length >= 3 && marks[i].some((m) => m.name === 'spireTip')) {
        candidates.push(['spire', 0.195])
      }
      if (roofs.length >= 3 && s.count > 1) candidates.push(['taper', s.kind === 'pagoda' ? 0.42 : 0])
      if (roofs.length >= 2) candidates.push(['overhang', s.kind === 'pagoda' ? 0.45 : 0])
      if (marks[i].some((m) => m.name === 'entrance' || m.name === 'entranceCenter'))
        candidates.push(['opening', 0.5])
      for (const [key, base] of candidates) {
        // A finial can span several tiers. Two bounded increments allow
        // the height fit to follow a large change in its proportions.
        const passes = key === 'spire' ? 2 : 1
        for (let pass = 0; pass < passes; pass++) {
          if (budget < 2) break
          const current = objects[i]
          let error = score(current, i)
          if (error < 0.00002) break
          for (const step of [-0.12, 0.12]) {
            const value = clamp(
              (current.structure?.[key] ?? base) + step,
              key === 'spire' ? 0.12 : 0,
              key === 'spire' ? 0.47 : 1,
            )
            if (value === (current.structure?.[key] ?? base)) continue
            budget--
            const trial = fitSubject(scene, { ...current, structure: { ...current.structure, [key]: value } })
            const next = score(trial, i)
            if (next + 0.000003 < error * 0.94) {
              objects[i] = trial
              error = next
            }
          }
          if (objects[i] === current) break
        }
      }
    }
  }
  return fitApproaches({ ...scene, objects })
}
