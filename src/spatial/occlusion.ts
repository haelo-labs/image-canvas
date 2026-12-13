import { fitApproaches } from './assembly.ts'
import { visibility } from './visibility.ts'
import { projector } from './projection.ts'
import { contactPoint, plus, supportAt } from './support.ts'
import type { Reconstruction, Subject } from './model.ts'

type Footprint = { area: number; visible: number }

// RGB can be featureless, or a guide may initially expose too few contour
// samples. Losing a measured subject is independently observable in an ID
// pass even when there is no trustworthy colour or depth edge.
export function observed(s: Subject) {
  const o = s.observation
  return (
    !!o &&
    o.confidence >= 0.7 &&
    o.visibility !== 'inferred' &&
    (o.visibility === 'complete' ||
      o.edges.filter((e) => e === 'visible').length >= 2 ||
      o.landmarks.some((m) => !m.inferred && m.confidence >= 0.75) ||
      !!o.details?.length)
  )
}
export function keepsSubject(s: Subject, a: Footprint, b: Footprint) {
  if (!observed(s) || a.visible < 16 || a.visible < 0.2 * a.area) return true
  return b.visible >= 0.5 * a.visible && b.visible >= 0.55 * (a.visible / a.area) * b.area
}

export function preview(scene: Reconstruction) {
  const w = Math.max(1, Math.round(192 * Math.min(1, scene.aspect)))
  const h = Math.max(1, Math.round(192 * Math.min(1, 1 / scene.aspect)))
  return visibility(
    scene,
    scene.objects.map((s) => s.origin),
    scene.original,
    w,
    h,
  )
}

export function protects(scene: Reconstruction) {
  if (scene.objects.length < 2 || !scene.objects.some(observed)) return
  let before: ReturnType<typeof preview> | undefined
  return (trial: Reconstruction) => {
    before ??= preview(scene)
    const after = preview(trial)
    return before.objects.every((o, i) => keepsSubject(scene.objects[i], o, after.objects[i]))
  }
}

export function blockedBy(scene: Reconstruction, target: Subject, host: Subject) {
  const a = target.observation?.id,
    b = host.observation?.id
  return scene.relations?.some(
    (r) =>
      r.confidence >= 0.7 &&
      ((r.a === a && r.b === b && (r.kind === 'behind' || r.kind === 'inside')) ||
        (r.a === b && r.b === a && r.kind === 'inFrontOf')),
  )
}

// A depth error cannot be fixed by matching more bounding boxes. If a
// measured subject is almost absent, estimate the least change of range
// that restores visible surface on the same rays. Move only the obstructing
// plane, before fitting measured depths, never the subject being recovered.
export function recoverOcclusion(scene: Reconstruction) {
  const blocker = (s: Subject) =>
    ['platform', 'wall', 'fence', 'floor'].includes(s.kind) && !s.surface && !s.parts.length
  if (scene.field || scene.objects.length < 2 || !scene.objects.some(blocker) || !scene.objects.some(observed))
    return scene
  const camera = projector(scene.original, scene.aspect)
  let before = preview(scene),
    budget = 3
  const tested = new Set<number>()
  // Test physical landings before generic depth proposals, regardless of
  // whether the observer listed people before or after their supports.
  const order = [...scene.objects.entries()].sort(
    ([, a], [, b]) => Number(b.kind === 'stairs') - Number(a.kind === 'stairs'),
  )
  for (const [i, s] of order) {
    if (!budget || !observed(s) || blocker(s)) continue
    const a = before.objects[i]
    if (a.area < 24 || a.visible > 0.22 * a.area) continue
    const n = Math.max(...a.occluders),
      j = a.occluders.indexOf(n),
      host = scene.objects[j]
    if (n < 0.55 * a.area || !blocker(host) || tested.has(j) || blockedBy(scene, s, host)) continue
    const attached = scene.relations?.some((r) => {
      if (r.b !== host.observation?.id || r.confidence < 0.7) return false
      if (r.kind === 'attachedTo' || r.kind === 'connectedTo') return true
      if (r.kind !== 'restsOn' && r.kind !== 'seatedOn') return false
      const child = scene.objects.find((o) => o.observation?.id === r.a)
      if (!child) return false
      const local = contactPoint(child, r)
      if (!local) return false
      const p = plus(child.origin, local),
        surface = supportAt(host, p, r.anchorB)
      return surface && Math.abs(p.y - host.origin.y - surface.center.y) < 0.05
    })
    tested.add(j)
    budget--
    // A rail opening, landing or explicit edge relation can be missing
    // even when a deck is demonstrably in front of visible stairs. Test
    // the geometric hypothesis without adding a relation to the evidence.
    if (s.kind === 'stairs' && host.kind === 'platform' && s.observation && host.observation) {
      const otherEdge = scene.relations?.some(
        (r) =>
          r.a === s.observation!.id &&
          r.kind === 'meetsEdge' &&
          (r.b !== host.observation!.id || (r.anchorB && r.anchorB !== 'frontEdge')),
      )
      if (!otherEdge) {
        const restored = fitApproaches(scene, { a: s.observation.id, b: host.observation.id })
        if (restored !== scene) {
          scene = restored
          before = preview(scene)
          continue
        }
      }
    }
    if (attached) continue
    const alone = visibility(
      scene,
      scene.objects.map((o, k) => (k === i ? o.origin : null)),
      scene.original,
      before.width,
      before.height,
    )
    const ratios: number[] = []
    for (let k = 0; k < alone.ids.length; k++)
      if (alone.ids[k] && before.ids[k] === j + 1) ratios.push(alone.depth[k] / before.depth[k])
    if (ratios.length < 12) continue
    ratios.sort((a, b) => a - b)
    const scale = Math.min(1.36, ratios[Math.floor(0.65 * ratios.length)] * 1.012)
    const e = scene.original.eye,
      p = host.origin
    const origin = { x: e.x + (p.x - e.x) * scale, y: e.y + (p.y - e.y) * scale, z: e.z + (p.z - e.z) * scale }
    if (!(scale > 1 && camera.depthAt(origin) <= 60)) continue
    const objects = scene.objects.slice()
    objects[j] = {
      ...host,
      origin,
      width: host.width * scale,
      height: host.height * scale,
      depth: host.depth * scale,
    }
    const trial = { ...scene, objects }
    const after = preview(trial)
    if (
      after.objects[i].visible < a.visible + 0.32 * a.area ||
      before.objects.some((o, k) => !keepsSubject(scene.objects[k], o, after.objects[k]))
    )
      continue
    scene = trial
    before = after
  }
  return scene
}
