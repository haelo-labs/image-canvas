import { clamp } from '../canvas/camera.ts'
import type { Reconstruction, Subject } from './model.ts'
import { lens } from './lens.ts'
import { proxy } from './projection.ts'
import { solve, type Equation } from './least-squares.ts'

// A floor spans the frame because the camera sees its *depth*. Treating the
// photograph's vertical extent as its thickness creates a block through the
// room. Keep section height separate from the two horizontal dimensions.
export function slab(scene: Reconstruction, s: Subject): Subject | undefined {
  const ceiling = s.kind === 'ceiling',
    raised = s.kind === 'platform'
  if ((!raised && !ceiling && s.kind !== 'floor') || s.surface || s.parts.length) return
  const { box, observation, yaw } = s
  const limits = [box.y, box.x, box.y + box.height, box.x + box.width]
  const edges = observation?.edges ?? limits.map((v, i) => ((i < 2 ? v <= 0 : v >= 1) ? 'cropped' : 'visible'))
  // An isolated raised platform can have a substantial, fully observed
  // riser. Let ordinary rigid mesh fitting recover that height.
  if (raised && edges.every((v) => v === 'visible') && !s.structure?.thickness) return
  const view = lens(scene.original, scene.aspect),
    eye = scene.original.eye
  const d = view.depthAt(s.origin)
  if (!(d > 0.025)) return
  const e = view.matrix.elements
  const cos = Math.cos(yaw),
    sin = Math.sin(yaw)
  const ratio = s.footprintRatio ?? 1
  const span = clamp(s.width / (Math.abs(cos) + ratio * Math.abs(sin)), 0.05, 100)
  const fraction = s.structure?.thickness ?? (raised ? 0.1 : 0.018)
  const section = (width: number) => clamp(fraction * width, 0.01, Math.min(raised ? 2 : 0.32, 0.4 * d))
  const h = section(span)
  const dh = h === fraction * span ? fraction : 0
  const u = box.x + box.width / 2
  const sign = ceiling ? 1 : -1
  const ray = (v: number) => sign * (view.unproject(u, v, 1).y - eye.y)
  const near = ray(ceiling ? limits[0] : limits[2])
  const far = ray(ceiling ? limits[2] : limits[0])
  // Along the center ray, nearSlope*(d-r) = farSlope*(d+r) + h.
  // This is a prior. The fit below handles roll, pitch and rotated corners.
  const half =
    near > far && far > 0.005
      ? clamp(((near - far) * d - h) / (near + far), 0.03 * d, 0.78 * d)
      : clamp(s.depth / 2, 0.08 * d, 0.72 * d)
  let level = far > 0.005 && edges[ceiling ? 2 : 0] === 'visible' ? far * (d + half) : near * (d - half) - h
  // Only contacts explicitly attributed to this slab are evidence. The
  // scene solver later verifies whether each falls inside its finite span.
  const contacts: number[] = []
  if (!ceiling && observation)
    for (const r of scene.relations ?? []) {
      if (
        r.b !== observation.id ||
        r.kind !== 'restsOn' ||
        r.confidence < 0.7 ||
        (r.anchorB && r.anchorB !== 'top') ||
        (r.anchorA && !['base', 'feet', 'foundation'].includes(r.anchorA))
      )
        continue
      const a = scene.objects.find((o) => o.observation?.id === r.a)
      if (!a || a.kind === 'seated' || a.observation?.edges[2] !== 'visible') continue
      const y = eye.y - a.origin.y
      if (y > 0 && y < d && Math.abs(y - level) < Math.max(0.25, 0.18 * d)) contacts.push(y)
    }
  contacts.sort((a, b) => a - b)
  if (contacts.length) level = contacts[Math.floor(contacts.length / 2)]
  level = clamp(level > 0 ? level : 0.22 * d, 0.01, d)
  const base = eye.y + sign * level - (ceiling ? 0 : h)
  const run = raised
    ? span * ratio
    : clamp((2 * half - Math.abs(sin) * span) / Math.max(0.2, Math.abs(cos)), 0.35 * ratio * span, 1.65 * d)

  // Displace the anchor horizontally and vertically on the constant optical
  // depth plane. The center never changes its distance along the optical axis.
  const horizontal = Math.hypot(e[3], e[11])
  if (horizontal < 0.2) return
  const ux = -e[11] / horizontal,
    uz = e[3] / horizontal
  const vx = (-e[3] * e[7]) / horizontal ** 2,
    vz = (-e[11] * e[7]) / horizontal ** 2
  const x = s.origin.x + vx * (base - s.origin.y)
  const z = s.origin.z + vz * (base - s.origin.y)
  const sx = span * 0.35,
    sy = contacts.length ? 0.035 : Math.max(0.12, level * 0.32)
  const sw = span * 0.45,
    sd = run * 0.45
  const platform = raised ? proxy(s) : undefined
  const rows: Equation[] = []
  for (let i = 0; i < 4; i++) {
    if (edges[i] === 'hidden') continue
    const k = i % 2 ? 0 : 1,
      ndc = k ? 1 - 2 * limits[i] : 2 * limits[i] - 1
    const facing = i === 1 || i === 2 ? -1 : 1
    const a = facing * (e[k] - ndc * e[3]),
      b = facing * (e[k + 4] - ndc * e[7])
    const c = facing * (e[k + 8] - ndc * e[11])
    // Pick the corner furthest outside this edge's plane. Its signed
    // distance is linear in center displacement, width and depth.
    const along = a * cos - c * sin,
      across = a * sin + c * cos
    let aw = Math.abs(along) / 2,
      ad = Math.abs(across) / 2,
      ah = Math.max(0, b)
    if (platform) {
      // Rounded platform corners do not reach the enclosing cuboid.
      const { xyz } = platform
      const nominal = Math.min(span, s.depth / (Math.abs(sin) + ratio * Math.abs(cos)))
      let best = -Infinity
      for (let j = 0; j < xyz.length; j += 3) {
        const w = (along * (xyz[j] * cos - xyz[j + 2] * sin)) / nominal
        const l = (across * (xyz[j] * sin + xyz[j + 2] * cos)) / (nominal * ratio)
        const section = (b * xyz[j + 1]) / s.height
        const value = w * span + l * run + section * h
        if (value > best) {
          best = value
          aw = w
          ad = l
          ah = section
        }
      }
    }
    const offset = a * x + b * base + c * z + facing * (e[k + 12] - ndc * e[15]) + ah * h + aw * span + ad * run
    const limit = edges[i] === 'cropped'
    const weight = ((limit ? -1 : 1) * Math.max(0.1, observation?.confidence ?? 1)) / (d * (limit ? 0.008 : 0.003))
    const vertical = a * vx + b + c * vz
    // A wider slab has a thicker section. Hold the contact face (floor
    // top or ceiling underside) fixed when differentiating this change.
    const width = aw + dh * (ah - (ceiling ? 0 : vertical))
    rows.push({
      offset: offset * weight,
      limit,
      terms: [
        [0, (a * ux + c * uz) * sx * weight],
        [1, vertical * sy * weight],
        [2, width * sw * weight],
        [3, ad * sd * weight],
      ],
    })
  }
  const ratioWeight = (raised ? 0.035 : 0.45) * span
  rows.push({
    offset: (run - ratio * span) / ratioWeight,
    terms: [
      [2, (-ratio * sw) / ratioWeight],
      [3, sd / ratioWeight],
    ],
  })
  const change = solve(rows, 4)
  let w = clamp(span + sw * change[2], 0.3 * span, 100)
  let length = clamp(run + sd * change[3], 0.3 * run, 100)
  const nearExtent = (w * Math.abs(e[3] * cos - e[11] * sin) + length * Math.abs(e[3] * sin + e[11] * cos)) / 2
  const scale = Math.min(1, (0.9 * d - Math.abs(e[7]) * section(w)) / Math.max(1e-6, nearExtent))
  w *= scale
  length *= scale
  const height = section(w)
  const dx = sx * change[0],
    dy = clamp(sy * change[1], -0.75 * level, 0.75 * level) + (ceiling ? 0 : h - height)
  const origin = { x: x + ux * dx + vx * dy, y: base + dy, z: z + uz * dx + vz * dy }
  if (!Number.isFinite(w + length + h + origin.x + origin.y + origin.z) || w <= 0 || length <= 0) return
  return {
    ...s,
    origin,
    height,
    footprintRatio: length / w,
    width: w * Math.abs(cos) + length * Math.abs(sin),
    depth: w * Math.abs(sin) + length * Math.abs(cos),
  }
}
