import { clamp } from '../canvas/camera.ts'
import type { Relation } from './evidence.ts'
import type { Position, Reconstruction, Subject } from './model.ts'
import { fitSubject } from './fit.ts'
import { proxy } from './projection.ts'
import { plausible, spatialSystem } from './scene-fit.ts'
import { contactPoint, dot, front, groundLevel, minus, plus, right, supportAt } from './support.ts'
export { settle } from './support.ts'

const up = { x: 0, y: 1, z: 0 }
const scale = (v: Position, t: number) => ({ x: v.x * t, y: v.y * t, z: v.z * t })
const support = (r: Relation) => r.kind === 'restsOn' || r.kind === 'seatedOn'
const orientation = (r: Relation) => r.kind === 'parallelTo' || r.kind === 'perpendicularTo'
type Link = Relation & { i: number; j: number }

// Only ordered relations imply a DAG. E.g. reciprocal alignment is fine,
// reciprocal support or a cycle of foreground claims is contradictory.
function consistent(scene: Reconstruction) {
  const links: Link[] = []
  const index = new Map<number, number>()
  scene.objects.forEach((s, i) => {
    if (s.observation && !s.surface) index.set(s.observation.id, i)
  })
  for (const r of scene.relations?.slice(0, 32) ?? []) {
    const i = index.get(r.a),
      j = r.b === 0 && r.kind === 'restsOn' ? -1 : index.get(r.b)
    if (i === undefined || j === undefined || i === j || !(r.confidence >= 0.55 && r.confidence <= 1)) continue
    links.push({ ...r, i, j })
  }
  const rejected = new Set<Link>()
  for (const group of [
    links.filter(support),
    links.filter((r) => ['inFrontOf', 'behind'].includes(r.kind)),
    links.filter((r) => r.kind === 'inside'),
  ]) {
    const paths = new Uint32Array(scene.objects.length)
    const pair = (r: Link) => (r.kind === 'behind' ? [r.j, r.i] : [r.i, r.j])
    for (const r of group) {
      const [a, b] = pair(r)
      if (b >= 0) paths[a] |= 1 << b
    }
    for (let k = 0; k < paths.length; ++k)
      for (let i = 0; i < paths.length; ++i) if (paths[i] & (1 << k)) paths[i] |= paths[k]
    for (const r of group) {
      const [a, b] = pair(r)
      if (b >= 0 && paths[b] & (1 << a)) rejected.add(r)
    }
  }
  return links.filter(
    (r) =>
      !rejected.has(r) &&
      !links.some((q) => {
        if (q === r) return false
        if (support(r) && support(q) && q.i === r.i && q.j !== r.j && q.anchorA === r.anchorA)
          return q.confidence >= r.confidence - 0.15
        return (
          orientation(r) &&
          orientation(q) &&
          r.kind !== q.kind &&
          ((r.i === q.i && r.j === q.j) || (r.i === q.j && r.j === q.i))
        )
      }),
  )
}

function align(scene: Reconstruction, r: Link) {
  const a = scene.objects[r.i],
    b = scene.objects[r.j]
  if (!a.footprintRatio || !b.hasFront || r.confidence < 0.7) return false
  const difference = b.yaw + (r.kind === 'perpendicularTo' ? Math.PI / 2 : 0) - a.yaw
  // Parallel axes can point in opposite directions. Do not flip a facade.
  const delta = difference - Math.round(difference / Math.PI) * Math.PI
  if (Math.abs(delta) < 1e-5) return true
  if (a.hasFront && Math.abs(delta) > Math.PI / 6) return false
  const yaw = a.yaw + delta * Math.min(1, r.confidence / 0.9)
  const span = (t: number) => Math.abs(Math.cos(t)) + a.footprintRatio! * Math.abs(Math.sin(t))
  const local = a.width / span(a.yaw),
    width = local * span(yaw),
    depth = local * span(Math.PI / 2 - yaw)
  const candidate = fitSubject(scene, { ...a, yaw, width, depth, hasFront: true })
  if (candidate.width < 0.5 * width || candidate.width > 2 * width) return false
  scene.objects[r.i] = candidate
  return true
}

function span(s: Subject, axis: Position) {
  const { anchors } = proxy(s)
  return (
    Math.abs(dot(minus(anchors.rightEdge, anchors.leftEdge), axis)) +
    Math.abs(dot(minus(anchors.front, anchors.back), axis))
  )
}

function opening(scene: Reconstruction, r: Link) {
  const a = scene.objects[r.i],
    b = scene.objects[r.j]
  if (!['fence', 'wall'].includes(a.kind) || r.confidence < 0.7 || (r.anchorA && r.anchorA !== 'opening'))
    return false
  const axis = right(a.yaw),
    width = span(a, axis)
  const destination = proxy(b).anchors[r.anchorB ?? (b.kind === 'stairs' ? 'landing' : 'base')]
  if (!destination || width < 0.01) return false
  const delta = minus(plus(b.origin, destination), plus(a.origin, proxy(a).anchors.base))
  const center = 0.5 + dot(delta, axis) / width
  const size = span(b, axis) / width
  if (
    size > 0.85 ||
    center < size / 2 ||
    center > 1 - size / 2 ||
    Math.abs(dot(delta, front(a.yaw))) > width * 0.35
  )
    return false
  const openingWidth = a.structure?.openingWidth ?? clamp(1.05 * size, 0.04, 0.85)
  scene.objects[r.i] = {
    ...a,
    structure: {
      ...a.structure,
      openingWidth,
      opening: a.structure?.opening ?? clamp(center, openingWidth / 2, 1 - openingWidth / 2),
    },
  }
  return true
}

function connect(system: ReturnType<typeof spatialSystem>, scene: Reconstruction, r: Link, ground?: number) {
  const { i, j, kind, anchorA, anchorB } = r
  const a = scene.objects[i],
    b = scene.objects[j]
  const aa = proxy(a).anchors
  const tolerance = (0.002 + 0.0015 * Math.min(5, a.height)) / r.confidence ** 3
  const range = Math.abs(dot(minus(a.origin, scene.original.eye), system.forward))
  const shared = a.observation?.group && a.observation.group === b?.observation?.group
  const allowance = r.confidence >= 0.8 ? Math.min(shared ? 0.35 : 0.18, range * (shared ? 0.04 : 0.02)) : 0
  const maxGap = clamp(0.06 + 0.13 * Math.max(a.height, b?.height ?? 0) + allowance, 0.12, 0.8)
  const contact = support(r) ? contactPoint(a, r) : undefined
  if (j === -1) {
    if (
      !contact ||
      ground === undefined ||
      (anchorB && anchorB !== 'top') ||
      Math.abs(a.origin.y + contact.y - ground) > maxGap
    )
      return false
    system.add(i, contact, -1, { x: 0, y: ground, z: 0 }, up, tolerance)
    return true
  }

  const bb = proxy(b).anchors
  const x = right(b.yaw),
    z = front(b.yaw)
  // Two inequalities express a finite interval. The endpoints stay attached
  // to their host if the common solve moves or scales the supporting surface.
  function between(p: Position, center: Position, axis: Position, half: number) {
    for (const sign of [-1, 1]) {
      const n = scale(axis, sign)
      system.add(i, p, j, plus(center, scale(n, half)), n, tolerance, 0, true)
    }
  }
  if (support(r)) {
    if (!contact) return false
    const point = plus(a.origin, contact)
    // A small gap in the initial depth estimate may leave a contact just
    // beyond its platform. Admit the hypothesis, then require a strict
    // finite contact on the solved geometry before accepting it.
    const surface = supportAt(b, point, anchorB, Math.min(allowance, 0.12 * Math.min(b.depth, b.width)))
    if (!surface || Math.abs(point.y - b.origin.y - surface.center.y) > maxGap) return false
    system.add(i, contact, j, surface.center, up, tolerance)
    between(contact, surface.center, right(surface.yaw), surface.width * 0.49)
    between(contact, surface.center, front(surface.yaw), surface.depth * 0.49)
    return true
  }
  const facade = kind === 'attachedTo' && ['wall', 'building', 'pagoda'].includes(b.kind)
  const edge = kind === 'meetsEdge' || (kind === 'attachedTo' && !facade)
  const pa =
    anchorA === 'axis'
      ? aa.base
      : aa[
          anchorA ??
            (facade
              ? 'back'
              : kind === 'openingFor'
                ? 'opening'
                : edge && a.kind === 'stairs'
                  ? 'landing'
                  : kind === 'inside'
                    ? 'center'
                    : 'base')
        ]
  const pb =
    anchorB === 'axis'
      ? bb.base
      : bb[
          anchorB ??
            (facade
              ? 'wall'
              : edge
                ? 'frontEdge'
                : kind === 'openingFor' && b.kind === 'stairs'
                  ? 'landing'
                  : kind === 'inside'
                    ? 'center'
                    : 'base')
        ]
  if (!pa || !pb) return false
  const delta = minus(plus(a.origin, pa), plus(b.origin, pb))
  if (kind === 'inFrontOf' || kind === 'behind') {
    const direction = scale(system.forward, kind === 'behind' ? -1 : 1)
    const [u, v] = (!anchorA && !anchorB && system.overlap(i, j)) || [pa, pb]
    const depth = Math.abs(dot(minus(a.origin, scene.original.eye), direction))
    const offset = minus(plus(a.origin, u), plus(b.origin, v))
    if (dot(offset, direction) > Math.max(0.4, depth * 0.22)) return false
    system.add(i, u, j, v, direction, tolerance, Math.max(0.02, depth * 0.012), true)
    return true
  }
  if (kind === 'inside' || facade) {
    const axes = facade ? [x, up] : [x, up, z]
    for (const n of axes) {
      const size = n === up ? b.height : span(b, n)
      if (Math.abs(dot(delta, n)) > size * 0.5 || spanIfHorizontal(a, n) > size * 1.05) return false
    }
    if (facade && Math.abs(dot(delta, z)) > maxGap) return false
    for (const n of axes) between(pa, pb, n, Math.max(0, spanIfHorizontal(b, n) - spanIfHorizontal(a, n)) / 2)
    if (facade) system.add(i, pa, j, pb, z, tolerance)
    return true
  }
  let axes: Position[]
  if (edge) {
    const side = anchorB === 'leftEdge' || anchorB === 'rightEdge'
    const along = side ? z : x
    const half = span(b, along) / 2
    if (Math.abs(dot(delta, along)) > half + allowance) return false
    axes = [up, side ? x : z]
  } else if (kind === 'sharesCenterline' || kind === 'openingFor')
    axes = [kind === 'openingFor' ? right(a.yaw) : x]
  else if (kind === 'alignedWith') axes = [up]
  else if (kind === 'connectedTo') axes = [x, up, z]
  else return false
  if (axes.some((n) => Math.abs(dot(delta, n)) > maxGap)) return false
  for (const n of axes) system.add(i, pa, j, pb, n, tolerance)
  if (edge) {
    const along = axes[1] === z ? x : z
    between(pa, pb, along, span(b, along) / 2)
  }
  return true
}

function spanIfHorizontal(s: Subject, n: Position) {
  return n === up ? s.height : span(s, n)
}

// Conservative interior cores avoid separating objects that legitimately
// overlap (a chair beneath a table, a person on a seat, nested decorations).
function separate(system: ReturnType<typeof spatialSystem>, scene: Reconstruction, links: Link[]) {
  const solid = ['person', 'walking', 'vehicle', 'cabinet', 'building', 'pagoda']
  const active = new Set(links.flatMap((r) => [r.i, r.j]))
  const items = scene.objects.flatMap((s, i) =>
    solid.includes(s.kind) && active.has(i) ? [{ i, s, p: proxy(s).anchors.center }] : [],
  )
  for (const { i, s: a, p } of items)
    for (const { i: j, s: b, p: q } of items) {
      if (j <= i) continue
      const d = minus(plus(a.origin, p), plus(b.origin, q))
      const distance = Math.hypot(d.x, d.z)
      const clearance = 0.36 * (Math.min(a.width, a.depth) + Math.min(b.width, b.depth))
      if (distance < 1e-5 || distance > clearance * 1.2 || Math.abs(d.y) > 0.4 * (a.height + b.height)) continue
      system.add(i, p, j, q, { x: -d.x / distance, y: 0, z: -d.z / distance }, clearance * 0.1, clearance, true)
    }
}

type Validation = (scene: Reconstruction) => boolean

function joint(input: Reconstruction, links: Link[], validate?: Validation) {
  const scene = { ...input, objects: input.objects.slice() }
  const aligned = links.filter((r) => orientation(r) && align(scene, r))
  const ready = links.filter((r) => !orientation(r))
  const level = groundLevel(scene.objects, ready)
  const system = spatialSystem(scene, input)
  const used = ready.filter((r) => {
    const source = scene.objects[r.i]
    if (r.kind === 'openingFor' && !opening(scene, r)) return false
    if (connect(system, scene, r, level)) return true
    scene.objects[r.i] = source
    return false
  })
  const accepted = aligned.length + used.length
  if (!accepted) return
  separate(system, scene, used)
  function valid(objects: Subject[]) {
    const trial = { ...scene, objects }
    for (const r of used) {
      if (r.j < 0 || !support(r)) continue
      const a = objects[r.i],
        b = objects[r.j]
      const point = plus(a.origin, contactPoint(a, r))
      const surface = supportAt(b, point, r.anchorB)
      if (!surface || Math.abs(point.y - b.origin.y - surface.center.y) > 0.045) return false
    }
    return plausible(input, trial, system.reference) && (!validate || validate(trial))
  }
  let objects = system.result()
  if (!valid(objects)) {
    // Residual landmarks and the map already influenced the initial fit.
    // Retry just the physical links with edge preservation. The held-out
    // depth and photo tests remain mandatory for the second proposal.
    if (!input.field && !input.objects.some((s) => s.observation?.landmarks.length)) return
    objects = system.result(false)
    if (!valid(objects)) return
  }
  scene.objects = objects
  // Retain original evidence separately. A rejected support must not later
  // become a ground plane, a snap target or a planning instruction.
  scene.relations = [...aligned, ...used].map(({ i, j, ...relation }) => relation)
  return scene
}

// Connected assemblies share one solve. Split a failed proposal only along
// independent components, so one bad support cannot discard a sound group.
// Check every component in the full scene to retain foreground occlusion.
export function solveScene(input: Reconstruction, validate?: Validation) {
  const count = input.relations?.length ?? 0
  const fallback = { scene: input, accepted: 0, rejected: count }
  if (!count || input.objects.length > 24) return fallback
  const links = consistent(input)
  if (!links.length) return fallback
  const combined = joint(input, links, validate)
  if (combined) {
    const accepted = combined.relations!.length
    return { scene: combined, accepted, rejected: count - accepted }
  }
  const roots = input.objects.map((_, i) => i)
  const unite = (a: number, b: number) => {
    const prev = roots[a],
      next = b < 0 ? -1 : roots[b]
    for (let i = 0; i < roots.length; i++)
      if (roots[i] === prev || roots[i] === next) roots[i] = Math.min(prev, next)
  }
  for (const { i, j } of links) unite(i, j)
  input.objects.forEach((s, i) => {
    const group = s.observation?.group
    if (group)
      unite(
        i,
        input.objects.findIndex((v) => v.observation?.group === group),
      )
  })
  const groups = new Map<number, Link[]>()
  for (const link of links) {
    const key = roots[link.i]
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(link)
  }
  if (groups.size < 2) return fallback
  let scene = input
  const relations: Relation[] = []
  for (const subset of groups.values()) {
    const result = joint(scene, subset, validate)
    if (!result) continue
    relations.push(...result.relations!)
    scene = result
  }
  const accepted = relations.length
  return accepted ? { scene: { ...scene, relations }, accepted, rejected: count - accepted } : fallback
}
