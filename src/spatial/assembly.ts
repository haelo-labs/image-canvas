import { clamp } from '../canvas/camera.ts'
import type { Reconstruction, Subject } from './model.ts'
import { projector, proxy } from './projection.ts'
import { dot, front, minus, plus, right } from './support.ts'
import { visibility } from './visibility.ts'

// With both ends cropped, a slab's depth and extent are ambiguous. A visible
// approach fixes the front lip in space. Intersect its line with the two
// image side planes to get the minimum span, then fit a matching rail only
// when both the opening and the supporting edge have been identified.
export function fitApproaches(scene: Reconstruction, occlusion?: { a: number; b: number }) {
  const links = scene.relations?.filter((r) => r.confidence >= 0.8) ?? []
  const approaches = occlusion
    ? [occlusion]
    : links.filter(
        (r) =>
          r.kind === 'meetsEdge' &&
          (!r.anchorA || r.anchorA === 'landing') &&
          (!r.anchorB || r.anchorB === 'frontEdge'),
      )
  if (!approaches.length) return scene
  const camera = projector(scene.original, scene.aspect)
  const e = camera.matrix.elements
  const find = (id: number) => scene.objects.findIndex((s) => s.observation?.id === id)
  const width = Math.max(1, Math.round(160 * Math.min(1, scene.aspect)))
  const height = Math.max(1, Math.round(160 * Math.min(1, 1 / scene.aspect)))
  const visible = (objects: Subject[]) =>
    visibility(
      { ...scene, objects },
      objects.map((s) => s.origin),
      scene.original,
      width,
      height,
    ).objects
  let before: ReturnType<typeof visible> | undefined
  for (const { a, b } of approaches.slice(0, 3)) {
    const i = find(a),
      j = find(b)
    const stair = scene.objects[i],
      deck = scene.objects[j]
    if (
      stair?.kind !== 'stairs' ||
      deck?.kind !== 'platform' ||
      stair.parts.length ||
      !stair.observation ||
      (!occlusion && stair.observation.visibility !== 'complete') ||
      stair.observation.confidence < 0.7 ||
      (!occlusion && !stair.observation.group) ||
      approaches.some((r) => r.b === b && r.a !== a)
    )
      continue
    const { yaw } = stair
    const group = stair.observation.group
    const eligible = (s: Subject) =>
      !s.parts.length &&
      !s.surface &&
      s.footprintRatio &&
      s.observation &&
      s.observation.confidence >= 0.7 &&
      (s.observation.group === group || (occlusion && (!group || !s.observation.group))) &&
      (occlusion || (s.observation.edges[1] === 'cropped' && s.observation.edges[3] === 'cropped')) &&
      Math.cos(yaw - s.yaw) > (occlusion ? 0.96 : 0.995)
    if (!eligible(deck)) continue
    before ??= visible(scene.objects)
    const initial = before[i]
    if (initial.area < 20 || initial.visible >= 0.55 * initial.area) continue
    const landing = plus(stair.origin, proxy(stair).anchors.landing)
    const u = right(yaw),
      v = front(yaw)
    function along(x: number) {
      const k = 2 * x - 1
      const normal = { x: e[0] - k * e[3], y: e[4] - k * e[7], z: e[8] - k * e[11] }
      return -dot(normal, minus(landing, scene.original.eye)) / dot(normal, u)
    }
    const left = along(deck.box.x),
      rightEnd = along(deck.box.x + deck.box.width)
    const span = rightEnd - left,
      center = (left + rightEnd) / 2
    const offset = -left / span
    if (!(span > 0.6 * deck.width && span < 2 * deck.width && offset > 0.04 && offset < 0.96)) continue
    const commonFloor = links.some(
      (r) =>
        r.a === a && r.kind === 'restsOn' && links.some((q) => q.a === b && q.b === r.b && q.kind === 'restsOn'),
    )
    function place(s: Subject, length: number, rise: number) {
      const origin = {
        x: landing.x + u.x * center - (v.x * length) / 2,
        y: landing.y - (s.kind === 'platform' ? rise : 0),
        z: landing.z + u.z * center - (v.z * length) / 2,
      }
      const ratio = camera.depthAt(origin) / camera.depthAt(s.origin)
      if (!(ratio > 0.6 && ratio < 1.6)) return
      const result = {
        ...s,
        origin,
        yaw,
        footprintRatio: length / span,
        height: rise,
        width: Math.abs(u.x) * span + Math.abs(v.x) * length,
        depth: Math.abs(u.z) * span + Math.abs(v.z) * length,
      }
      if (s.kind === 'fence')
        result.structure = {
          ...s.structure,
          opening: offset,
          openingWidth: clamp(stair.width / span, 0.04, 0.7),
        }
      const box = camera.bounds(proxy(result), origin)
      if (
        !box ||
        (s.observation?.edges[1] === 'visible' && box.x < s.box.x - 0.03) ||
        (s.observation?.edges[3] === 'visible' && box.x + box.width > s.box.x + s.box.width + 0.03) ||
        box.x > s.box.x + 0.03 ||
        box.x + box.width < s.box.x + s.box.width - 0.03 ||
        Math.abs(box.y - s.box.y) > 0.04 ||
        Math.abs(box.y + box.height - s.box.y - s.box.height) > 0.04
      )
        return
      return result
    }
    const candidate = place(
      deck,
      span * deck.footprintRatio!,
      commonFloor ? clamp(stair.height, 0.7 * deck.height, 1.3 * deck.height) : deck.height,
    )
    if (!candidate) continue
    const objects = scene.objects.slice()
    objects[j] = candidate
    const opening = links.find(
      (r) =>
        r.b === a &&
        r.kind === 'openingFor' &&
        links.some((q) => q.a === r.a && q.b === b && q.kind === 'restsOn'),
    )
    if (opening) {
      const k = find(opening.a),
        rail = objects[k]
      if (rail?.kind === 'fence' && eligible(rail)) {
        const adjusted = place(rail, Math.min(span * rail.footprintRatio!, rail.height * 0.18), rail.height)
        if (adjusted) objects[k] = adjusted
      }
    }
    const after = visible(objects)
    if (
      after[i].visible < initial.visible + initial.area * (occlusion ? 0.34 : 0.18) ||
      after[j].visible < (0.5 * after[j].area * before[j].visible) / Math.max(1, before[j].area) ||
      before.some(
        (o, k) => objects[k] === scene.objects[k] && o.visible >= 20 && after[k].visible < 0.7 * o.visible,
      )
    )
      continue
    scene = { ...scene, objects }
    before = after
  }
  return scene
}
