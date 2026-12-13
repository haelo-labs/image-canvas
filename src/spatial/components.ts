import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Group,
  Matrix3,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Vector3,
} from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import type { GeometryFeatures, Support } from './evidence.ts'
import type { Position } from './model.ts'

// A component describes its own contacts in exactly the coordinate system of
// the meshes it draws. Apply normalization, yaw and final scale together once.
export function components(resolution: number, minBevel = 1) {
  const shape = new Group()
  const clay = new MeshStandardMaterial({ color: 0xe9e9eb, roughness: 0.88 })
  const stone = new MeshStandardMaterial({ color: 0xbfc0c6, roughness: 0.94 })
  const dark = new MeshStandardMaterial({ color: 0x94959d, roughness: 0.94 })
  const materials = [clay, stone, dark]
  const segments = (count: number) => Math.max(1, Math.round(count * resolution))
  const bevel = Math.max(minBevel, Math.round((3 * resolution - 1) / 2))
  const cube = new RoundedBoxGeometry(1, 1, 1, bevel, 0.035)
  const pane = new BoxGeometry()
  const points: Record<string, Position> = Object.create(null)
  const surfaces: Support[] = []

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
  function anchor(name: string, x: number, y: number, z: number) {
    points[name] = { x, y, z }
  }
  function support(name: string, x: number, y: number, z: number, width: number, depth: number) {
    anchor(name, x, y, z)
    surfaces.push({ name, center: points[name], width, depth, yaw: 0 })
  }
  function features(local: Box3, scale: Vector3): GeometryFeatures {
    const low = local.min,
      high = local.max,
      { x, y, z } = local.getCenter(new Vector3())
    const transform = new Matrix4().makeScale(scale.x, scale.y, scale.z).multiply(shape.matrix)
    const project = (point: Position) => {
      const { x, y, z } = new Vector3().copy(point).applyMatrix4(transform)
      return { x, y, z }
    }
    const anchors: Record<string, Position> = Object.create(null)
    for (const [name, point] of Object.entries({
      base: { x, y: low.y, z },
      center: { x, y, z },
      top: { x, y: high.y, z },
      front: { x, y, z: high.z },
      back: { x, y, z: low.z },
      frontEdge: { x, y: low.y, z: high.z },
      backEdge: { x, y: low.y, z: low.z },
      leftEdge: { x: low.x, y: low.y, z },
      rightEdge: { x: high.x, y: low.y, z },
      ...points,
    }))
      anchors[name] = project(point)
    const u = new Vector3().setFromMatrixColumn(transform, 0)
    const v = new Vector3().setFromMatrixColumn(transform, 2)
    const supports = surfaces.map(({ name, center, width, depth }) => ({
      name,
      center: project(center),
      width: width * u.length(),
      depth: depth * v.length(),
      yaw: Math.atan2(v.x, v.z),
    }))
    return { anchors, supports }
  }
  return { shape, materials, clay, stone, dark, cube, pane, segments, solid, anchor, support, features }
}
export type Components = ReturnType<typeof components>

// Flatten repeated tiles once per material. Keeping shared indices avoids
// expanding every curved surface to three independent vertices per triangle.
export function batch(shape: Group, materials: MeshStandardMaterial[]) {
  if (shape.children.length <= 8) return
  const p = new Vector3()
  const normalMatrix = new Matrix3()
  for (const material of materials) {
    const meshes = shape.children.filter(
      (node): node is Mesh => node instanceof Mesh && node.material === material,
    )
    if (meshes.length < 3) continue
    let vertices = 0,
      indices = 0
    for (const { geometry } of meshes) {
      vertices += geometry.attributes.position.count
      indices += (geometry.index ?? geometry.attributes.position).count
    }
    const xyz = new Float32Array(vertices * 3)
    const normals = new Float32Array(vertices * 3)
    const faces = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices)
    let offset = 0,
      cursor = 0
    for (const m of meshes) {
      m.updateMatrix()
      normalMatrix.getNormalMatrix(m.matrix)
      const {
        attributes: { position, normal },
        index,
      } = m.geometry
      for (let i = 0; i < position.count; i++) {
        p.fromBufferAttribute(position, i)
          .applyMatrix4(m.matrix)
          .toArray(xyz, (offset + i) * 3)
        p.fromBufferAttribute(normal, i)
          .applyNormalMatrix(normalMatrix)
          .toArray(normals, (offset + i) * 3)
      }
      const mirrored = m.matrix.determinant() < 0
      for (let i = 0; i < (index ?? position).count; i += 3) {
        const b = mirrored ? i + 2 : i + 1
        const c = mirrored ? i + 1 : i + 2
        faces[cursor++] = offset + (index ? index.getX(i) : i)
        faces[cursor++] = offset + (index ? index.getX(b) : b)
        faces[cursor++] = offset + (index ? index.getX(c) : c)
      }
      offset += position.count
    }
    const merged = new BufferGeometry()
    merged.setAttribute('position', new BufferAttribute(xyz, 3))
    merged.setAttribute('normal', new BufferAttribute(normals, 3))
    merged.setIndex(new BufferAttribute(faces, 1))
    const mesh = new Mesh(merged, material)
    mesh.castShadow = mesh.receiveShadow = true
    shape.remove(...meshes)
    shape.add(mesh)
  }
}
