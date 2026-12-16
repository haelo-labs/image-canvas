import {
  Box3, Group, LoadingManager, Mesh, MeshBasicMaterial, MeshStandardMaterial, Texture, Vector3,
  type Material, type Object3D,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { SurfaceMesh } from './evidence.ts'
import type { sculptScene } from './geometry.ts'
import type { Position, Reconstruction, Subject } from './model.ts'
import { localMesh, projector, releaseProxies } from './projection.ts'
import { sceneAsset } from './walk.ts'

export type VolumeScene = {
  data: Reconstruction
  models: ReturnType<typeof sculptScene>
  environment: Group
  dispose: () => void
}

const invalid = () => new Error('The saved 360° scene or its camera is incomplete. Rebuild the mesh locally.')

function point(values: unknown): Position {
  if (!Array.isArray(values) || values.length !== 3 || !values.every(Number.isFinite)) throw invalid()
  return { x: values[0], y: values[1], z: values[2] }
}

// Older caches only have the mesh projection. New ones also keep predicted
// source pixels that extend beyond that mesh, for move and removal masks.
function sourceSilhouettes(value: unknown, aspect: number, subjects: number) {
  if (value === undefined) return
  if (!value || typeof value !== 'object') throw invalid()
  const { width, height, runs } = value as Record<string, unknown>
  if (typeof width !== 'number' || !Number.isInteger(width) || width < 1 || width > 704 ||
      typeof height !== 'number' || !Number.isInteger(height) || height < 1 || height > 704 ||
      Math.abs(width - height * aspect) > Math.max(1, aspect) * 0.50001 ||
      !Array.isArray(runs) || !runs.length || runs.length > width * height) throw invalid()
  const ids = new Uint8Array(width * height)
  let start = 0
  for (const run of runs) {
    // build.py stores the owner in the low four bits and length above it.
    if (!Number.isSafeInteger(run) || run < 16 || run % 16 > subjects) throw invalid()
    const end = start + Math.floor(run / 16)
    if (end > ids.length) throw invalid()
    ids.fill(run % 16, start, end)
    start = end
  }
  if (start !== ids.length) throw invalid()
  return { width, height, ids }
}

function metadata(value: unknown) {
  if (!value || typeof value !== 'object') throw invalid()
  const { aspect, fov, horizon = 0.5, principalX = 0.5, eye, target, subjects, silhouettes } = value as Record<string, unknown>
  if (typeof aspect !== 'number' || !(aspect > 0 && aspect <= 9) ||
      typeof fov !== 'number' || !(fov > 0 && fov < 180) ||
      typeof horizon !== 'number' || !Number.isFinite(horizon) ||
      typeof principalX !== 'number' || !Number.isFinite(principalX) ||
      !Array.isArray(subjects) || !subjects.length || subjects.length > 9) throw invalid()
  const names = subjects.map((s, i) => typeof s?.name === 'string' && s.name.trim() ?
    s.name.trim().slice(0, 72) : 'Subject ' + (i + 1))
  const focal = 0.5 / Math.tan(fov * Math.PI / 360)
  const original = { eye: point(eye), target: point(target), focal, horizon, principalX }
  if (new Vector3().copy(original.eye).distanceTo(original.target) < 1e-6) throw invalid()
  return { aspect, focal, horizon, original, names, silhouettes: sourceSilhouettes(silhouettes, aspect, names.length) }
}

// Visibility and placement calculations run on the CPU. Cluster only that
// copy of the triangles. The editable GLB, picking and photo guides always
// retain full resolution. Preserve the extrema defining the ground and size.
function projectionSurface(mesh: SurfaceMesh, size: Vector3): SurfaceMesh {
  const { xyz, indices } = mesh
  if (xyz.length <= 3 * 24_000) return mesh
  const cells = new Map<number, number>()
  const remap = new Uint32Array(xyz.length / 3)
  const coords: number[] = []
  const counts: number[] = []
  const longest = Math.max(size.x, size.y, size.z)
  const bins = 128
  const step = longest / bins
  const min = [-size.x / 2, 0, -size.z / 2]
  const max = [size.x / 2, size.y, size.z / 2]
  const cell = (i: number, axis: number) => Math.round((xyz[i + axis] - min[axis]) / step)
  for (let i = 0; i < xyz.length; i += 3) {
    const key = (cell(i, 0) * (bins + 1) + cell(i, 1)) * (bins + 1) + cell(i, 2)
    let id = cells.get(key)
    if (id === undefined) {
      id = cells.size
      cells.set(key, id)
      coords.push(0, 0, 0)
      counts.push(0)
    }
    remap[i / 3] = id
    counts[id]++
    for (let k = 0; k < 3; k++) coords[id * 3 + k] += xyz[i + k]
  }
  for (let i = 0; i < coords.length; i++) coords[i] /= counts[Math.floor(i / 3)]
  for (let i = 0; i < xyz.length; i++) {
    const axis = i % 3
    if (xyz[i] <= Math.fround(min[axis]) || xyz[i] >= Math.fround(max[axis]))
      coords[3 * remap[Math.floor(i / 3)] + axis] = xyz[i]
  }
  const faces: number[] = []
  for (let i = 0; i < indices.length; i += 3) {
    const a = remap[indices[i]], b = remap[indices[i + 1]], c = remap[indices[i + 2]]
    if (a !== b && a !== c && b !== c) faces.push(a, b, c)
  }
  return faces.length ? { xyz: new Float32Array(coords), indices: new Uint32Array(faces) } : mesh
}

// The glTF's photographic shading is baked into sRGB textures and linear
// vertex colors. Leave the studio lights for its geometry inspection mode.
function unlit(material: Material) {
  if (!(material instanceof MeshStandardMaterial || material instanceof MeshBasicMaterial)) throw invalid()
  if (material.map) material.map.anisotropy = 8
  return new MeshBasicMaterial({
    color: material.color, map: material.map, vertexColors: material.vertexColors, side: material.side,
    alphaMap: material.alphaMap, alphaTest: material.alphaTest, opacity: material.opacity,
    transparent: material.transparent, depthTest: material.depthTest, depthWrite: material.depthWrite,
    aoMap: material.aoMap, aoMapIntensity: material.aoMapIntensity,
    polygonOffset: material.polygonOffset, polygonOffsetFactor: material.polygonOffsetFactor,
    polygonOffsetUnits: material.polygonOffsetUnits, toneMapped: false,
  })
}

export function adaptVolumeScene(root: Group, value: unknown): VolumeScene {
  const meshes: Mesh[] = []
  const materials = new Set<Material>()
  const textures = new Set<Texture>()
  root.traverse(node => {
    if (!(node instanceof Mesh)) return
    meshes.push(node)
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      materials.add(material)
      for (const v of Object.values(material)) if (v instanceof Texture) textures.add(v)
    }
  })
  const objects: Subject[] = []
  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    releaseProxies(objects)
    new Set(meshes.map(m => m.geometry)).forEach(g => g.dispose())
    materials.forEach(m => m.dispose())
    textures.forEach(t => t.dispose())
    new Set([...textures].map(t => t.image)).forEach(image => {
      if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) image.close()
    })
  }
  try {
    const { names, ...data } = metadata(value)
    const shot = projector(data.original, data.aspect)
    const bins = names.map(() => ({ proxy: new Group(), shadows: new Group() }))
    const convert = (material: Material) => {
      const converted = unlit(material)
      materials.add(converted)
      return converted
    }
    root.updateMatrixWorld(true)
    for (const mesh of meshes) {
      let owner: number | undefined, shadow = false, sky = false
      for (let part: Object3D | null = mesh; part; part = part.parent) {
        const match = /^(subject|shadow)_(\d+)(?:\D|$)/i.exec(part.name)
        if (match) {
          owner = Number(match[2])
          shadow ||= match[1].toLowerCase() === 'shadow'
        }
        sky ||= /^sky/i.test(part.name)
      }
      if (!mesh.geometry.attributes.normal) mesh.geometry.computeVertexNormals()
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(convert) : convert(mesh.material)
      mesh.castShadow = owner !== undefined && !shadow && !sky
      mesh.receiveShadow = !shadow && !sky
      if (shadow) mesh.renderOrder = 1
      if (owner === undefined) continue
      if (!bins[owner]) throw invalid()
      if (shadow) mesh.name = 'shadow_' + owner
      // attach keeps the original world transform even for nested GLB nodes.
      const parent = shadow ? bins[owner].shadows : bins[owner].proxy
      parent.attach(mesh)
    }
    const models = bins.map(({ proxy, shadows }, i) => {
      const bounds = new Box3().setFromObject(proxy, true)
      const size = bounds.getSize(new Vector3())
      if (!Number.isFinite(size.length()) || Math.min(size.x, size.y, size.z) <= 0) throw invalid()
      const origin = bounds.getCenter(new Vector3())
      origin.y = bounds.min.y
      const group = new Group()
      group.name = 'subject_' + i
      group.position.copy(origin)
      group.add(proxy)
      for (const mesh of proxy.children) mesh.position.sub(origin)
      // Shadows must follow edits without participating in hit testing or bounds.
      for (const mesh of [...shadows.children]) group.attach(mesh)
      const full = localMesh(proxy)
      const box = shot.bounds(full, origin)
      if (!box || !box.width || !box.height) throw invalid()
      const { x, y, z } = origin
      objects.push({
        name: names[i], kind: 'custom', box, origin: { x, y, z }, surface: projectionSurface(full, size),
        width: size.x, height: size.y, depth: size.z, yaw: 0, count: 1, parts: [],
      })
      return { group, proxy, full: undefined, materials: [], triangles: full.indices.length / 3,
        resolution: 1, weight: 1, limit: 1 }
    })
    return { data: { ...data, objects, depthSource: 'layout' }, models, environment: root, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}

export async function loadVolumeScene(manifest: string, signal: AbortSignal): Promise<VolumeScene> {
  const meta = await (await sceneAsset(manifest, 'scene.json', signal)).json()
  const bytes = await (await sceneAsset(manifest, 'scene.glb', signal)).arrayBuffer()
  signal.throwIfAborted()
  const manager = new LoadingManager()
  manager.setURLModifier(url => {
    if (!/^(blob:|data:)/.test(url)) throw invalid()
    return url
  })
  const gltf = await new GLTFLoader(manager).parseAsync(bytes, '')
  const volume = adaptVolumeScene(gltf.scene, meta)
  if (signal.aborted) {
    volume.dispose()
    signal.throwIfAborted()
  }
  return volume
}
