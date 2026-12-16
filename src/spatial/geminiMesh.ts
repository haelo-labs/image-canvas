import {
  BufferAttribute,
  BufferGeometry,
  Matrix3,
  Mesh,
  Vector3,
  type Group,
  type MeshStandardMaterial,
} from 'three'
import { clamp } from '../canvas/camera.ts'
import { fitInstances, scores } from './geminiFit.ts'
import { localMesh, projector } from './projection.ts'
import { visibility } from './visibility.ts'
import type { sculptScene } from './geometry.ts'
import type { Reconstruction } from './model.ts'
import type { SurfaceMesh } from './evidence.ts'
import { matchInstances, type PerceptionMap, type PhotoRaster } from './geminiSegments.ts'
import { compareNormals, integrateNormals, slopes } from './geminiNormals.ts'
import { roundedVolume, contactWeights } from './geminiVolume.ts'

export type MeshAudit = (before: PhotoRaster, after: PhotoRaster) => void

function detail(
  scene: Reconstruction,
  index: number,
  root: Group,
  weights: Float32Array,
  base: SurfaceMesh,
  field: ReturnType<typeof integrateNormals>,
) {
  const count = weights.length
  const s = scene.objects[index]
  const {
    offset,
    raster: { width: w, height: h, depth, ids },
  } = field
  const projected = projector(scene.original, scene.aspect).coordinates(base, s.origin)
  const { eye } = scene.original
  const xyz = base.xyz.slice(),
    indices = base.indices.slice()
  let adjusted = 0
  for (let j = 0; j < count * 3; j += 3) {
    const z = projected[j + 2]
    if (z <= 0.025) continue
    const u = ((1 + projected[j] / z) * w) / 2 - 0.5,
      v = ((1 - projected[j + 1] / z) * h) / 2 - 0.5
    if (u < 0 || v < 0 || u >= w - 1 || v >= h - 1) continue
    const x = Math.floor(u),
      y = Math.floor(v)
    let shift = 0
    for (let b = 0; b <= 1; b++)
      for (let a = 0; a <= 1; a++) {
        const i = (y + b) * w + x + a
        if (ids[i] !== index + 1) continue
        const confidence = clamp(1.5 - Math.abs(depth[i] / z - 1) * 500, 0, 1)
        shift += offset[i] * confidence * (a ? u - x : 1 - u + x) * (b ? v - y : 1 - v + y)
      }
    const t = (shift / z) * weights[j / 3] * clamp((xyz[j + 1] / s.height - 0.025) * 12, 0, 1)
    if (Math.abs(t) > 0.0001) adjusted++
    xyz[j] += (xyz[j] + s.origin.x - eye.x) * t
    xyz[j + 1] += (xyz[j + 1] + s.origin.y - eye.y) * t
    xyz[j + 2] += (xyz[j + 2] + s.origin.z - eye.z) * t
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(xyz, 3))
  geometry.setIndex(new BufferAttribute(indices, 1))
  geometry.computeVertexNormals()
  const normals = geometry.attributes.normal.array
  const normal = new Vector3(),
    matrix = new Matrix3()
  const materials: MeshStandardMaterial[] = []
  let cursor = 0,
    start = 0
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return
    const g = node.geometry,
      p = g.attributes.position
    matrix.getNormalMatrix(node.matrixWorld)
    for (let i = 0; i < p.count; i++, cursor++)
      if (cursor >= count)
        normal
          .fromBufferAttribute(g.attributes.normal, i)
          .applyNormalMatrix(matrix)
          .toArray(normals, cursor * 3)
    const length = (g.index ?? p).count
    geometry.addGroup(start, length, materials.length)
    start += length
    materials.push(node.material)
  })
  const mesh = new Mesh(geometry, materials)
  mesh.castShadow = mesh.receiveShadow = true
  return { mesh, xyz, indices, adjusted, added: 0 }
}

// This path accepts two already-decoded predictions, never credentials.
// It cannot request, retry, or silently regenerate either prediction.
export function refineGeminiMeshes(
  scene: Reconstruction,
  models: ReturnType<typeof sculptScene>,
  normals: PerceptionMap,
  instances: PerceptionMap,
  audit?: MeshAudit,
) {
  const { width, height } = normals
  if (
    ![normals, instances].every(
      (m) => m.width === width && m.height === height && m.data.length === width * height * 4,
    ) ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    Math.min(width, height) < 32 ||
    Math.abs(width / height / scene.aspect - 1) > 0.01 ||
    width * height > 4194304
  )
    throw new RangeError('Expected two aligned perception maps at up to 4 MP.')
  const positions = scene.objects.map((s) => s.origin)
  const base = models.map((m) => localMesh(m.full ?? m.proxy))
  const meshes = new Map<number, ReturnType<typeof detail>>()
  const rasterize = (items: SurfaceMesh[]) =>
    visibility(scene, positions, scene.original, width, height, items)
  const before = rasterize(base)
  const segments = matchInstances(instances, before)
  const initial = scores(before, segments.target)
  const volumes = models.map((m, i) => {
    const area = before.objects[i].visible
    if (initial[i] < 0.42 || area < 500 || scene.objects[i].observation?.visibility === 'inferred') return
    return roundedVolume(scene.objects[i], m, Math.round(clamp(Math.sqrt(area) * 0.68, 105, 320)))
  })
  const source = volumes.map((v, i) => (v ? localMesh(v.root) : base[i]))
  const weights = volumes.map((v, i) =>
    v
      ? contactWeights(source[i].xyz, source[i].indices, v.count, scene.objects[i].height)
      : new Float32Array(),
  )
  const fit = fitInstances(scene, source, rasterize(source), segments.target, weights)
  const evidence = slopes(scene, fit.raster, normals, segments)
  const field = integrateNormals(scene, fit.raster, evidence)
  for (const [i, v] of volumes.entries()) {
    if (!v || evidence.counts[i] < 250) continue
    const proposal = detail(scene, i, v.root, weights[i], fit.current[i], field)
    proposal.added = (proposal.indices.length - base[i].indices.length) / 3
    meshes.set(i, proposal)
  }
  // Rerasterize the surviving combination. Rejection of one object can
  // expose adjacent surfaces, so do not score each proposal in isolation.
  let after, errors, final
  for (;;) {
    after = rasterize(base.map((m, i) => meshes.get(i) ?? m))
    errors = compareNormals(before, after, evidence)
    final = scores(after, segments.target)
    const previous = meshes.size
    for (const [i, p] of meshes) {
      const error = errors[i]
      if (error.samples < 128 || p.adjusted < 24 || error.after >= error.before || final[i] < initial[i]) {
        p.mesh.geometry.dispose()
        meshes.delete(i)
      }
    }
    if (previous === meshes.size) break
  }
  const objects = scene.objects.map(({ name }, i) => ({
    name,
    initial: initial[i],
    final: final[i],
    adjusted: meshes.get(i)?.adjusted ?? 0,
    added: meshes.get(i)?.added ?? 0,
    ...errors[i],
  }))
  const adjusted = objects.reduce((n, r) => n + r.adjusted, 0)
  const added = objects.reduce((n, r) => n + r.added, 0)
  audit?.(before, after)
  return { meshes, stats: { subjects: meshes.size, adjusted, added, segments: segments.matches, objects } }
}
