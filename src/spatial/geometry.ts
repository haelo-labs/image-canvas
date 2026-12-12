import {
  Box3,
  BoxGeometry,
  CapsuleGeometry,
  ConeGeometry,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
} from 'three'
import type { Subject } from './model.ts'

// All shapes live in local space until the final fit to the measured photo
// bounds. Every component, including inferred rear surfaces, is solid geometry.
export function sculpt(s: Subject) {
  const shape = new Group()
  const clay = new MeshStandardMaterial({ color: 0xe9e9eb, roughness: 0.88 })
  const stone = new MeshStandardMaterial({ color: 0xbfc0c6, roughness: 0.94 })
  const dark = new MeshStandardMaterial({ color: 0x94959d, roughness: 0.94 })
  const cube = new BoxGeometry()
  const globe = new SphereGeometry(0.5, 24, 16)
  const roof = new CylinderGeometry(0.22, 0.71, 1, 4)
  roof.rotateY(Math.PI / 4)
  function solid(
    g: BufferGeometry,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    material = clay,
  ) {
    const m = new Mesh(g, material)
    m.position.set(x, y, z)
    m.scale.set(w, h, d)
    m.castShadow = m.receiveShadow = true
    shape.add(m)
    return m
  }
  function limb(a: number[], b: number[], r: number, material = clay) {
    const v = new Vector3(...a),
      end = new Vector3(...b)
    const mid = v.clone().lerp(end, 0.5)
    const m = solid(new CapsuleGeometry(r, v.distanceTo(end), 6, 12), mid.x, mid.y, mid.z, 1, 1, 1, material)
    m.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), end.sub(v).normalize())
  }
  const n = s.count
  const articulated = s.joints && ['person', 'walking', 'seated'].includes(s.kind)
  switch (s.kind) {
    case 'walking':
    case 'seated':
    case 'person': {
      if (articulated) {
        const points = s.joints!.map(
          ([x, y, z]) =>
            new Vector3(((x / 100 - 0.5) * s.width) / s.height, y / 100, ((z / 100 - 0.5) * s.depth) / s.height),
        )
        const shoulders = points[1].clone().lerp(points[2], 0.5)
        const hips = points[7].clone().lerp(points[8], 0.5)
        const torso = hips.distanceTo(shoulders)
        if (torso > 0.12 && torso < 0.7) {
          const r = torso * 0.15
          const head = points[0]
          solid(globe, head.x, head.y, head.z, 2.4 * r, 3.05 * r, 2.65 * r)
          limb(shoulders.toArray(), head.toArray(), 0.72 * r)
          const chest = hips.clone().lerp(shoulders, 0.53)
          const body = solid(globe, chest.x, chest.y, chest.z, r * 4.8, torso * 1.35, r * 3.1)
          body.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), shoulders.clone().sub(hips).normalize())
          limb(points[7].toArray(), points[8].toArray(), r * 1.45, stone)
          for (const i of [1, 2]) {
            limb(points[i].toArray(), points[i + 2].toArray(), r * 0.92)
            limb(points[i + 2].toArray(), points[i + 4].toArray(), r * 0.75)
            limb(points[i + 6].toArray(), points[i + 8].toArray(), r * 1.23, stone)
            limb(points[i + 8].toArray(), points[i + 10].toArray(), r * 0.93, stone)
            const foot = points[i + 10]
            solid(globe, foot.x, foot.y - r * 0.5, foot.z + r * 0.43, 1.8 * r, 1.43 * r, 3.1 * r)
          }
          break
        }
      }
      const sit = s.kind === 'seated'
      const hip = sit ? 0.31 : 0.505
      const step = s.kind === 'walking' ? 0.15 : 0.03
      solid(globe, 0, hip + 0.43, 0.013, 0.107, 0.139, 0.12)
      solid(globe, 0, hip + 0.409, 0.068, 0.024, 0.031, 0.024)
      limb([0, hip + 0.32, 0], [0, hip + 0.39, 0], 0.035)
      solid(globe, 0, hip + 0.205, 0, 0.234, 0.318, 0.134)
      solid(globe, 0, hip + 0.095, 0, 0.178, 0.234, 0.129)
      solid(globe, 0, hip, 0, 0.202, 0.147, 0.143, stone)
      for (const sign of [-1, 1]) {
        const shoulder = [0.105 * sign, hip + 0.299, 0]
        const elbow = [0.146 * sign, hip + 0.145, sit ? 0.09 : -step * sign * 0.42]
        const wrist = [0.125 * sign, hip + (sit ? 0.07 : 0.01), sit ? 0.221 : 0.045 - step * sign * 0.75]
        const knee = [0.072 * sign, sit ? 0.289 : 0.289 - step * 0.17, sit ? 0.24 : step * sign * 0.56 + 0.025]
        const ankle = [0.086 * sign, 0.061, sit ? 0.26 : step * sign]
        limb(shoulder, elbow, 0.041)
        limb(elbow, wrist, 0.031)
        solid(globe, wrist[0], wrist[1] - 0.028, wrist[2], 0.044, 0.093, 0.05)
        limb([0.058 * sign, hip, 0], knee, 0.057, stone)
        limb(knee, ankle, 0.043, stone)
        solid(globe, ankle[0], 0.033, ankle[2] + 0.024, 0.083, 0.066, 0.147)
      }
      break
    }
    case 'pagoda':
    case 'building': {
      const pagoda = s.kind === 'pagoda'
      solid(cube, 0, 0.025, 0, 1, 0.05, 1, stone)
      const story = (pagoda ? 0.78 : 0.92) / n
      for (let i = 0; i < n; i++) {
        const y = 0.05 + i * story
        const w = pagoda ? 0.74 - (i / n) * 0.31 : 0.94
        solid(cube, 0, y + story * 0.45, 0, w, story * 0.9, w)
        for (const side of [-1, 1]) {
          for (const u of [-0.31, 0, 0.31]) {
            solid(cube, u * w, y + story * 0.43, side * w * 0.5, w * 0.17, story * 0.51, 0.015, dark)
            solid(cube, side * w * 0.5, y + story * 0.43, u * w, 0.015, story * 0.51, w * 0.17, dark)
          }
          if (pagoda)
            for (const corner of [-1, 1])
              solid(cube, corner * w * 0.5, y + story * 0.46, side * w * 0.5, 0.054, story * 0.92, 0.054, stone)
        }
        solid(cube, 0, y + 0.87 * story, 0, w * 1.1, story * 0.055, w * 1.1, stone)
        if (pagoda) {
          solid(roof, 0, y + 0.99 * story, 0, w * 1.45, story * 0.39, w * 1.45, stone)
          solid(cube, 0, y + 0.79 * story, 0, w * 1.48, 0.012, w * 1.48, dark)
        }
      }
      if (pagoda) {
        solid(new ConeGeometry(0.021, 0.19), 0, 0.926, 0, 1, 1, 1, stone)
        for (let i = 0; i < 7; i++)
          solid(globe, 0, 0.884 + i * 0.016, 0, 0.047 - i * 0.004, 0.014, 0.047 - i * 0.004)
      }
      break
    }
    case 'fence':
      for (let i = 0; i <= 24; i++)
        solid(cube, i / 24 - 0.5, 0.49, 0, i % 6 ? 0.016 : 0.03, i % 6 ? 0.84 : 1, 0.09, stone)
      for (const y of [0.12, 0.87]) solid(cube, 0, y, 0, 1.04, 0.077, 0.14)
      break
    case 'stairs':
      for (let i = 0; i < n; i++)
        solid(cube, 0, (i + 1) / n / 2, -i / n / 2, 1, (i + 1) / n, 1 - i / n, i % 2 ? stone : clay)
      break
    case 'tree':
    case 'conifer':
      solid(new CylinderGeometry(0.025, 0.065, 0.75, 12), 0, 0.375, 0, 1, 1, 1, dark)
      if (s.kind === 'conifer') {
        for (let i = 0; i < 4; i++)
          solid(new ConeGeometry(0.48 - i * 0.08, 0.42, 14), 0, 0.4 + 0.14 * i, 0, 1, 1, 1, i % 2 ? stone : clay)
      } else {
        for (let i = 0; i < 9; i++) {
          const t = i * 2.4
          const r = i < 6 ? 0.24 : 0.105
          solid(
            new IcosahedronGeometry(0.28, 1),
            r * Math.cos(t),
            0.51 + i * 0.036,
            r * Math.sin(t),
            1,
            0.86,
            1,
            i % 3 ? stone : clay,
          )
        }
      }
      break
    case 'terrain': {
      const mountain = new IcosahedronGeometry(0.5, 2)
      const pos = mountain.attributes.position
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i),
          y = pos.getY(i),
          z = pos.getZ(i)
        const height = Math.max(0, y) * (1 + 0.17 * Math.sin(18 * x + 20 * z) + 0.08 * Math.sin(z * 61))
        pos.setXYZ(i, x * (1 - height), height, z * (1 - height))
      }
      mountain.computeVertexNormals()
      solid(mountain, 0, 0, 0, 1, 1, 1, stone)
      break
    }
    case 'vehicle':
      solid(cube, 0, 0.34, 0, 1, 0.34, 1)
      solid(roof, 0, 0.65, -0.06, 0.94, 0.35, 0.72, stone)
      for (const x of [-0.49, 0.49])
        for (const z of [-0.3, 0.3])
          solid(new CylinderGeometry(0.2, 0.2, 0.13, 20), x, 0.2, z, 1, 1, 0.55, dark).rotation.z = Math.PI / 2
      break
    case 'sailboat':
      solid(roof, 0, 0.075, 0, 1, 0.15, 0.4, stone).rotation.z = Math.PI
      solid(cube, 0, 0.56, 0, 0.02, 0.88, 0.02, dark)
      for (const side of [-1, 1])
        solid(new ConeGeometry(0.25, 0.68, 3), side * 0.16, 0.55, 0, 1, 1, 0.2).rotation.z = side * 0.39
      break
    case 'sphere':
      solid(globe, 0, 0.5, 0, 1, 1, 1)
      break
    case 'custom':
      if (!s.parts.length) solid(cube, 0, 0.5, 0, 1, 1, 1)
  }

  for (const {
    shape: kind,
    values: [x, y, z, w, h, d, angle],
  } of s.parts) {
    const geometry =
      kind === 'box'
        ? cube
        : kind === 'sphere'
          ? globe
          : kind === 'roof'
            ? roof
            : kind === 'cone'
              ? new ConeGeometry(0.5, 1, 18)
              : new CylinderGeometry(0.5, 0.5, 1, 18)
    solid(
      geometry,
      x / 100 - 0.5,
      y / 100,
      z / 100 - 0.5,
      w / 100,
      h / 100,
      d / 100,
      kind === 'roof' ? stone : clay,
    ).rotation.z = (angle * Math.PI) / 180
  }

  shape.rotation.y = articulated ? 0 : s.yaw
  const box = new Box3().setFromObject(shape, true)
  const mid = box.getCenter(new Vector3())
  const size = box.getSize(new Vector3())
  shape.position.set(-mid.x, -box.min.y, -mid.z)
  const group = new Group()
  group.add(shape)
  group.scale.set(s.width / size.x, s.height / size.y, s.depth / size.z)
  group.position.copy(s.origin)
  return { group, materials: [clay, stone, dark] }
}
