import { frameBox, type Framing, type Reconstruction, type Subject } from '../../src/spatial/model.ts'
import type { Relation } from '../../src/spatial/evidence.ts'
import { lens, meshBounds, projectedAnchors, proxy } from '../../src/spatial/projection.ts'
import { visibility } from '../../src/spatial/visibility.ts'

// World-space scenes are independent of the wire format. Only observe()
// produces input for reconstruction. The second camera never participates.
export interface Fixture {
  name: string
  category: 'controlled' | 'assembly' | 'partial'
  truth: Reconstruction
  second: Framing
}

const deg = Math.PI / 180
function object(
  kind: Subject['kind'],
  x: number,
  y: number,
  distance: number,
  width: number,
  height: number,
  thickness: number,
  degrees = 0,
  count = 1,
  extras: Partial<Subject> = {},
): Subject {
  const yaw = degrees * deg
  const rigid = !['person', 'seated', 'walking', 'terrain', 'tree', 'conifer', 'sphere'].includes(kind)
  const sin = Math.abs(Math.sin(yaw)),
    cos = Math.abs(Math.cos(yaw))
  const depth = rigid ? (width * (sin + thickness * cos)) / (cos + thickness * sin) : width * thickness
  return {
    kind,
    name: kind,
    origin: { x, y, z: -distance },
    width,
    height,
    depth,
    count,
    yaw,
    footprintRatio: rigid ? thickness : undefined,
    parts: [],
    box: { x: 0, y: 0, width: 1, height: 1 },
    ...extras,
  }
}

function scene(
  name: string,
  category: Fixture['category'],
  objects: Subject[],
  [aspect, focal, horizon, pitch = 0, roll = 0]: number[],
  relations: Relation[] = [],
): Fixture {
  const focus = Math.round(objects.reduce((sum, s) => sum - s.origin.z, 0) / objects.length)
  const original = {
    focal,
    horizon,
    roll: roll * deg,
    principalX: 0.5,
    eye: { x: 0, y: 0, z: 0 },
    target: { x: 0, y: -focus * Math.sin(pitch * deg), z: -focus * Math.cos(pitch * deg) },
  }
  const second = {
    eye: { x: 0.27 * focus, y: 0.09 * focus, z: -0.035 * focus },
    target: original.target,
    focal: focal * 0.94,
    horizon: horizon - 0.02,
  }
  return {
    name,
    category,
    truth: { objects, relations, original, aspect, focal, horizon, depthSource: 'layout' },
    second,
  }
}

function relation(a: number, kind: Relation['kind'], b: number, anchorA?: string, anchorB?: string): Relation {
  return { a, b, kind, anchorA, anchorB, confidence: 0.95 }
}

export function fixtures(): Fixture[] {
  const seat = object('chair', 0, -1.25, 4, 0.64, 0.94, 1)
  const sitter = object('seated', 0, 0, 4, 0.56, 1.33, 1.25)
  const cushion = proxy(seat).anchors.seat,
    pelvis = proxy(sitter).anchors.pelvis
  sitter.origin.y = seat.origin.y + cushion.y - pelvis.y
  sitter.origin.z = seat.origin.z + cushion.z - pelvis.z
  return [
    scene(
      'Tiered temple',
      'controlled',
      [object('pagoda', 0.15, -1.4, 9.2, 4.2, 6.2, 0.85, -20, 4)],
      [0.75, 1, 0.59],
    ),
    scene(
      'Angled office',
      'controlled',
      [object('building', -0.2, -1.25, 8.4, 5.6, 4.8, 0.62, 33, 4)],
      [4 / 3, 1.12, 0.55, -4, 2],
    ),
    scene(
      'Shopfronts',
      'controlled',
      [
        object('building', -3.4, -1.45, 9, 2.8, 4.1, 0.58, 13, 3),
        object('building', 0, -1.45, 9.8, 2.9, 4.5, 0.58, 13, 3),
        object('building', 3.6, -1.45, 10.6, 3.1, 4, 0.58, 13, 3),
      ],
      [16 / 9, 1.24, 0.52],
      [relation(1, 'parallelTo', 2), relation(3, 'parallelTo', 2), relation(1, 'alignedWith', 2)],
    ),
    scene(
      'Room with window',
      'assembly',
      [
        object('wall', 0, -1.4, 7, 6, 3.3, 0.03),
        object('window', -1.35, -0.43, 6.88, 1.5, 1.25, 0.04),
        object('table', -0.3, -1.4, 4.5, 2.2, 1, 0.56, -15),
        object('chair', 1.5, -1.4, 4.1, 0.68, 0.97, 0.92, 26),
      ],
      [1.5, 0.97, 0.48, 4],
      [relation(2, 'attachedTo', 1), relation(3, 'restsOn', 0), relation(4, 'restsOn', 0)],
    ),
    scene(
      'Sitter and chair',
      'assembly',
      [seat, sitter],
      [0.8, 1.3, 0.47],
      [relation(2, 'seatedOn', 1, 'pelvis', 'seat')],
    ),
    scene(
      'Standing',
      'controlled',
      [object('person', -0.3, -1.28, 4.3, 0.57, 1.76, 0.62, 27)],
      [0.75, 1.17, 0.42],
    ),
    scene(
      'Overlapping walkers',
      'partial',
      [
        object('walking', 0, -1.35, 4.5, 0.57, 1.7, 0.72, 28),
        object('person', 0.26, -1.35, 5.7, 0.58, 1.78, 0.65, -12),
      ],
      [1, 1.2, 0.47],
      [relation(1, 'inFrontOf', 2), relation(1, 'restsOn', 0), relation(2, 'restsOn', 0)],
    ),
    scene(
      'Vehicle',
      'controlled',
      [object('vehicle', 0.75, -1.1, 7, 4.1, 1.5, 2.15, -58, 1, { structure: { wheelbase: 0.69, cabin: 0.7 } })],
      [1.5, 1.26, 0.46, 6, -3],
    ),
    scene(
      'Mountain ridge',
      'controlled',
      [
        object('terrain', 0.3, -2, 16, 17, 5, 0.27, 0, 1, {
          ridge: [26, 35, 48, 39, 55, 72, 65, 84, 66, 79, 100, 81, 75, 38, 53, 42, 14].map((v) => v / 100),
        }),
      ],
      [16 / 9, 0.95, 0.51],
    ),
    scene(
      'Grove',
      'controlled',
      [
        object('tree', -2.65, -1.25, 8.5, 2.5, 3.5, 0.84, 15),
        object('conifer', 0, -1.25, 7.5, 1.7, 4, 0.94),
        object('tree', 2.5, -1.25, 8.3, 2.1, 3.7, 0.8, -20),
      ],
      [1.5, 1.12, 0.52, 0, 3],
    ),
    scene(
      'Lamp from parts',
      'controlled',
      [
        object('custom', 0.55, -0.86, 3.2, 0.75, 1.6, 0.82, -24, 1, {
          parts: [
            { shape: 'cylinder', values: [50, 6, 50, 82, 12, 82, 0] },
            { shape: 'cylinder', values: [50, 41, 50, 10, 66, 10, 0] },
            { shape: 'sphere', values: [50, 76, 50, 96, 48, 96, 0] },
          ],
        }),
      ],
      [1, 1.22, 0.45],
    ),
    scene('Cropped tree', 'partial', [object('tree', -2.56, -1.1, 5.8, 2.45, 3.5, 0.82)], [1, 1.02, 0.52]),
    scene(
      'Hidden legs',
      'partial',
      [
        object('person', -0.25, -1.51, 5, 0.61, 1.77, 0.67, -32),
        object('custom', -0.15, -1.51, 3.9, 1.8, 0.96, 0.36),
      ],
      [4 / 3, 1, 0.51],
      [relation(1, 'behind', 2)],
    ),
    scene(
      'Two landings',
      'assembly',
      [
        object('platform', -1.61, -1.4, 6.8, 2.4, 0.4, 0.72),
        object('platform', 1.72, -1.4, 6.8, 2.55, 0.85, 0.72),
        object('person', -1.61, -1, 6.65, 0.56, 1.78, 0.6),
        object('sphere', 1.72, -0.55, 6.7, 0.8, 0.8, 1),
        object('stairs', 1.72, -1.4, 5.12, 1.52, 0.85, 1, 0, 5),
      ],
      [1.5, 1.08, 0.5, 5],
      [relation(3, 'restsOn', 1), relation(4, 'restsOn', 2), relation(5, 'meetsEdge', 2, 'landing', 'frontEdge')],
    ),
    scene(
      'Sculpture',
      'controlled',
      [
        object('custom', 0.43, -1.18, 4.7, 1.58, 2.18, 0.78, 32, 1, {
          parts: [
            {
              shape: 'lathe',
              values: [50, 49, 50, 78, 98, 89, 0],
              profile: [38, 0, 33, 12, 50, 43, 16, 75, 29, 100],
            },
            { shape: 'capsule', values: [14, 54, 50, 12, 56, 19, -18], mirror: true },
          ],
        }),
      ],
      [1, 1.12, 0.51, -3],
    ),
  ]
}

export const perturbations = [
  'clean',
  'near',
  'far',
  'yaw',
  'sharedYaw',
  'missingCamera',
  'missingEdge',
  'boxOnly',
  'invalidMap',
  'contradiction',
  'mapNear',
  'mapFar',
] as const
export type Perturbation = (typeof perturbations)[number]

export function observe(f: Fixture, mode: Perturbation) {
  const { truth } = f,
    { original, aspect } = truth
  const size = { width: Math.round(aspect * 720), height: 720 }
  const rendered = visibility(
    truth,
    truth.objects.map((o) => o.origin),
    original,
    size.width,
    size.height,
  )
  const camera = lens(original, aspect)
  // Perturb the parallel subjects in opposite directions, preserving the
  // reference facade. A common yaw bias alone leaves parallelism untouched.
  const parallel = (truth.relations ?? []).filter((r) => r.kind === 'parallelTo')
  const objects = truth.objects.map((s, i) => {
    const visible = rendered.objects[i]
    if (!visible.box) throw new Error('No observed pixels for ' + f.name + ' ' + s.kind)
    const actual = meshBounds(original, aspect, s, s.origin)!
    const box = frameBox(actual),
      image = frameBox(visible.box)
    const edges = box.map((v, j) => {
      if (j < 2 ? v <= 0 : v >= 1000) return 'c'
      // The sensor only sees the uncovered edge. Never leak a hidden bound.
      if (visible.visible < visible.area && Math.abs(image[j] - v) > 2) {
        box[j] = image[j]
        return 'h'
      }
      return 'v'
    })
    if (mode === 'missingEdge') {
      box[2] -= Math.round(0.2 * (box[2] - box[0]))
      edges[2] = 'h'
    }
    const ratio = mode === 'near' || mode === 'mapNear' ? 0.9 : mode === 'far' || mode === 'mapFar' ? 1.1 : 1
    const boxOnly = mode === 'boxOnly'
    const marks = projectedAnchors(original, aspect, s, s.origin)
    const landmarks = ['entrance', 'landing', 'shoeLeft', 'wheelFrontLeft', 'topFrontLeft'].flatMap((name) => {
      const q = marks[name]
      if (!q || boxOnly || q.x < 0 || q.x >= 1 || q.y < 0 || q.y >= 1) return []
      if (mode === 'missingEdge' && 1000 * q.y > box[2]) return []
      const k = Math.floor(q.y * size.height) * size.width + Math.floor(q.x * size.width)
      if (rendered.ids[k] !== i + 1 || Math.abs(rendered.depth[k] / q.depth - 1) > 0.025) return []
      return [{ name, xy: [Math.round(q.x * 1000), Math.round(q.y * 1000)], confidence: 95 }]
    })
    const structure = Object.fromEntries(
      Object.entries(s.structure ?? {}).map(([k, v]) => [k, Math.round(v * 100)]),
    )
    const shared = parallel.findIndex((r) => r.a === i + 1)
    const yawError = mode === 'yaw' ? 15 : mode === 'sharedYaw' && shared >= 0 ? (shared % 2 ? -15 : 15) : 0
    return {
      id: i + 1,
      name: s.name + ' ' + (i + 1),
      box,
      edges: edges.join(''),
      landmarks,
      confidence: 100,
      visibility: edges.includes('c') ? 'cropped' : edges.includes('h') ? 'occluded' : 'complete',
      strategy: s.kind === 'terrain' && !boxOnly ? 'hybrid' : 'solid',
      kind: boxOnly ? 'custom' : s.kind,
      parts: boxOnly ? [] : s.parts,
      structure: boxOnly ? {} : structure,
      ridge: s.ridge?.map((v) => Math.round(v * 100)),
      depthCm: Math.round(camera.depthAt(s.origin) * 100 * ratio),
      yaw: Math.round(s.yaw / deg) + yawError,
      axis: 0,
      count: s.count,
      thickness: Math.round((s.footprintRatio ?? s.depth / s.width) * 100),
    }
  })
  const relations = (truth.relations ?? []).map((r) => ({ ...r, confidence: Math.round(r.confidence * 100) }))
  if (mode === 'contradiction' && objects.length > 1)
    relations.push(
      ...[relation(1, 'inFrontOf', 2), relation(2, 'inFrontOf', 1)].map((r) => ({ ...r, confidence: 95 })),
    )
  const pitch = Math.round(camera.elevation),
    roll = Math.round((original.roll ?? 0) / deg)
  const line = original.horizon - (original.focal * Math.tan(pitch * deg)) / Math.cos(roll * deg)
  const text = JSON.stringify({
    horizon: Math.round(line * 1000),
    focal: Math.round(original.focal * 1000),
    ...(mode !== 'missingCamera' && {
      principal: [500, Math.round(original.horizon * 1000)],
      pitch,
      roll,
      focusCm: Math.round(Math.hypot(original.target.y, original.target.z) * 100),
    }),
    headings: [],
    objects,
    relations,
  })
  return { text, size, rendered }
}
