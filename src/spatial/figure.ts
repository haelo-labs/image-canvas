import { CapsuleGeometry, Matrix4, SphereGeometry, Vector3, type Mesh } from 'three'
import { clamp } from '../canvas/camera.ts'
import type { Components } from './components.ts'
import type { Subject } from './model.ts'

// Keep measured wrists and ankles fixed. Repair implausible arm and leg
// proportions by intersecting the two bone spheres in the observed bend
// plane. A collapsed or contradictory skeleton falls back to the pose preset.
function adjustPose(points: Vector3[], torso: number, shoulders: Vector3) {
  if (torso < 0.15 || torso > 0.65 || shoulders.distanceTo(points[0]) > torso * 0.95) return false
  for (const i of [1, 7]) {
    const width = points[i].distanceTo(points[i + 1])
    if (width < 0.05 * torso || width > 1.6 * torso) return false
  }
  for (const i of [1, 2, 7, 8]) {
    const a = points[i],
      joint = points[i + 2],
      b = points[i + 4]
    const axis = b.clone().sub(a)
    const length = axis.length()
    const unit = torso * (i < 3 ? 0.57 : 0.78)
    if (length > unit * 2.85 || length < unit * 0.09) return false
    const l = clamp(a.distanceTo(joint), unit * 0.65, unit * 1.35)
    const r = clamp(b.distanceTo(joint), unit * 0.65, unit * 1.35)
    if (l === a.distanceTo(joint) && r === b.distanceTo(joint)) continue
    axis.normalize()
    const plane = joint.clone().sub(a)
    plane.addScaledVector(axis, -axis.dot(plane))
    const offset = clamp((l * l - r * r + length * length) / (2 * length), 0, length)
    const bend = Math.sqrt(Math.max(0, l * l - offset * offset))
    if (length > l + r || length < Math.abs(l - r) || plane.lengthSq() < 1e-10) joint.copy(a).lerp(b, 0.5)
    else joint.copy(a).addScaledVector(axis, offset).addScaledVector(plane.normalize(), bend)
  }
  return true
}

function align(mesh: Mesh, up: Vector3, a: Vector3, b: Vector3) {
  const facing = b.clone().sub(a).cross(up)
  if (facing.lengthSq() < 1e-10) mesh.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), up)
  else {
    facing.normalize()
    const across = up.clone().cross(facing)
    mesh.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(across, up, facing))
  }
}

export function figure(s: Subject, kit: Components, globe: () => SphereGeometry) {
  const { clay, stone, segments, solid, anchor } = kit
  function limb(a: number[], b: number[], r: number, material = clay, taper = 0.15) {
    const v = new Vector3(...a),
      end = new Vector3(...b)
    const mid = v.clone().lerp(end, 0.5)
    const length = v.distanceTo(end)
    if (length < 1e-6) return
    const bone = new CapsuleGeometry(r, length, segments(10), segments(24), segments(6))
    const p = bone.attributes.position
    for (let i = 0; i < p.count; i++) {
      const t = Math.max(0, Math.min(1, p.getY(i) / length + 0.5))
      const scale = 1 - taper * t + 0.09 * Math.sin(Math.PI * t) + taper * 0.22 * Math.sin(2 * Math.PI * t)
      p.setXYZ(i, p.getX(i) * scale, p.getY(i), p.getZ(i) * scale)
    }
    bone.computeVertexNormals()
    const m = solid(bone, mid.x, mid.y, mid.z, 1, 1, 1, material)
    m.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), end.sub(v).normalize())
  }
  function headAt(x: number, y: number, z: number, r: number, yaw: number) {
    const detail = new SphereGeometry(0.5, segments(24), segments(16))
    solid(globe(), x, y, z, 2.4 * r, 3.05 * r, 2.65 * r).rotation.y = yaw
    const face = (dx: number, dy: number, dz: number, w: number, h: number, d: number) => {
      solid(
        detail,
        x + (dx * Math.cos(yaw) + dz * Math.sin(yaw)) * r,
        y + dy * r,
        z + (dz * Math.cos(yaw) - dx * Math.sin(yaw)) * r,
        w * r,
        h * r,
        d * r,
      ).rotation.y = yaw
    }
    face(0, -0.36, 0.34, 2, 2.15, 2.24)
    face(0, -0.36, 1.42, 0.39, 0.62, 0.49)
    for (const side of [-1, 1]) face(1.13 * side, -0.12, 0, 0.36, 0.7, 0.47)
  }
  if (s.joints) {
    const points = s.joints.map(
      ([x, y, z]) =>
        new Vector3(((x / 100 - 0.5) * s.width) / s.height, y / 100, ((z / 100 - 0.5) * s.depth) / s.height),
    )
    const shoulders = points[1].clone().lerp(points[2], 0.5)
    const hips = points[7].clone().lerp(points[8], 0.5)
    const torso = hips.distanceTo(shoulders)
    if (adjustPose(points, torso, shoulders)) {
      const r = torso * 0.15
      anchor('pelvis', hips.x, Math.min(points[7].y, points[8].y) - r * 1.45, hips.z)
      anchor('head', points[0].x, points[0].y, points[0].z)
      for (let k = 1; k <= 12; k++) {
        const label = ['shoulder', 'elbow', 'wrist', 'hip', 'knee', 'ankle'][Math.floor((k - 1) / 2)]
        const p = points[k]
        anchor(label + (k % 2 ? 'Left' : 'Right'), p.x, p.y, p.z)
      }
      const head = points[0]
      headAt(head.x, head.y, head.z, r, s.yaw)
      limb(shoulders.toArray(), head.toArray(), 0.72 * r)
      const chest = hips.clone().lerp(shoulders, 0.53)
      const body = solid(globe(), chest.x, chest.y, chest.z, r * 4.8, torso * 1.35, r * 3.1)
      const spine = shoulders.clone().sub(hips).normalize()
      align(body, spine, points[1], points[2])
      limb(points[7].toArray(), points[8].toArray(), r * 1.45, stone, 0)
      limb(points[1].toArray(), points[2].toArray(), r * 0.91, clay, 0)
      const waist = hips.clone().lerp(shoulders, 0.2)
      const belt = solid(globe(), waist.x, waist.y, waist.z, r * 4, torso * 0.74, r * 2.9)
      align(belt, spine, points[7], points[8])
      for (const i of [1, 2]) {
        limb(points[i].toArray(), points[i + 2].toArray(), r * 0.92)
        limb(points[i + 2].toArray(), points[i + 4].toArray(), r * 0.75, clay, 0.32)
        const hand = points[i + 4]
        solid(globe(), hand.x, hand.y - r * 0.38, hand.z, 1.1 * r, 1.95 * r, 1.1 * r)
        limb(points[i + 6].toArray(), points[i + 8].toArray(), r * 1.23, stone)
        limb(points[i + 8].toArray(), points[i + 10].toArray(), r * 0.93, stone, 0.25)
        const foot = points[i + 10]
        anchor(
          i === 1 ? 'shoeLeft' : 'shoeRight',
          foot.x + r * 0.55 * Math.sin(s.yaw),
          foot.y - r * 1.215,
          foot.z + r * 0.55 * Math.cos(s.yaw),
        )
        solid(
          globe(),
          foot.x + r * 0.55 * Math.sin(s.yaw),
          foot.y - r * 0.5,
          foot.z + r * 0.55 * Math.cos(s.yaw),
          1.8 * r,
          1.43 * r,
          3.1 * r,
        ).rotation.y = s.yaw
      }
      const feet = points[11].clone().lerp(points[12], 0.5)
      anchor(
        'feet',
        feet.x + r * 0.55 * Math.sin(s.yaw),
        Math.min(points[11].y, points[12].y) - 1.215 * r,
        feet.z + r * 0.55 * Math.cos(s.yaw),
      )
      return true
    }
  }
  const sit = s.kind === 'seated'
  const hip = sit ? 0.31 : 0.505
  const step = s.kind === 'walking' ? 0.15 : 0.03
  anchor('pelvis', 0, hip - 0.0735, 0)
  anchor('head', 0, hip + 0.43, 0.013)
  anchor('feet', 0, 0, (sit ? 0.26 : 0) + 0.024)
  headAt(0, hip + 0.43, 0.013, 0.045, 0)
  limb([0, hip + 0.32, 0], [0, hip + 0.39, 0], 0.035)
  solid(globe(), 0, hip + 0.205, 0, 0.234, 0.318, 0.134)
  solid(globe(), 0, hip + 0.095, 0, 0.178, 0.234, 0.129)
  solid(globe(), 0, hip, 0, 0.202, 0.147, 0.143, stone)
  for (const sign of [-1, 1]) {
    const shoulder = [0.105 * sign, hip + 0.299, 0]
    const elbow = [0.146 * sign, hip + 0.145, sit ? 0.09 : -step * sign * 0.42]
    const wrist = [0.125 * sign, hip + (sit ? 0.07 : 0.01), sit ? 0.221 : 0.045 - step * sign * 0.75]
    const knee = [0.072 * sign, sit ? 0.289 : 0.289 - step * 0.17, sit ? 0.24 : step * sign * 0.56 + 0.025]
    const ankle = [0.086 * sign, 0.061, sit ? 0.26 : step * sign]
    const side = sign < 0 ? 'Left' : 'Right'
    const joints = { shoulder, elbow, wrist, hip: [0.058 * sign, hip, 0], knee, ankle }
    for (const [name, [x, y, z]] of Object.entries(joints)) anchor(name + side, x, y, z)
    anchor('shoe' + side, ankle[0], 0, ankle[2] + 0.024)
    limb(shoulder, elbow, 0.041)
    limb(elbow, wrist, 0.031, clay, 0.32)
    solid(globe(), wrist[0], wrist[1] - 0.028, wrist[2], 0.044, 0.093, 0.05)
    limb([0.058 * sign, hip, 0], knee, 0.057, stone)
    limb(knee, ankle, 0.043, stone, 0.22)
    solid(globe(), ankle[0], 0.033, ankle[2] + 0.024, 0.083, 0.066, 0.147)
  }
  return false
}
