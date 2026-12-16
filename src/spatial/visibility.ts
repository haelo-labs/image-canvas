import type { Rect } from '../document/model.ts'
import type { Framing, Placements, Reconstruction } from './model.ts'
import type { SurfaceMesh } from './evidence.ts'
import { near, far } from './lens.ts'
import { clippedTriangle, projector, proxy } from './projection.ts'

// A bit per object retains each unoccluded silhouette for overlap analysis.
// Camera depth is perspective correct at pixel centres. This pass runs on
// reconstruction and commit only, never on a pointer or animation event.
export function visibility(
  scene: Reconstruction,
  positions: Placements,
  frame: Framing,
  width: number,
  height: number,
  // Optional high-detail geometry for the local pass. Layout, editing and
  // render references always use the original cached proxies.
  meshes?: readonly SurfaceMesh[],
) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    Math.min(width, height) < 1 ||
    width * height > 4_194_304 ||
    scene.objects.length > 24
  )
    throw new RangeError('Invalid visibility budget')
  const view = projector(frame, scene.aspect)
  const ids = new Uint8Array(width * height)
  const masks = new Uint32Array(ids.length)
  const depth = new Float32Array(ids.length).fill(Infinity)
  let bit = 0,
    id = 0

  function triangle(
    ax: number,
    ay: number,
    ad: number,
    bx: number,
    by: number,
    bd: number,
    cx: number,
    cy: number,
    cd: number,
  ) {
    ax = (1 + ax / ad) * width * 0.5 - 0.5
    ay = (1 - ay / ad) * height * 0.5 - 0.5
    bx = (1 + bx / bd) * width * 0.5 - 0.5
    by = (1 - by / bd) * height * 0.5 - 0.5
    cx = (1 + cx / cd) * width * 0.5 - 0.5
    cy = (1 - cy / cd) * height * 0.5 - 0.5
    const l = Math.max(0, Math.ceil(Math.min(ax, bx, cx))),
      r = Math.min(width - 1, Math.floor(Math.max(ax, bx, cx)))
    const t = Math.max(0, Math.ceil(Math.min(ay, by, cy))),
      b = Math.min(height - 1, Math.floor(Math.max(ay, by, cy)))
    if (r < l || b < t) return
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
    if (area >= -1e-10) return // screen Y runs down. Match Three's FrontSide.
    const ux = (cy - ay) / area,
      uy = (ax - cx) / area,
      vx = (ay - by) / area,
      vy = (bx - ax) / area
    const inv = 1 / ad,
      du = 1 / bd - inv,
      dv = 1 / cd - inv
    for (let y = t; y <= b; y++) {
      let u = (l - ax) * ux + (y - ay) * uy,
        v = (l - ax) * vx + (y - ay) * vy
      for (let i = y * width + l, end = y * width + r; i <= end; i++, u += ux, v += vx) {
        if (u < -1e-8 || v < -1e-8 || u + v > 1 + 1e-8) continue
        masks[i] |= bit
        const z = 1 / (inv + u * du + v * dv)
        if (z < depth[i]) {
          ids[i] = id
          depth[i] = z
        }
      }
    }
  }

  scene.objects.forEach((s, i) => {
    const p = positions[i]
    if (!p) return
    bit = 1 << i
    id = i + 1
    const mesh = meshes?.[i] ?? proxy(s),
      tri = mesh.indices
    const v = view.coordinates(mesh, p)
    for (let j = 0; j < tri.length; j += 3) {
      const a = tri[j] * 3,
        b = tri[j + 1] * 3,
        c = tri[j + 2] * 3
      const lo = Math.min(v[a + 2], v[b + 2], v[c + 2]),
        hi = Math.max(v[a + 2], v[b + 2], v[c + 2])
      if (hi < near || lo > far) continue
      if (lo >= near && hi <= far) {
        triangle(v[a], v[a + 1], v[a + 2], v[b], v[b + 1], v[b + 2], v[c], v[c + 1], v[c + 2])
      } else {
        const poly = clippedTriangle(v, a, b, c)
        for (let k = 2; k < poly.length; k++) {
          const u = poly[0],
            w = poly[k - 1],
            q = poly[k]
          triangle(u.x, u.y, u.d, w.x, w.y, w.d, q.x, q.y, q.d)
        }
      }
    }
  })
  const stats = scene.objects.map(() => ({
    area: 0,
    visible: 0,
    left: width,
    top: height,
    right: 0,
    bottom: 0,
    occluders: new Uint32Array(scene.objects.length),
  }))
  for (let i = 0; i < ids.length; i++) {
    const front = ids[i] - 1
    if (front < 0) continue
    const x = i % width,
      y = Math.floor(i / width),
      s = stats[front]
    s.visible++
    s.left = Math.min(s.left, x)
    s.right = Math.max(s.right, x + 1)
    s.top = Math.min(s.top, y)
    s.bottom = Math.max(s.bottom, y + 1)
    for (let bits = masks[i]; bits; bits &= bits - 1) {
      const j = 31 - Math.clz32(bits & -bits)
      stats[j].area++
      if (j !== front) stats[j].occluders[front]++
    }
  }
  const objects = stats.map(({ area, visible, left, top, right, bottom, occluders }) => {
    const box: Rect | undefined = visible
      ? {
          x: left / width,
          y: top / height,
          width: (right - left) / width,
          height: (bottom - top) / height,
        }
      : undefined
    return { area, visible, box, occluders }
  })
  return { width, height, ids, depth, masks, objects }
}

export function silhouetteIoU(a: Uint8Array, b: Uint8Array, id = 1) {
  if (a.length !== b.length) throw new RangeError('Mismatched silhouettes')
  let union = 0,
    intersection = 0
  for (let i = 0; i < a.length; i++) {
    if (a[i] === id || b[i] === id) union++
    if (a[i] === id && b[i] === id) intersection++
  }
  return union ? intersection / union : 0
}
