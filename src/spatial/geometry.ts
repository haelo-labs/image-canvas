import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  Mesh,
  SphereGeometry,
  Vector3,
} from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { clamp } from '../canvas/camera.ts'
import { figure } from './figure.ts'
import { assemble } from './parts.ts'
import { components, batch } from './components.ts'
import { building, fence, hipRoof, stairs } from './architecture.ts'
import { interior } from './interior.ts'
import type { Subject } from './model.ts'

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
  // Sample the twenty-one small radial lobes even on the motion proxy.
  // Coarse angular sampling makes the entire outline jump at LOD changes.
  const sides = 256
  const cone = new ConeGeometry(radius, 0.38, sides, Math.max(2, Math.round(3 * resolution - 1)))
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
export function sculpt(s: Subject, resolution = 1, merge = true) {
  const flat = ['platform', 'table', 'chair', 'sofa', 'bed', 'cabinet', 'shelf', 'door', 'window']
  const kit = components(resolution, flat.includes(s.kind) ? 2 : 1)
  const { shape, materials, cube, clay, stone, dark, segments, solid, anchor, support, features } = kit
  const group = new Group()
  group.position.copy(s.origin)
  group.add(shape)
  if (s.surface) {
    // Surface coordinates have already been unprojected into world axes.
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(s.surface.xyz, 3))
    g.setIndex(new BufferAttribute(s.surface.indices, 1))
    g.computeVertexNormals()
    g.computeBoundingBox()
    solid(g, 0, 0, 0, 1, 1, 1, stone)
    return { group, materials, features: features(g.boundingBox!, group.scale) }
  }
  let sphere: SphereGeometry | undefined
  const globe = () => (sphere ??= new SphereGeometry(0.5, 4 * segments(10), 2 * segments(12)))
  const n = s.count
  let articulated = false
  let fitWheels: (() => void) | undefined
  if (s.buildShape) s.buildShape(kit)
  else switch (s.kind) {
    case 'walking':
    case 'seated':
    case 'person':
      articulated = figure(s, kit, globe)
      break
    case 'building':
    case 'pagoda':
      building(s, kit, resolution)
      break
    case 'fence':
      fence(s, kit)
      break
    case 'stairs':
      stairs(n, kit)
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
      const wheelbase = clamp(s.structure?.wheelbase ?? 0.62, 0.4, 0.78)
      const cabin = clamp(s.structure?.cabin ?? 0.61, 0.3, 0.84)
      const zCenter = (cabin - 1) * 0.16
      const taper = clamp(s.structure?.taper ?? 0.34, 0.05, 0.55)
      const cabinRoof = cabin * (1 - taper)
      const cab = new RoundedBoxGeometry(1, 1, 1, segments(2), 0.09)
      const p = cab.attributes.position
      for (let i = 0; i < p.count; i++) {
        const t = p.getY(i) + 0.5
        p.setX(i, p.getX(i) * (1 - 0.16 * t))
        p.setZ(i, p.getZ(i) * (1 - taper * t) - 0.12 * taper * t)
      }
      cab.computeVertexNormals()
      const roofCenter = zCenter - 0.12 * cabin * taper
      solid(cube, 0, 0.33, 0, 1, 0.32, 1)
      solid(cube, 0, 0.235, 0, 1.01, 0.11, 1.01, stone)
      solid(cab, 0, 0.625, zCenter, 0.96, 0.35, cabin, dark)
      solid(cube, 0, 0.8, roofCenter, 0.813, 0.056, cabinRoof)
      support('roof', 0, 0.828, roofCenter, 0.8, cabinRoof)
      const wheel = new CylinderGeometry(1, 1, 0.13, 4 * segments(10))
      const wheels: { name: string; tire: Mesh; hub: Mesh }[] = []
      for (const sign of [-1, 1]) {
        const pillar = solid(cube, sign * 0.44, 0.625, roofCenter, 0.027, 0.35, 0.026)
        pillar.rotation.z = sign * 0.2
        solid(cube, sign * 0.32, 0.39, 0.5, 0.19, 0.11, 0.02, stone)
        solid(cube, sign * 0.34, 0.39, -0.5, 0.19, 0.095, 0.02, dark)
        for (const direction of [-1, 1]) {
          const z = (direction * wheelbase) / 2
          const name = 'wheel' + (direction > 0 ? 'Front' : 'Rear') + (sign < 0 ? 'Left' : 'Right')
          anchor(name + 'Contact', sign * 0.49, 0, z)
          const tire = solid(wheel, sign * 0.49, 0.2, z, 0.2, 1, 0.11, dark)
          const hub = solid(wheel, sign * 0.55, 0.2, z, 0.12, 0.16, 0.066, stone)
          tire.rotation.z = hub.rotation.z = Math.PI / 2
          wheels.push({ name, tire, hub })
        }
      }
      // The photo sets height and length independently. Fit one circular
      // wheel inside that envelope using the final vertical and forward
      // scales, including yaw. The cylinder's local X is vertical here.
      fitWheels = () => {
        const up = shape.scale.y * group.scale.y
        const forward =
          shape.scale.z * Math.hypot(group.scale.x * Math.sin(s.yaw), group.scale.z * Math.cos(s.yaw))
        const radius = Math.min(0.2 * up, 0.11 * forward)
        const y = radius / up,
          z = radius / forward
        for (const { name, tire, hub } of wheels) {
          tire.position.y = hub.position.y = y
          tire.scale.set(y, 1, z)
          hub.scale.set(0.6 * y, 0.16, 0.6 * z)
          anchor(name, hub.position.x, y, hub.position.z)
        }
        // Short wheel wells on tall vehicles need a drop to the axle.
        if (y < 0.1)
          for (const end of [-1, 1])
            solid(kit.pane, 0, (0.2 + y) / 2, (end * wheelbase) / 2, 0.92, 0.2 - y, 0.04, dark)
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
      if (!s.parts.length) {
        solid(cube, 0, 0.5, 0, 1, 1, 1)
        support('top', 0, 1, 0, 1, 1)
      }
      break
    default:
      interior(s, kit)
  }

  if (s.parts.length) assemble(s, kit, resolution)

  if (!fitWheels && merge) batch(shape, materials)
  const local = new Box3().setFromObject(shape, true)
  if (s.footprintRatio) {
    const size = local.getSize(new Vector3())
    shape.scale.set(1 / size.x, 1 / size.y, s.footprintRatio / size.z)
  }
  shape.rotation.y = articulated ? 0 : s.yaw
  const box = new Box3().setFromObject(shape, true)
  const mid = box.getCenter(new Vector3())
  const size = box.getSize(new Vector3())
  // Facade distances refer to the nearest wall. Other anchors are centered.
  const front = s.kind === 'building' || s.kind === 'pagoda' ? 0 : size.z / 2
  shape.position.set(-mid.x, -box.min.y, -box.max.z + front)
  const widthScale = s.width / size.x
  const depthScale = s.depth / size.z
  const rigidScale = Math.min(widthScale, depthScale)
  group.scale.set(
    s.footprintRatio ? rigidScale : widthScale,
    s.height / size.y,
    s.footprintRatio ? rigidScale : depthScale,
  )
  if (fitWheels) {
    fitWheels()
    if (merge) batch(shape, materials)
  }
  shape.updateMatrix()
  return { group, materials, features: features(local, group.scale) }
}

function triangleCount(group: Group) {
  let triangles = 0
  group.traverse((node) => {
    if (node instanceof Mesh) triangles += (node.geometry.index ?? node.geometry.attributes.position).count / 3
  })
  return triangles
}

// A larger, visible silhouette earns more detail. Repeated figures and
// background masses reach diminishing returns before architectural detail.
// Depth meshes already carry their measured samples at the native grid size.
function priority(s: Subject) {
  const size = clamp(0.6 + Math.sqrt(s.box.width * s.box.height) * 1.8, 0.65, 1.35)
  const visibility = s.observation?.visibility
  const visible = visibility === 'inferred' ? 0.4 : visibility === 'occluded' ? 0.78 : 1
  const architecture = s.kind === 'building' || s.kind === 'pagoda'
  const figure = ['person', 'walking', 'seated'].includes(s.kind)
  const importance = architecture ? 1.22 : s.kind === 'terrain' ? 0.75 : 1
  const limit = s.surface ? 1 : figure ? 3.8 : architecture ? 5.5 : 4.6
  return { weight: size * visible * importance, limit }
}

export function sculptScene(objects: Subject[]) {
  let remaining = 2_000_000
  const models = objects.map((s) => {
    const { group: proxy, materials } = sculpt(s)
    const group = new Group()
    group.position.copy(proxy.position)
    proxy.position.set(0, 0, 0)
    group.add(proxy)
    const triangles = triangleCount(proxy)
    remaining -= triangles
    return {
      group, proxy, materials, triangles, resolution: 1, ...priority(s), full: undefined as Group | undefined,
    }
  })
  // Predict relative cost first. Quantization of bevels and tessellation
  // changes actual counts, so verify all upgrades against the remaining cap.
  let factor = 0,
    upper = 32
  for (let step = 0; step < 12; step++) {
    const trial = (factor + upper) / 2
    const estimate = models.reduce((sum, m) => sum + m.triangles * Math.min(m.limit ** 2 - 1, trial * m.weight), 0)
    if (estimate > remaining) upper = trial
    else factor = trial
  }
  const order = models.map((_, i) => i).sort((a, b) => models[b].weight - models[a].weight)
  for (const i of order) {
    const model = models[i]
    const resolution = Math.min(
      model.limit,
      Math.sqrt(1 + Math.min(factor * model.weight, remaining / model.triangles)),
    )
    if (resolution < 1.2 || !Number.isFinite(resolution)) continue
    const full = sculpt(objects[i], resolution)
    const cost = triangleCount(full.group) - model.triangles
    if (cost <= 0 || cost > remaining) continue
    remaining -= cost
    full.group.position.set(0, 0, 0)
    model.group.add(full.group)
    model.proxy.visible = false
    model.resolution = resolution
    model.full = full.group
    model.materials.push(...full.materials)
  }
  return models
}
