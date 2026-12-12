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
  TorusGeometry,
  Vector3,
  type BufferGeometry,
} from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { frontDepth, type Subject } from './model.ts'

// Closed, four-sided roof with a concave pitch and raised corners.
function hipRoof(flare: number, resolution: number) {
  const roof = new BoxGeometry(1, 1, 1, 12 * resolution, 8 * resolution, 12 * resolution)
  const p = roof.attributes.position
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      z = p.getZ(i),
      t = p.getY(i) + 0.5
    const corner = (4 * x * z) ** 2
    const width = 1 - t * 0.72
    const ribs = Math.cos(24 * Math.PI * (Math.abs(x) > Math.abs(z) ? z : x))
    const y = t - 0.5 + flare * (0.32 * corner * (1 - t) - Math.sin(Math.PI * t) * (0.18 + ribs * 0.014))
    p.setXYZ(i, x * width, y, z * width)
  }
  roof.computeVertexNormals()
  return roof
}

function mountain(resolution: number, ridge?: number[]) {
  // Keep the measured outline along the crest. The hidden slopes taper
  // toward a common base so orbiting behind still shows a solid landform.
  const terrain = new BoxGeometry(1, 1, 1, 2 * Math.round(32 * resolution), 1, 2 * Math.round(13 * resolution))
  const p = terrain.attributes.position
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      z = p.getZ(i)
    const u = (x + 0.5) * ((ridge?.length ?? 1) - 1)
    const f = u - Math.floor(u)
    const height = ridge
      ? ridge[Math.floor(u)] * (1 - f) + ridge[Math.ceil(u)] * f
      : 0.9 - 1.6 * x * x + 0.096 * Math.sin(16 * x) + 0.045 * Math.cos(39 * x)
    const slope = Math.pow(Math.max(0, 1 - 2 * Math.abs(z)), 1.28) * (1 - (2 * x) ** 8)
    const ridges =
      0.1 * Math.sin(x * 49 + z * 12) +
      0.05 * Math.cos(z * 25 - x * 33) +
      0.028 * Math.cos(x * 104 + z * 38) * Math.sin(31 * z)
    p.setY(i, p.getY(i) < 0 ? 0 : 0.015 + height * slope * (1 + ridges * Math.abs(z) * 2))
  }
  terrain.computeVertexNormals()
  return terrain
}

function boughs(radius: number, resolution: number) {
  const cone = new ConeGeometry(radius, 0.38, 34 * resolution, 7 * resolution)
  const p = cone.attributes.position
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i),
      z = p.getZ(i)
    const t = Math.atan2(z, x)
    const r = Math.hypot(x, z) / radius
    const scale =
      0.82 + 0.18 * r + 0.09 * Math.sin(9 * t) + 0.055 * Math.cos(5 * t) + 0.042 * r * Math.cos(21 * t + r * 6)
    p.setXYZ(i, x * scale, p.getY(i) + r * r * 0.03 * Math.sin(7 * t), z * scale)
  }
  cone.computeVertexNormals()
  return cone
}

// All shapes live in local space until the final fit to the measured photo
// bounds. Every component, including inferred rear surfaces, is solid geometry.
export function sculpt(s: Subject, resolution = 1) {
  const shape = new Group()
  const clay = new MeshStandardMaterial({ color: 0xe9e9eb, roughness: 0.88 })
  const stone = new MeshStandardMaterial({ color: 0xbfc0c6, roughness: 0.94 })
  const dark = new MeshStandardMaterial({ color: 0x94959d, roughness: 0.94 })
  const segments = (count: number) => Math.round(count * resolution)
  const bevel = Math.round((3 * resolution - 1) / 2)
  const cube = new RoundedBoxGeometry(1, 1, 1, bevel, 0.035)
  let sphere: SphereGeometry | undefined
  const globe = () => (sphere ??= new SphereGeometry(0.5, segments(56), segments(36)))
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
  function limb(a: number[], b: number[], r: number, material = clay, taper = 0.15) {
    const v = new Vector3(...a),
      end = new Vector3(...b)
    const mid = v.clone().lerp(end, 0.5)
    const length = v.distanceTo(end)
    if (length < 1e-6) return
    const bone = new CapsuleGeometry(r, length, segments(14), segments(32), segments(8))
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
          headAt(head.x, head.y, head.z, r, s.yaw)
          limb(shoulders.toArray(), head.toArray(), 0.72 * r)
          const chest = hips.clone().lerp(shoulders, 0.53)
          const body = solid(globe(), chest.x, chest.y, chest.z, r * 4.8, torso * 1.35, r * 3.1)
          body.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), shoulders.clone().sub(hips).normalize())
          limb(points[7].toArray(), points[8].toArray(), r * 1.45, stone, 0)
          limb(points[1].toArray(), points[2].toArray(), r * 0.91, clay, 0)
          solid(globe(), hips.x, hips.y + 0.2 * torso, hips.z, r * 4, torso * 0.74, r * 2.9)
          for (const i of [1, 2]) {
            limb(points[i].toArray(), points[i + 2].toArray(), r * 0.92)
            limb(points[i + 2].toArray(), points[i + 4].toArray(), r * 0.75, clay, 0.32)
            const hand = points[i + 4]
            solid(globe(), hand.x, hand.y - r * 0.38, hand.z, 1.1 * r, 1.95 * r, 1.1 * r)
            limb(points[i + 6].toArray(), points[i + 8].toArray(), r * 1.23, stone)
            limb(points[i + 8].toArray(), points[i + 10].toArray(), r * 0.93, stone, 0.25)
            const foot = points[i + 10]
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
          break
        }
      }
      const sit = s.kind === 'seated'
      const hip = sit ? 0.31 : 0.505
      const step = s.kind === 'walking' ? 0.15 : 0.03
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
        limb(shoulder, elbow, 0.041)
        limb(elbow, wrist, 0.031, clay, 0.32)
        solid(globe(), wrist[0], wrist[1] - 0.028, wrist[2], 0.044, 0.093, 0.05)
        limb([0.058 * sign, hip, 0], knee, 0.057, stone)
        limb(knee, ankle, 0.043, stone, 0.22)
        solid(globe(), ankle[0], 0.033, ankle[2] + 0.024, 0.083, 0.066, 0.147)
      }
      break
    }
    case 'pagoda':
    case 'building': {
      const pagoda = s.kind === 'pagoda'
      const roof = pagoda ? hipRoof(1, resolution) : null
      const pane = new BoxGeometry(1, 1, 1, segments(1), segments(1), segments(1))
      solid(cube, 0, 0.025, 0, 1, 0.05, 1, stone)
      const story = (pagoda ? 0.78 : 0.92) / n
      for (let i = 0; i < n; i++) {
        const y = 0.05 + i * story
        const w = pagoda ? 0.74 - (i / n) * 0.31 : 0.94
        solid(cube, 0, y + story * 0.45, 0, w, story * 0.9, w)
        for (const side of [-1, 1]) {
          for (const u of [-0.31, 0, 0.31]) {
            const door = i === 0 && u === 0
            const opening = (
              horizontal: number,
              vertical: number,
              width: number,
              height: number,
              offset: number,
              material: MeshStandardMaterial,
            ) => {
              const edge = side * (w * 0.5 + offset)
              solid(pane, horizontal * w, y + vertical * story, edge, width * w, height * story, 0.015, material)
              solid(pane, edge, y + vertical * story, horizontal * w, 0.015, height * story, width * w, material)
            }
            opening(u, door ? 0.34 : 0.43, 0.194, door ? 0.68 : 0.53, 0, dark)
            opening(u, door ? 0.34 : 0.43, 0.011, door ? 0.68 : 0.53, 0.007, stone)
            opening(u, 0.55, 0.194, 0.022, 0.008, stone)
            opening(u, door ? 0.02 : 0.16, 0.22, 0.04, 0.014, clay)
          }
          if (pagoda)
            for (const corner of [-1, 1])
              solid(cube, corner * w * 0.5, y + story * 0.46, side * w * 0.5, 0.054, story * 0.92, 0.054, stone)
        }
        solid(cube, 0, y + 0.87 * story, 0, w * 1.1, story * 0.055, w * 1.1, stone)
        if (roof) {
          solid(roof, 0, y + 0.99 * story, 0, w * 1.45, story * 0.39, w * 1.45, stone)
          solid(roof, 0, y + 0.96 * story, 0, w * 1.41, story * 0.39, w * 1.41, dark)
          solid(cube, 0, y + 0.1 * story, 0, w * 1.32, story * 0.055, w * 1.32, stone)
          for (const side of [-1, 1]) {
            solid(cube, 0, y + 0.29 * story, side * w * 0.62, 1.27 * w, 0.033 * story, 0.022)
            solid(cube, side * w * 0.62, y + 0.29 * story, 0, 0.022, 0.033 * story, 1.27 * w)
            for (let j = -4; j <= 4; j++) {
              solid(pane, j * 0.15 * w, y + story * 0.2, side * w * 0.62, 0.012, story * 0.18, 0.012, stone)
              solid(pane, side * w * 0.62, y + story * 0.2, j * 0.15 * w, 0.012, story * 0.18, 0.012, stone)
            }
          }
        }
      }
      if (pagoda) {
        solid(new ConeGeometry(0.021, 0.19, segments(32), segments(1)), 0, 0.926, 0, 1, 1, 1, stone)
        const finial = new TorusGeometry(0.39, 0.11, segments(26), segments(64))
        for (let i = 0; i < 7; i++) {
          const w = 0.054 - i * 0.004
          solid(finial, 0, 0.884 + i * 0.016, 0, w, w, 0.045).rotation.x = Math.PI / 2
        }
      }
      break
    }
    case 'fence':
      for (let i = 0; i <= 24; i++) {
        solid(cube, i / 24 - 0.5, 0.49, 0, i % 6 ? 0.016 : 0.03, i % 6 ? 0.84 : 1, 0.09, stone)
        if (i % 6 === 0) solid(cube, i / 24 - 0.5, 0.99, 0, 0.04, 0.06, 0.19)
      }
      for (const y of [0.12, 0.87]) solid(cube, 0, y, 0, 1.04, 0.077, 0.14)
      break
    case 'stairs':
      for (let i = 0; i < n; i++) {
        solid(cube, 0, (i + 1) / n / 2, -i / n / 2, 1, (i + 1) / n, 1 - i / n, i % 2 ? stone : clay)
        solid(cube, 0, (i + 0.95) / n, 0.5 - (i + 0.46) / n, 1.014, 0.13 / n, 1.09 / n)
      }
      break
    case 'tree':
    case 'conifer':
      solid(new CylinderGeometry(0.025, 0.065, 0.75, segments(12), segments(1)), 0, 0.375, 0, 1, 1, 1, dark)
      if (s.kind === 'conifer') {
        for (let i = 0; i < 6; i++)
          solid(
            boughs(0.48 - i * 0.065, resolution),
            0,
            0.34 + 0.105 * i,
            0,
            1,
            1,
            1,
            i % 2 ? stone : clay,
          ).rotation.y = i * 1.7
      } else {
        for (let i = 0; i < 9; i++) {
          const t = i * 2.4
          const r = i < 6 ? 0.24 : 0.105
          solid(
            new IcosahedronGeometry(0.28, segments(5) - 1),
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
    case 'terrain':
      solid(mountain(resolution, s.ridge), 0, 0, 0, 1, 1, 1, stone)
      break
    case 'vehicle': {
      solid(cube, 0, 0.34, 0, 1, 0.34, 1)
      const cab = new RoundedBoxGeometry(1, 1, 1, segments(3), 0.12)
      solid(cab, 0, 0.64, -0.06, 0.87, 0.35, 0.61, dark)
      solid(cab, 0, 0.8, -0.06, 0.88, 0.07, 0.59)
      const wheel = new CylinderGeometry(0.2, 0.2, 0.13, segments(64), segments(3))
      for (const sign of [-1, 1]) {
        solid(cube, sign * 0.43, 0.65, -0.06, 0.03, 0.3, 0.034)
        solid(cube, sign * 0.32, 0.39, 0.5, 0.19, 0.11, 0.02, stone)
        for (const z of [-0.3, 0.3]) {
          solid(wheel, sign * 0.49, 0.2, z, 1, 1, 0.55, dark).rotation.z = Math.PI / 2
          solid(wheel, sign * 0.55, 0.2, z, 0.6, 0.16, 0.33, stone).rotation.z = Math.PI / 2
        }
      }
      break
    }
    case 'sailboat':
      solid(hipRoof(0, resolution), 0, 0.075, 0, 1, 0.15, 0.4, stone).rotation.z = Math.PI
      solid(cube, 0, 0.56, 0, 0.02, 0.88, 0.02, dark)
      for (const side of [-1, 1]) {
        const sail = new BoxGeometry(1, 1, 1, segments(18), segments(16), 1)
        const p = sail.attributes.position
        for (let i = 0; i < p.count; i++) {
          const u = p.getX(i) + 0.5,
            v = 0.5 - p.getY(i)
          p.setX(i, side * (0.02 + u * (0.01 + 0.39 * v)))
          p.setZ(i, p.getZ(i) * 0.012 + Math.sin(u * Math.PI) * v * 0.11)
        }
        // Keep outward normals on the mirrored sail.
        if (side < 0) sail.scale(1, 1, -1)
        sail.computeVertexNormals()
        solid(sail, 0, 0.59, 0, 1, side < 0 ? 0.73 : 0.59, 1)
      }
      break
    case 'sphere':
      solid(globe(), 0, 0.5, 0, 1, 1, 1)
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
          ? globe()
          : kind === 'roof'
            ? hipRoof(0, resolution)
            : kind === 'cone'
              ? new ConeGeometry(0.5, 1, segments(48), segments(4))
              : new CylinderGeometry(0.5, 0.5, 1, segments(48), segments(4))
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

  // Batch repeated rigid parts (windows, rails, steps) per material. The
  // subject remains a single pick target and moves as a unit.
  if (shape.children.length > 24) {
    for (const material of [clay, stone, dark]) {
      const tiles = shape.children.filter(
        (m): m is Mesh => m instanceof Mesh && m.material === material && m.geometry instanceof BoxGeometry,
      )
      if (tiles.length < 4) continue
      const merged = mergeGeometries(
        tiles.map((m) => {
          m.updateMatrix()
          const geometry = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()
          return geometry.applyMatrix4(m.matrix)
        }),
      )
      shape.remove(...tiles)
      solid(merged, 0, 0, 0, 1, 1, 1, material)
    }
  }
  if (s.footprintRatio) {
    const local = new Box3().setFromObject(shape, true).getSize(new Vector3())
    shape.scale.set(1 / local.x, 1 / local.y, s.footprintRatio / local.z)
  }
  shape.rotation.y = articulated ? 0 : s.yaw
  const box = new Box3().setFromObject(shape, true)
  const mid = box.getCenter(new Vector3())
  const size = box.getSize(new Vector3())
  shape.position.set(-mid.x, -box.min.y, -box.max.z + (size.z * frontDepth(s)) / s.depth)
  const group = new Group()
  group.add(shape)
  const widthScale = s.width / size.x
  const depthScale = s.depth / size.z
  const rigidScale = Math.min(widthScale, depthScale)
  group.scale.set(
    s.footprintRatio ? rigidScale : widthScale,
    s.height / size.y,
    s.footprintRatio ? rigidScale : depthScale,
  )
  group.position.copy(s.origin)
  return { group, materials: [clay, stone, dark] }
}

// Keep picking and motion inexpensive. Both resolutions share the same
// measured bounds and transform. Budget detail across the entire scene so
// a crowd doesn't allocate 24 full-resolution figures.
export function sculptScene(objects: Subject[]) {
  let triangles = 0
  const proxies = objects.map((s) => {
    const model = sculpt(s)
    model.group.traverse((node) => {
      if (node instanceof Mesh) triangles += (node.geometry.index ?? node.geometry.attributes.position).count / 3
    })
    return model
  })
  const resolution = Math.min(3.2, Math.sqrt(2_000_000 / triangles))
  return proxies.map(({ group: proxy, materials }, i) => {
    const group = new Group()
    group.position.copy(proxy.position)
    proxy.position.set(0, 0, 0)
    group.add(proxy)
    if (resolution < 1.2) return { group, proxy, materials }
    const full = sculpt(objects[i], resolution)
    full.group.position.set(0, 0, 0)
    group.add(full.group)
    proxy.visible = false
    return { group, proxy, full: full.group, materials: [...materials, ...full.materials] }
  })
}
