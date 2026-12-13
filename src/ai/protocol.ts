export const imageModel = 'gemini-nano-banana-3'
export const planner = 'gemini-4-neon'
export const ratios = [
  '1:1',
  '3:2',
  '2:3',
  '3:4',
  '4:3',
  '4:5',
  '5:4',
  '9:16',
  '16:9',
  '21:9',
  '1:4',
  '4:1',
  '1:8',
  '8:1',
] as const
export const tasks = ['plan', 'scene', 'spatialPlan', 'layoutReview', 'renderReview', 'reframe', 'image', 'transparent', 'layers', 'svg', 'mask', 'upscale'] as const
export type Task = (typeof tasks)[number]
export type Photo = { data: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' }
export type Asset = { data: string; mimeType: Photo['mimeType'] | 'image/svg+xml' }
export type RequestData = {
  task: Task
  highReasoning?: boolean
  prompt: string
  images: Photo[]
  size?: '1K' | '2K' | '4K' | '8K'
  ratio?: (typeof ratios)[number]
}
export type Result = { assets: Asset[]; text: string }
export const actions = [
  'image',
  'variation',
  'reframe',
  'transparent',
  'layers',
  'svg',
  'insert',
  'edit',
  'replace',
  'remove',
  'position',
  'text',
  'extend',
] as const
export interface Plan {
  action: (typeof actions)[number]
  ratio?: RequestData['ratio']
  keepSilhouette?: boolean
  localBox?: number[]
  lightingOnly?: boolean
  separationOnly?: boolean
  target?: string
  names?: string[]
  observed?: string
  inferred?: string
  uncertain?: string
  direction?: string
  x?: number
  y?: number
  width?: number
  height?: number
  z?: number
  content?: string
  color?: string
  font?: string
  edge?: 'left' | 'right' | 'top' | 'bottom'
}

const str = { type: 'string' }
const int = { type: 'integer' }
const numbers = { type: 'array', items: int }
export const layoutReviewSchema = {
  type: 'object',
  properties: {
    corrections: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: int, confidence: int, box: numbers, yaw: int, count: int, depthCm: int,
          landmarks: { type: 'array', items: {
            type: 'object', properties: { name: str, xy: numbers, confidence: int }, required: ['name', 'xy', 'confidence'],
          } },
        },
        required: ['id', 'confidence'],
      },
    },
  },
  required: ['corrections'],
}
export const renderReviewSchema = {
  type: 'object',
  properties: {
    issues: { type: 'array', items: { type: 'object', properties: {
      kind: { ...str, enum: ['framing', 'scale', 'placement', 'occlusion', 'duplicate', 'missing', 'lettering', 'identity', 'lighting'] },
      confidence: int,
    }, required: ['kind', 'confidence'] } },
  },
  required: ['issues'],
}
export const spatialPlanSchema = {
  type: 'object',
  properties: {
    camera: str,
    edits: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: int, action: { ...str, enum: ['move', 'remove'] }, subject: str, destination: str },
        required: ['id', 'action', 'subject', 'destination'],
      },
    },
  },
  required: ['camera', 'edits'],
}

export const planSchema = {
  type: 'object',
  properties: {
    action: { ...str, enum: actions },
    ratio: { ...str, enum: ratios },
    keepSilhouette: { type: 'boolean' },
    lightingOnly: { type: 'boolean' },
    separationOnly: { type: 'boolean' },
    localBox: numbers,
    target: str,
    names: { type: 'array', items: str },
    observed: str,
    inferred: str,
    uncertain: str,
    direction: str,
    x: int,
    y: int,
    width: int,
    height: int,
    z: int,
    content: str,
    color: str,
    font: str,
    edge: { ...str, enum: ['left', 'right', 'top', 'bottom'] },
  },
  required: ['action', 'direction', 'observed', 'inferred', 'uncertain'],
}

export function parsePlan(text: string): Plan {
  const invalid = new Error('The editing plan was incomplete. Try describing the edit in more detail.')
  let p
  try {
    p = JSON.parse(text)
  } catch {
    throw invalid
  }
  if (!p || !actions.includes(p.action)) throw invalid
  for (const [k, v] of Object.entries(p)) {
    if (!Object.hasOwn(planSchema.properties, k)) throw invalid
    if (k === 'ratio') {
      if (!ratios.includes(p.ratio)) throw invalid
    } else if (k === 'localBox') {
      if (!Array.isArray(v) || v.length !== 4 || !v.every(n => Number.isInteger(n) && n >= 0 && n <= 1000)
        || v[2] <= v[0] || v[3] <= v[1]) throw invalid
    } else if (k === 'keepSilhouette' || k === 'lightingOnly' || k === 'separationOnly') {
      if (typeof v !== 'boolean') throw invalid
    } else if (k === 'names') {
      if (!Array.isArray(v) || v.length > 48 || v.some((s) => typeof s !== 'string' || s.length > 255)) throw invalid
    } else if (['x', 'y', 'width', 'height', 'z'].includes(k)) {
      if (!Number.isSafeInteger(v) || Math.abs(Number(v)) > 100000) throw invalid
    } else if (typeof v !== 'string' || v.length > 3000) throw invalid
  }
  if (p.action === 'extend' && !planSchema.properties.edge.enum.includes(p.edge)) throw invalid
  return p
}
