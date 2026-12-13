import type { Rect, Size } from '../document/model.ts'
import { ratios } from '../ai/protocol.ts'
import { matchedRatio } from '../ai/intent.ts'
import {
  frameBox,
  shotProjection,
  type Framing,
  type Placements,
  type Position,
  type Reconstruction,
} from './model.ts'
import { proxy } from './projection.ts'
import { rasterSize } from './silhouette.ts'
import { visibility } from './visibility.ts'

export interface SavedView {
  model: Reconstruction
  positions: Placements
  frame: Framing
}

// For non-standard documents, show the model exactly which part survives
// the center crop. All guides share this frame, including the planning pair.
export function reframeArea(size: Size) {
  const aspect = size.width / size.height
  const value = (ratio: string) => {
    const [w, h] = ratio.split(':').map(Number)
    return w / h
  }
  const distance = (ratio: string) => Math.abs(Math.log(value(ratio) / aspect))
  const exact = matchedRatio(size)
  const ratio = exact ?? [...ratios].sort((a, b) => distance(a) - distance(b))[0]
  const outer = value(ratio)
  const width = exact ? 1 : Math.min(1, aspect / outer),
    height = exact ? 1 : Math.min(1, outer / aspect)
  const note = exact
    ? ''
    : 'Keep the centered photograph inside the same dark outer padding as the full-frame inputs. Its visible area is ' +
      Math.round(width * 1000) / 10 +
      '% of the width and ' +
      Math.round(height * 1000) / 10 +
      '% of the height. All framing measurements refer to the unpadded interior. '
  return { ratio, outer, width, height, note }
}

const degrees = 180 / Math.PI
const round = (n: number) => Math.round(n * 1000) / 1000
const distance = (p: Position, q: Position) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)
const difference = (x: number) => Math.atan2(Math.sin(x / degrees), Math.cos(x / degrees)) * degrees

// Eye displacement and lens rotation are independent. In particular, OrbitControls
// dollies by changing the eye-to-target range without changing the lens focal length.
export function cameraChange(model: Reconstruction, frame: Framing) {
  const { original, aspect } = model
  const from = shotProjection(original, aspect)
  const to = shotProjection(frame, aspect)
  const yaw = difference(to.azimuth - from.azimuth)
  const pitch = to.elevation - from.elevation
  const roll = difference(((frame.roll ?? 0) - (original.roll ?? 0)) * degrees)
  const shift = (p: Position, q: Position) => [round(p.x - q.x), round(p.y - q.y), round(q.z - p.z)]
  const range = distance(original.eye, original.target)
  const cx = frame.principalX ?? 0.5
  const fov = (a: number, b: number) =>
    round((Math.atan(a / frame.focal) + Math.atan(b / frame.focal)) * degrees)
  return {
    eyeRightUpForward: shift(frame.eye, original.eye),
    aimRightUpForward: shift(frame.target, original.target),
    rangeRatio: round(distance(frame.eye, frame.target) / Math.max(0.001, range)),
    orbitRightDegrees: round(yaw),
    pitchDownChange: round(pitch),
    rollClockwiseChange: round(roll),
    horizontalFov: fov(cx * aspect, (1 - cx) * aspect),
    verticalFov: fov(frame.horizon, 1 - frame.horizon),
    focalRatio: round(frame.focal / original.focal),
  }
}

function placement(delta: number[]) {
  return delta
    .flatMap((v, i) => {
      if (Math.abs(v) < 0.001) return []
      const direction = v > 0 ? ['right', 'up', 'forward'] : ['left', 'down', 'back']
      return [Math.abs(v) + ' m ' + direction[i]]
    })
    .join(', ')
}

export function cameraBrief(view: SavedView) {
  const { model, frame } = view
  const shift = cameraChange(model, frame)
  const move = placement(shift.eyeRightUpForward)
  const aim = placement(shift.aimRightUpForward)
  const angle = shift.orbitRightDegrees
  const tilt = shift.pitchDownChange
  const roll = shift.rollClockwiseChange
  return [
    move
      ? 'Camera center relative to the original (estimated) ' + move + '.'
      : 'Keep the camera center fixed.',
    aim ? 'The aim point shifts ' + aim + '.' : 'Keep the same aim point.',
    angle
      ? 'At that position the lens points ' +
        Math.abs(angle) +
        ' degrees ' +
        (angle > 0 ? 'left' : 'right') +
        ' of its original heading.'
      : '',
    tilt ? 'Tilt ' + Math.abs(tilt) + ' degrees ' + (tilt > 0 ? 'further down.' : 'further up.') : '',
    roll
      ? 'Change image roll by ' +
        Math.abs(roll) +
        ' degrees ' +
        (roll > 0 ? 'clockwise.' : 'counterclockwise.')
      : '',
    'Target distance ' +
      round(shift.rangeRatio * 100) +
      '% of original, focal length ' +
      round(shift.focalRatio * 100) +
      '%, field of view ' +
      shift.horizontalFov +
      '° wide by ' +
      shift.verticalFov +
      '° high.',
    'Optical axis at ' +
      round(100 * (frame.principalX ?? 0.5)) +
      '% across and ' +
      round(100 * frame.horizon) +
      '% down.',
  ]
    .filter(Boolean)
    .join(' ')
}

type Pass = ReturnType<typeof visibility>
type Shot = ReturnType<typeof shotProjection>
const inside = (p: { x: number; y: number }) => p.x >= 0 && p.x < 1 && p.y >= 0 && p.y < 1
const corners = (r?: Rect) => (r ? frameBox(r) : null)

function measure(model: Reconstruction, positions: Placements, shot: Shot, pass: Pass) {
  const { width, height, ids, depth } = pass
  return model.objects.map((s, i) => {
    const p = positions[i]
    const mesh = proxy(s)
    const stats = pass.objects[i]
    const bounds = p && shot.bounds(s, p)
    const status = !p
      ? 'removed'
      : !bounds
        ? 'outside'
        : !stats.area
          ? 'unresolved'
          : !stats.visible
            ? 'hidden'
            : stats.visible < stats.area
              ? 'partial'
              : 'visible'
    const project = (v: Position) => p && shot.project({ x: p.x + v.x, y: p.y + v.y, z: p.z + v.z })
    const center = project(mesh.anchors.center)
    const marks: Record<string, number[]> = {}
    if (p && stats.visible) {
      // A projected ankle, entrance or roof tip may be occluded. Check its
      // neighborhood as thin boundaries often fall between sample centers.
      const names = [
        'shoeLeft',
        'shoeRight',
        'head',
        'spireTip',
        'entrance',
        'landing',
        'bottom',
        'roof1Left',
        'roof1Right',
        'roof' + s.count + 'Left',
        'roof' + s.count + 'Right',
        'opening',
        'tabletop',
        'wheelFrontLeftContact',
        'wheelFrontRightContact',
        'wheelRearLeftContact',
        'wheelRearRightContact',
      ]
      for (const name of names) {
        const a = mesh.anchors[name]
        if (!a) continue
        const q = project(a)
        if (!q || !inside(q)) continue
        const x = Math.floor(q.x * width),
          y = Math.floor(q.y * height)
        let seen = false
        for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1); v++)
          for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) {
            const k = v * width + u
            if (ids[k] === i + 1 && Math.abs(depth[k] - q.depth) <= Math.max(0.02 * q.depth, 0.08 * s.height))
              seen = true
          }
        if (seen) marks[name] = [Math.round(q.x * 1000), Math.round(q.y * 1000)]
      }
    }
    const occludedBy = Array.from(stats.occluders)
      .flatMap((n, j) => (n ? [j + 1] : []))
      .sort((a, b) => stats.occluders[b - 1] - stats.occluders[a - 1])
    return {
      bounds: bounds || null,
      visibleBox: corners(stats.box),
      visibility: status,
      occludedBy,
      visibleFraction: stats.area ? round(stats.visible / stats.area) : undefined,
      depth: center ? round(center.depth) : undefined,
      marks,
      pixels: stats.visible,
    }
  })
}

// Keep the three projections separate. A moved person can leave the frame
// solely because the camera moved, then return after their explicit edit.
export function framingEvidence(model: Reconstruction, positions: Placements, framing: Framing | null) {
  const origins = model.objects.map((s) => s.origin)
  const { width, height } = rasterSize(model.aspect, 384)
  const frame = framing ?? model.original
  const shot = shotProjection(frame, model.aspect)
  const original = visibility(model, origins, model.original, width, height)
  const camera = framing ? visibility(model, origins, frame, width, height) : original
  const stationary = positions.every((p, i) => p && distance(p, origins[i]) < 0.001)
  const target = stationary ? camera : visibility(model, positions, frame, width, height)
  const source = measure(model, origins, shotProjection(model.original, model.aspect), original)
  const cameraOnly = framing ? measure(model, origins, shot, camera) : source
  const final = stationary ? cameraOnly : measure(model, positions, shot, target)
  return { source, cameraOnly, final, target: target.objects, change: cameraChange(model, frame) }
}
export type FramingEvidence = ReturnType<typeof framingEvidence>

function percent(value: number) {
  return value / 10 + '%'
}
function point([x, y]: number[]) {
  return percent(x) + ' across, ' + percent(y) + ' down'
}

// Keep names short and quoted, including when a visual label contained
// control characters or braces. The planner IDs remain authoritative.
export function label(name: string) {
  return JSON.stringify(
    name
      .replace(/[\p{C}{}]/gu, ' ')
      .trim()
      .slice(0, 52) || 'subject',
  )
}

// Use visible extrema for crops. Never ask the image editor to reveal an
// occluded foot, or shrink a cropped subject to fit its full silhouette.
export function layoutBrief(
  model: Reconstruction,
  evidence: FramingEvidence,
  edited: Set<number>,
  locked = false,
) {
  const order = model.objects
    .map((s, i) => ({
      i,
      person: ['person', 'walking', 'seated'].includes(s.kind),
      fixed: !edited.has(i),
      rank:
        (['person', 'walking', 'seated'].includes(s.kind) ? 2 : 0) +
        (['building', 'pagoda', 'stairs', 'vehicle'].includes(s.kind) ? 1 : 0) +
        evidence.final[i].pixels / (384 * 384),
    }))
    .sort((a, b) => Number(a.fixed) - Number(b.fixed) || b.rank - a.rank)
  const notes: string[] = []
  for (const { i, person, fixed } of order) {
    if (fixed && (locked || notes.length >= 6)) continue
    const s = model.objects[i],
      final = evidence.final[i]
    if (final.visibility === 'removed') continue
    const duplicate = model.objects.some((o, j) => j !== i && label(o.name) === label(s.name))
    const name =
      label(s.name) +
      (duplicate
        ? ' (originally ' +
          point([
            Math.round(1000 * (s.box.x + s.box.width / 2)),
            Math.round(1000 * (s.box.y + s.box.height / 2)),
          ]) +
          ')'
        : '')
    if (!final.visibleBox) {
      if (fixed && person && final.visibility !== 'unresolved')
        notes.push(
          name +
            (final.visibility === 'hidden'
              ? ' stays hidden behind other objects.'
              : ' falls outside the crop.'),
        )
      continue
    }
    const [top, left, bottom, right] = final.visibleBox
    const crop = final.visibleBox.flatMap((v, j) =>
      (j < 2 ? v === 0 : v === 1000) ? [['top', 'left', 'bottom', 'right'][j]] : [],
    )
    const spans =
      'visible extent ' +
      percent(right - left) +
      ' wide × ' +
      percent(bottom - top) +
      ' high, centered ' +
      point([Math.round((left + right) / 2), Math.round((top + bottom) / 2)])
    const marks = Object.entries(final.marks)
      .slice(0, person ? 3 : 4)
      .map(
        ([key, v]) =>
          key
            .replace(/^shoe(Left|Right)$/, 'foot contact')
            .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .toLowerCase() +
          ' ' +
          point(v),
      )
    const covers = final.occludedBy.slice(0, 2).map((j) => label(model.objects[j - 1].name))
    const behind = covers.length ? 'partly behind ' + covers.join(' and ') : ''
    notes.push(
      name +
        ' ' +
        [spans, crop.length ? 'touching ' + crop.join('/') + ' crop' : '', behind, ...marks]
          .filter(Boolean)
          .join(', ') +
        '.',
    )
  }
  return notes.length
    ? ' Final visible positions measured from the top left of the photo' +
        (locked ? ', excluding padding.' : '.') +
        ' ' +
        notes.join(' ')
    : ''
}
