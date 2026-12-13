import type { Optics } from '../document/optics.ts'
import { calibrate, cameraEvidence } from './calibration.ts'
import {
  bounded,
  kinds,
  maxObjects,
  maxSceneChars,
  observationReader,
  partsOf,
  structureOf,
  type Part,
} from './observations.ts'
import { clipMovement } from './motion.ts'
import { lens, meshBounds, projector, proxy } from './projection.ts'
export { reconstructPrompt, sceneSchema, type Part } from './observations.ts'
import type { DepthField, Observation, Relation, Structure, SurfaceMesh } from './evidence.ts'
import { clamp } from '../canvas/camera.ts'
import type { Rect, Size } from '../document/model.ts'

// Image coordinates use fractions of the original frame. World coordinates
// use Y up. The source eye is at the origin facing toward negative Z, optionally pitched and rolled.
export interface Position {
  x: number
  y: number
  z: number
}
export interface Framing {
  roll?: number
  principalX?: number
  eye: Position
  target: Position
  focal: number
  horizon: number
}
export function sameFraming(a: Framing | null, b: Framing | null) {
  if (!a || !b) return a === b
  const distance = (p: Position, q: Position) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)
  return (
    Math.max(
      distance(a.eye, b.eye),
      distance(a.target, b.target),
      Math.abs(a.focal - b.focal),
      Math.abs(a.horizon - b.horizon),
      Math.abs((a.roll ?? 0) - (b.roll ?? 0)),
      Math.abs((a.principalX ?? 0.5) - (b.principalX ?? 0.5)),
    ) < 1e-6
  )
}

// Stable indices keep selections, meshes and history aligned. A removed
// subject has no position until the deletion is undone.
export type Placements = (Position | null)[]
export interface Camera {
  aspect: number
  focal: number
  horizon: number
}
export interface Subject {
  /** Locally authored shapes use the normal mesh, picking and projection pipeline. */
  buildShape?: (kit: import('./components.ts').Components) => void
  observation?: Observation
  structure?: Structure
  surface?: SurfaceMesh
  name: string
  kind: (typeof kinds)[number]
  box: Rect
  origin: Position
  width: number
  height: number
  depth: number
  yaw: number
  hasFront?: boolean
  footprintRatio?: number
  count: number
  parts: Part[]
  joints?: number[][]
  ridge?: number[]
}
export interface Reconstruction extends Camera {
  /** Initial workbench orbit only. Never used by the photo lens. */
  workspaceDirection?: Position
  silhouettes?: import('./silhouette.ts').Silhouettes
  // Snapshot of the validated measurements, independent of fitted geometry,
  // accepted relationships and subsequent user placements.
  initial?: readonly Subject[]
  observedCamera?: Readonly<ReturnType<typeof cameraEvidence>>
  observedRelations?: readonly Relation[]
  field?: DepthField
  relations?: Relation[]
  original: Framing
  objects: Subject[]
  depthSource: 'layout' | 'map'
}

const invalid = () => new Error('The scene analysis contained no usable 3D objects. Try a clearer view.')
export function reconstruct(text: string, size: Size, optics?: Optics): Reconstruction {
  if (text.length > maxSceneChars) throw invalid()
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw invalid()
  }
  if (!Array.isArray(data?.objects) || data.objects.length > maxObjects) throw invalid()
  const aspect = size.width / size.height
  if (!Number.isFinite(aspect) || aspect <= 0) throw invalid()
  const observedCamera = cameraEvidence(data)
  const original = calibrate(observedCamera, aspect, optics)
  const { focal, horizon } = original
  const camera = lens(original, aspect)
  const reader = observationReader()
  const objects: Subject[] = []
  for (const raw of data.objects) {
    if (
      !kinds.includes(raw?.kind) ||
      typeof raw.name !== 'string' ||
      !raw.name.trim() ||
      !Array.isArray(raw.box) ||
      raw.box.length !== 4 ||
      !raw.box.every(Number.isFinite)
    )
      continue
    const [top, left, bottom, right] = raw.box.map((n: number) => clamp(n / 1000, 0, 1))
    if (bottom - top < 0.004 || right - left < 0.004) continue
    const box = { x: left, y: top, width: right - left, height: bottom - top }
    if (!Number.isFinite(raw.depthCm) || raw.depthCm <= 0) continue
    const distance = clamp(raw.depthCm, 30, 6000) / 100
    const units = distance / focal
    const width = box.width * units * aspect
    const height = box.height * units
    const parts = partsOf(raw.parts)
    const joints =
      Array.isArray(raw.joints) &&
      raw.joints.length === 13 &&
      raw.joints.every(
        (point: unknown) =>
          Array.isArray(point) &&
          point.length === 3 &&
          point.every((v) => Number.isFinite(v) && v >= 0 && v <= 100),
      )
        ? (raw.joints as number[][])
        : undefined
    const axis =
      Number.isInteger(raw.axis) && raw.axis >= 1 && raw.axis <= maxObjects && Array.isArray(data.headings)
        ? data.headings[raw.axis - 1]
        : undefined
    const shared = Number.isFinite(axis) && Math.abs(axis) <= 180
    const angle = shared ? axis : raw.yaw
    const hasFront = Number.isFinite(angle) && Math.abs(angle) <= 180
    const yaw = hasFront ? (angle * Math.PI) / 180 : 0
    const thickness = bounded(raw.thickness, 55, 3, 250) / 100
    const rigid = !['person', 'walking', 'seated', 'terrain', 'tree', 'conifer', 'sphere', 'sailboat'].includes(
      raw.kind,
    )
    const sin = Math.abs(Math.sin(yaw)),
      cos = Math.abs(Math.cos(yaw))
    // Rotate the footprint as a rigid rectangle. Stretching a rotated mesh
    // in camera X and Z separately would change its facing direction.
    const extent = (width * (sin + thickness * cos)) / (cos + thickness * sin)
    const facade = raw.kind === 'building' || raw.kind === 'pagoda'
    const depth = rigid
      ? Math.min(extent, facade ? 80 : distance * 1.6)
      : Math.min(width * thickness, distance * 0.42)
    const ridge =
      raw.kind === 'terrain' &&
      Array.isArray(raw.ridge) &&
      raw.ridge.length === 17 &&
      raw.ridge.every(Number.isFinite)
        ? raw.ridge.map((n: number) => clamp(n / 100, 0, 1))
        : undefined
    const observation = reader.read(raw, raw.box, objects.length)
    if (observation && shared) observation.axis = raw.axis
    objects.push({
      observation,
      structure: structureOf(raw.structure),
      name: raw.name.trim().slice(0, 72),
      kind: raw.kind,
      box,
      width,
      height,
      depth,
      footprintRatio: rigid ? thickness : undefined,
      ridge,
      origin: camera.unproject(left + box.width / 2, bottom, distance),
      yaw,
      hasFront,
      count: Math.round(bounded(raw.count, 1, 1, 12)),
      parts,
      joints,
    })
  }
  if (!objects.length) throw invalid()
  const relations = reader.relations(data.relations)
  return {
    aspect,
    focal,
    horizon,
    original,
    objects,
    initial: objects.slice(),
    observedCamera,
    observedRelations: relations,
    relations,
    depthSource: 'layout',
  }
}

export function projectBox(model: Reconstruction, subject: Subject, p: Position): Rect {
  return meshBounds(model.original, model.aspect, subject, p) ?? { x: 0, y: 0, width: 0, height: 0 }
}

export function constrain(
  model: Reconstruction,
  s: Subject,
  p: Position,
  start = s.origin,
  frame = model.original,
) {
  return clipMovement(s, start, p, frame, model.aspect)
}

type SpatialChange =
  | { action: 'remove'; object: Subject }
  | { action: 'move'; object: Subject; position: Position; target: Rect }

export function changes(model: Reconstruction, positions: Placements) {
  return model.objects.flatMap<SpatialChange>((object, i) => {
    const position = positions[i]
    if (position === null) return [{ action: 'remove', object }]
    const { x, y, z } = position,
      start = object.origin
    if (Math.hypot(x - start.x, y - start.y, z - start.z) < 0.001) return []
    return [{ action: 'move', object, position, target: projectBox(model, object, position) }]
  })
}

export function frameBox(box: Rect) {
  return [box.y, box.x, box.y + box.height, box.x + box.width].map((v) => Math.round(clamp(v, 0, 1) * 1000))
}

// Same off-axis perspective as the locked Three.js camera. Coordinates grow
// rightward and downward in the final picture. Keep cropped points unclamped.
export function shotProjection(frame: Framing, aspect: number) {
  const shot = projector(frame, aspect)
  function bounds(s: Subject, p: Position) {
    const r = shot.bounds(proxy(s), p)
    if (!r || r.x >= 1 || r.y >= 1 || r.x + r.width <= 0 || r.y + r.height <= 0) return
    return frameBox(r)
  }
  return { ...shot, bounds }
}
