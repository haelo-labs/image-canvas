import { surface } from '../document/composite.ts'
import type { ImageDocument, Rect, Size } from '../document/model.ts'
import type { Placements, Reconstruction } from './model.ts'
import { fitSubject } from './fit.ts'
import { visibility } from './visibility.ts'
import { lens } from './lens.ts'

export interface Silhouettes extends Size {
  ids: Uint8Array
}

export function rasterSize(aspect: number, edge: number) {
  return {
    width: Math.max(1, Math.round(edge * Math.min(1, aspect))),
    height: Math.max(1, Math.round(edge * Math.min(1, 1 / aspect))),
  }
}

// Match visible alpha to a single subject by overlap, never by layer order
// or name. Composite higher layers out of the evidence in painter's order.
export function matchLayers(doc: ImageDocument, scene: Reconstruction): Reconstruction {
  if (doc.layers.length < 2) return scene
  const { width, height } = rasterSize(scene.aspect, 320)
  const ctx = surface(width, height)
  const positions = scene.objects.map((s) => s.origin)
  const view = visibility(scene, positions, scene.original, width, height)
  const ids = new Uint8Array(width * height),
    covered = new Uint8Array(ids.length)
  const matches = new Map<number, Rect>()
  for (let j = doc.layers.length - 1; j > 0 && matches.size < 8; j--) {
    const l = doc.layers[j]
    if (!l.visible || l.opacity < 0.5) continue
    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(
      l.image,
      (l.x * width) / doc.width,
      (l.y * height) / doc.height,
      (l.width * width) / doc.width,
      (l.height * height) / doc.height,
    )
    const alpha = ctx.getImageData(0, 0, width, height).data
    const hits = new Uint32Array(scene.objects.length)
    let count = 0,
      left = width,
      top = height,
      right = 0,
      bottom = 0
    for (let i = 0; i < ids.length; i++) {
      if (covered[i] || alpha[4 * i + 3] < 128) continue
      const x = i % width,
        y = Math.floor(i / width)
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x + 1)
      bottom = Math.max(bottom, y + 1)
      if (view.ids[i]) hits[view.ids[i] - 1]++
      count++
    }
    const best = hits.indexOf(Math.max(...hits))
    const score = hits[best] / (count + view.objects[best].visible - hits[best])
    const match =
      l.opacity >= 0.9 && count >= 64 && count < 0.7 * ids.length && score > 0.62 && !matches.has(best)
    if (match)
      matches.set(best, {
        x: left / width,
        y: top / height,
        width: (right - left) / width,
        height: (bottom - top) / height,
      })
    for (let i = 0; i < ids.length; i++) {
      if (covered[i] || alpha[4 * i + 3] < 128) continue
      covered[i] = 1
      if (match) ids[i] = best + 1
    }
  }
  if (!matches.size) return scene
  const objects = scene.objects.slice()
  for (const [i, box] of matches) {
    const s = objects[i],
      m = view.objects[i]
    if (
      m.visible < m.area * 0.98 ||
      s.observation?.edges.some((e) => e !== 'visible') ||
      box.x === 0 ||
      box.y === 0 ||
      box.x + box.width >= 1 ||
      box.y + box.height >= 1
    )
      continue
    const next = fitSubject(scene, { ...s, box })
    const trial = visibility({ ...scene, objects: [next] }, [next.origin], scene.original, width, height)
    let before = 0,
      after = 0
    for (let k = 0; k < ids.length; k++) {
      const expected = ids[k] === i + 1
      if ((view.ids[k] === i + 1) !== expected) before++
      if (!!trial.ids[k] !== expected) after++
    }
    if (
      after < before * 0.9 &&
      Math.abs(next.width / s.width - 1) < 0.12 &&
      Math.abs(next.height / s.height - 1) < 0.12
    )
      objects[i] = { ...next, box: s.box }
  }
  return { ...scene, objects, silhouettes: { ids, width, height } }
}

function expand(bits: Uint8Array, width: number, height: number, radius: number) {
  const temp = new Uint8Array(bits.length)
  function sweep(src: Uint8Array, dst: Uint8Array, start: number, length: number, stride: number) {
    let count = 0
    for (let i = -radius; i < length; i++) {
      if (i + radius < length) count += src[start + (i + radius) * stride]
      if (i > radius) count -= src[start + (i - radius - 1) * stride]
      if (i >= 0 && count) dst[start + i * stride] = 1
    }
  }
  for (let y = 0; y < height; y++) sweep(bits, temp, y * width, width, 1)
  for (let x = 0; x < width; x++) sweep(temp, bits, x, height, width)
}

// Layer alpha or the native builder's predicted subject outline can extend
// beyond the mesh at its new position.
// Translate each source sample in world coordinates before projecting it.
// Never paint this extra coverage over an existing foreground surface.
export function movedSilhouettes(
  scene: Reconstruction,
  positions: Placements,
  after: ReturnType<typeof visibility>,
  bits: Uint8Array,
) {
  const { silhouettes, objects, aspect, original } = scene
  if (!silhouettes) return
  const { width, height } = after
  const view = lens(original, aspect)
  const before = visibility(
    scene,
    objects.map((s) => s.origin),
    original,
    silhouettes.width,
    silhouettes.height,
  )
  const behind = new Uint8Array(bits.length)
  for (let i = 0; i < silhouettes.ids.length; i++) {
    const id = silhouettes.ids[i],
      p = positions[id - 1]
    if (!id || !p) continue
    const o = objects[id - 1].origin
    if (Math.hypot(p.x - o.x, p.y - o.y, p.z - o.z) < 0.001) continue
    const depth = before.ids[i] === id ? before.depth[i] : view.depthAt(o)
    if (!(depth > 0)) continue
    const source = view.unproject(
      ((i % silhouettes.width) + 0.5) / silhouettes.width,
      (Math.floor(i / silhouettes.width) + 0.5) / silhouettes.height,
      depth,
    )
    const q = view.project({ x: source.x + p.x - o.x, y: source.y + p.y - o.y, z: source.z + p.z - o.z })
    if (!q || q.x < 0 || q.x >= 1 || q.y < 0 || q.y >= 1) continue
    const k = Math.floor(q.y * height) * width + Math.floor(q.x * width)
    if (after.ids[k] === id || after.depth[k] > q.depth * 1.02) bits[k] = 1
    else behind[k] = 1
  }
  return behind
}

// The union covers vacated and occupied pixels, including newly uncovered
// background. The same feathered mask clips the generative output locally.
export function editRegion(size: Size, scene: Reconstruction, positions: Placements) {
  const { aspect, original, objects, silhouettes } = scene
  const { width, height } = rasterSize(
    aspect,
    Math.min(objects.length > 16 ? 448 : 704, Math.max(size.width, size.height)),
  )
  const before = visibility(
    scene,
    objects.map((s) => s.origin),
    original,
    width,
    height,
  )
  const after = visibility(scene, positions, original, width, height)
  const changed = [
    false,
    ...objects.map((s, i) => {
      const p = positions[i],
        o = s.origin
      return !p || Math.hypot(p.x - o.x, p.y - o.y, p.z - o.z) >= 0.001
    }),
  ]
  const changedMask = changed.reduce((mask, edit, i) => (edit ? mask | (1 << (i - 1)) : mask), 0)
  function occluder(i: number) {
    const owner = before.ids[i]
    return (
      owner &&
      owner === after.ids[i] &&
      !changed[owner] &&
      (hidden?.[i] || (before.masks[i] | after.masks[i]) & changedMask)
    )
  }
  const bits = new Uint8Array(width * height)
  const ctx = surface(width, height)
  let any = false
  const marks = ctx.createImageData(width, height)
  for (let i = 0; i < bits.length; i++) {
    if (changed[before.ids[i]] || changed[after.ids[i]]) bits[i] = 1
    if (silhouettes) {
      const x = Math.floor((((i % width) + 0.5) * silhouettes.width) / width)
      const y = Math.floor(((Math.floor(i / width) + 0.5) * silhouettes.height) / height)
      if (changed[silhouettes.ids[y * silhouettes.width + x]]) bits[i] = 1
    }
  }
  const radius = Math.max(2, Math.round(Math.min(width, height) * 0.012))
  const hidden = movedSilhouettes(scene, positions, after, bits)
  expand(bits, width, height, radius)
  for (let i = 0; i < bits.length; i++) {
    if (!bits[i]) continue
    if (occluder(i)) continue
    any = true
    marks.data[4 * i + 3] = 255
  }
  ctx.putImageData(marks, 0, 0)
  ctx.fillStyle = 'white'
  for (const pass of [before, after])
    pass.objects.forEach(({ box, area, visible }, i) => {
      if (!changed[i + 1]) return
      if (!box || !visible) {
        if (!area && pass === before && objects[i].observation?.visibility !== 'inferred') {
          any = true
          const r = objects[i].box
          ctx.fillRect(r.x * width, r.y * height, r.width * width, r.height * height)
        }
        return
      }
      const s = objects[i]
      if (
        !['person', 'walking', 'seated', 'vehicle', 'chair', 'table', 'custom', 'sphere'].includes(s.kind) ||
        visible < area * 0.65 ||
        box.y + box.height > 0.995
      )
        return
      const w = box.width * width,
        h = box.height * height
      ctx.beginPath()
      ctx.ellipse(
        (box.x + box.width / 2) * width,
        (box.y + box.height) * height,
        Math.max(radius, w * 0.53),
        Math.max(radius, Math.min(h * 0.075, w * 0.16)),
        0,
        0,
        Math.PI * 2,
      )
      ctx.fill()
    })
  if (!any)
    throw new Error(
      'This change is hidden in the photo. Move the subject into view or reframe before rendering.',
    )
  const output = surface(size.width, size.height)
  output.filter = 'blur(' + Math.max(1, Math.min(size.width, size.height) * 0.0025) + 'px)'
  output.drawImage(ctx.canvas, 0, 0, size.width, size.height)
  output.filter = 'none'
  output.drawImage(ctx.canvas, 0, 0, size.width, size.height)
  // Apply foreground protection last so neither shadow nor blur can paint
  // back over a stationary occluder.
  const protectedPixels = ctx.createImageData(width, height)
  let protect = false
  for (let i = 0; i < bits.length; i++) {
    if (occluder(i)) {
      protectedPixels.data[4 * i + 3] = 255
      protect = true
    }
  }
  if (protect) {
    ctx.putImageData(protectedPixels, 0, 0)
    output.globalCompositeOperation = 'destination-out'
    output.drawImage(ctx.canvas, 0, 0, size.width, size.height)
    output.globalCompositeOperation = 'source-over'
  }
  return output.canvas
}
