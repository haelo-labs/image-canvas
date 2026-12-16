import type { Placements, Reconstruction } from './model.ts'
import { sceneAsset } from './walk.ts'

type WalkNode = {
  name?: string
  children?: number[]
  matrix?: number[]
  translation?: number[]
}
type Document = { nodes: WalkNode[]; scenes: { nodes?: number[] }[] }

const type = 'model/gltf-binary'
const invalid = () => new Error('The saved mesh does not match this scene. Reopen Spatial edit.')

// The native builder bakes world coordinates into each subject and its separate
// shadow mesh. The editor groups them at a shared pivot, so export only the
// difference from that pivot. Removing a subject detaches both nodes from the
// scene graph. The original binary data remains in the file, including for
// removed objects. This operation is not suitable for redacting private content.
function applyPlacements(doc: Document, data: Reconstruction, positions: Placements) {
  if (!Array.isArray(doc.nodes) || !Array.isArray(doc.scenes) || positions.length !== data.objects.length)
    throw invalid()
  const removed = new Set<number>()
  const seen = new Set<number>()
  let changed = false
  doc.nodes.forEach((node, id) => {
    const match = /^(subject|shadow)_(\d+)$/.exec(node.name ?? '')
    if (!match) return
    const index = Number(match[2])
    const p = positions[index]
    if (p === undefined) throw invalid()
    if (match[1] === 'subject') seen.add(index)
    if (!p) {
      removed.add(id)
      return
    }
    const origin = data.objects[index].origin
    const delta = [p.x - origin.x, p.y - origin.y, p.z - origin.z]
    if (delta.every(value => value === 0)) return
    const transform = node.matrix ?? (node.translation ??= [0, 0, 0])
    if (transform.length !== (node.matrix ? 16 : 3)) throw invalid()
    const offset = node.matrix ? 12 : 0
    delta.forEach((value, axis) => {
      transform[offset + axis] += value
      if (!Number.isFinite(transform[offset + axis])) throw invalid()
    })
    changed = true
  })
  if (seen.size !== positions.length) throw invalid()
  if (!removed.size) return changed
  for (const node of doc.nodes) {
    if (!node.children) continue
    node.children = node.children.filter(i => !removed.has(i))
    if (!node.children.length) delete node.children
  }
  for (const scene of doc.scenes) {
    if (!scene.nodes) continue
    scene.nodes = scene.nodes.filter(i => !removed.has(i))
    if (!scene.nodes.length) delete scene.nodes
  }
  return true
}

export async function editedGLB(
  manifest: string, data: Reconstruction, positions: Placements, signal: AbortSignal,
): Promise<Blob> {
  const original = await (await sceneAsset(manifest, 'scene.glb', signal)).blob()
  signal.throwIfAborted()

  // Read just the GLB 2.0 header and JSON. Slicing the binary tail keeps
  // large vertex buffers and embedded textures out of the JavaScript heap.
  const header = new DataView(await original.slice(0, 20).arrayBuffer())
  if (header.byteLength !== 20 || header.getUint32(0, true) !== 0x46546c67 ||
      header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== original.size ||
      header.getUint32(16, true) !== 0x4e4f534a) throw invalid()
  const end = 20 + header.getUint32(12, true)
  if (end > original.size || end % 4) throw invalid()
  const doc = JSON.parse(await original.slice(20, end).text())
  signal.throwIfAborted()
  if (!applyPlacements(doc, data, positions)) return original.slice(0, original.size, type)
  const json = new TextEncoder().encode(JSON.stringify(doc))
  const padding = new Uint8Array((4 - json.length % 4) % 4).fill(0x20)
  const length = json.length + padding.length
  header.setUint32(8, 20 + length + original.size - end, true)
  header.setUint32(12, length, true)
  return new Blob([header, json, padding, original.slice(end)], { type })
}
