import type { Position } from './model.ts'
import type { Rect } from '../document/model.ts'

// All internal measurements are metres, radians, or fractions of the original
// frame (x right, y down). Only the wire representation uses integers.
export const relationKinds = [
  'restsOn',
  'seatedOn',
  'attachedTo',
  'meetsEdge',
  'sharesCenterline',
  'parallelTo',
  'perpendicularTo',
  'alignedWith',
  'inFrontOf',
  'behind',
  'inside',
  'openingFor',
  'connectedTo',
] as const
export interface Relation {
  a: number
  b: number // 0 is an explicitly observed common ground
  kind: (typeof relationKinds)[number]
  anchorA?: string
  anchorB?: string
  confidence: number
}
export interface Landmark {
  name: string
  x: number
  y: number
  end?: { x: number; y: number }
  confidence: number
  inferred: boolean
}
export type Edge = 'visible' | 'cropped' | 'hidden'
export interface Observation {
  id: number
  group?: number
  axis?: number
  details?: { name: string; box: Rect; text?: string }[]
  role?: string
  strategy: 'solid' | 'surface' | 'hybrid'
  confidence: number
  visibility: 'complete' | 'occluded' | 'cropped' | 'inferred'
  edges: Edge[] // top, left, bottom, right
  landmarks: Landmark[]
}
export interface Structure {
  spire?: number
  overhang?: number
  pitch?: number
  taper?: number
  stories?: number[]
  bays?: number
  opening?: number
  openingWidth?: number
  thickness?: number
  wheelbase?: number
  cabin?: number
  seat?: number
  curvature?: number
}
export interface SurfaceMesh {
  xyz: Float32Array // relative to subject origin in world axes
  indices: Uint32Array
}
export interface DepthField {
  width: number
  height: number
  values: Float32Array // optical axis metres, 0 invalid
  confidence: Float32Array // 0..1
  owners: Uint8Array // object array index + 1, 0 unknown
}
export interface Support {
  name: string
  center: Position // relative to subject origin
  width: number
  depth: number
  yaw: number
}
export interface GeometryFeatures {
  anchors: Record<string, Position> // relative to origin, world axes
  supports: Support[]
}
