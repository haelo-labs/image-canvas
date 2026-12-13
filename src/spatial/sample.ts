import { CylinderGeometry, IcosahedronGeometry, Vector3 } from 'three'
import { paintable, type ImageDocument } from '../document/model.ts'
import { originalLayer } from './cache.ts'
import type { Components } from './components.ts'
import { cyclist, type Rider } from './cyclist.ts'
import type { Reconstruction, Subject } from './model.ts'
import { projector, proxy } from './projection.ts'

// Survey points use a 2592 × 3888 copy of the full photograph. A level
// perspective camera and a common ground plane tie depth to road contacts.
const width = 2592, height = 3888, horizon = 1860, focal = 6450, eyeHeight = 1.48

export function shanghai(doc: ImageDocument, signal: AbortSignal): Reconstruction {
  signal.throwIfAborted()
  const original = {
    eye: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: -8.5 },
    focal: focal / height, horizon: horizon / height,
  }
  const aspect = doc.width / doc.height
  const camera = projector(original, aspect)
  const objects: Subject[] = []
  function add(
    id: string, name: string, kind: Subject['kind'],
    x: number, top: number, base: number, span: number, depth: number, yaw: number,
    extra: Partial<Subject> = {}, groundY = base,
  ) {
    const layer = doc.layers.find(l => l.id === id)
    if (!layer || !paintable(layer)) return
    const crop = originalLayer(layer)
    if (!crop) return
    const sx = layer.width / crop.width, sy = layer.height / crop.height
    const u = (layer.x + (x * doc.width / width - crop.x) * sx) / doc.width
    const v = (layer.y + (base * doc.height / height - crop.y) * sy) / doc.height
    // Signs and signals hang above the point where their support meets the street.
    const scale = eyeHeight / (groundY - horizon)
    const subject: Subject = {
      name, kind, yaw: yaw * Math.PI / 180, hasFront: true, count: 1, parts: [],
      origin: camera.unproject(u, v, scale * focal),
      width: span * scale * sx, height: (base - top) * scale * sy, depth: depth * sx,
      box: { x: 0, y: 0, width: 0, height: 0 },
      ...extra,
    }
    const box = camera.bounds(proxy(subject), subject.origin)
    if (!box) return
    const left = Math.max(box.x, 0), y = Math.max(box.y, 0)
    const right = Math.min(1, box.x + box.width), bottom = Math.min(1, box.y + box.height)
    if (left >= right || y >= bottom) return
    subject.box = { x: left, y, width: right - left, height: bottom - y }
    const margins = [y, left, 1 - bottom, 1 - right]
    subject.observation = {
      id: objects.length + 1, strategy: 'solid', confidence: 1, landmarks: [],
      role: kind === 'seated' && base >= 2800 ? 'subject' : 'background',
      edges: margins.map(m => m === 0 ? 'cropped' : 'visible'),
      visibility: margins.includes(0) ? 'cropped' : 'complete',
    }
    objects.push(subject)
  }

  add('buildings', 'Corner building', 'building', 567, -339, 2230, 2980, 7, 9, {
    count: 3, structure: { bays: 5, stories: [1, 0.92, 0.91] },
  })
  add('buildings', 'Brick building', 'building', 3140, 152, 2180, 2340, 6, -25, {
    count: 3, structure: { bays: 5, pitch: 0.25 },
  })
  add('buildings', 'Utility pole', 'custom', 1874, -750, 2435, 177, 0.46, 0, { buildShape: pole })
  add('buildings', 'Signal pole', 'custom', 1570, -400, 2440, 115, 0.29, 0, { buildShape: pole })
  add('buildings', 'Street pole', 'custom', 2280, -320, 2410, 79, 0.21, 0, { buildShape: pole })
  add('buildings', 'Plane tree behind signal', 'tree', 1270, 640, 2295, 640, 1.8, 0, { buildShape: tree })
  add('road', 'Lane marking', 'floor', 1296, 2798, 2800, 5510, 3.1, 19, {
    buildShape: ({ pane, solid }) => solid(pane, 0, 0, 0, 9, 0.003, 0.112),
  })
  add('tree', 'Plane tree', 'tree', 185, 0, 2295, 1060, 2.4, 0, { buildShape: tree })
  add('signal', 'Traffic lights', 'custom', 1450, 903, 1664, 235, 0.49, -32, { buildShape: lights }, 2450)
  add('bike-lane', 'Riverside bike lane', 'custom', 1810, 1150, 1346, 354, 0.22, 12, {
    buildShape: kit => sign(kit, true),
  }, 2446)
  add('street-sign', 'Sichuan Road', 'custom', 2345, 1050, 2470, 457, 0.55, -29, {
    buildShape: kit => sign(kit, false),
  })

  // Each pair of tyre contacts fixes the bike's ground centre and heading.
  function rider(id: string, name: string, style: Rider, x: number, top: number, base: number,
    span: number, depth: number, yaw: number) {
    add(id, name, style === 'scooter' ? 'vehicle' : 'seated', x, top, base, span, depth, yaw,
      { buildShape: kit => cyclist(style, kit) })
  }
  rider('scooters', 'Distant scooter', 'helmet', 200, 1920, 2508, 267, 1.46, -166)
  rider('scooters', 'Red jacket on scooter', 'helmet', 40, 1830, 2684, 339, 1.55, -164)
  rider('gray-rider', 'Gray sweater', 'gray', 1215, 1802, 2584, 359, 1.44, -156)
  rider('puffer', 'White puffer', 'puffer', 1943, 1760, 2666, 393, 1.47, -162)
  rider('yellow-bike', 'Black jacket on yellow bike', 'jacket', 600, 1728, 2906, 682, 1.16, -141)
  rider('blue-bike', 'Cyclist on blue bike', 'bun', 1002, 1786, 2837, 583, 1.26, -145)
  rider('white-jacket', 'White jacket on yellow bike', 'hood', 1622, 1782, 3130, 888, 1.07, -136)
  rider('right-rider', 'Cyclist in black cap', 'cap', 2298, 1726, 3084, 753, 1.31, -151)
  rider('scooter-bag', 'Foreground scooter', 'scooter', 2635, 2130, 3370, 646, 1.43, -170)

  if (!objects.length) throw new Error('Move a sample subject back onto the canvas to open the 3D scene.')
  // Open from the basket side, where the wheel pairs are clearly visible.
  return {
    aspect, focal: original.focal, horizon: original.horizon, original, objects, depthSource: 'layout',
    workspaceDirection: { x: -0.46, y: 0.3, z: 1 },
  }
}

function pole({ solid, stone }: Components) {
  solid(new CylinderGeometry(0.39, 0.5, 1, 20), 0, 0.5, 0, 1, 1, 1, stone)
}

function sign({ solid, cube, dark, stone }: Components, lane: boolean) {
  if (!lane) solid(new CylinderGeometry(0.036, 0.045, 2.45, 16), 0, 1.225, 0, 1, 1, 1, stone)
  solid(cube, 0, 2.4, 0.063, 1, 0.428, 0.052)
  if (lane) {
    for (const dir of [-1, 1])
      solid(cube, -0.401, 2.4 + dir * 0.048, 0.095, 0.027, 0.144, 0.015, dark).rotation.z = -dir * 0.64
  } else solid(cube, 0, 2.465, 0.09, 0.982, 0.27, 0.011, dark)
}

function lights({ solid, cube, stone, dark }: Components) {
  solid(new CylinderGeometry(0.046, 0.05, 1.45, 16), 0.19, 2.285, 0, 1, 1, 1, stone)
  solid(cube, 0, 2.18, 0, 0.34, 1.24, 0.13, dark)
  const hood = new CylinderGeometry(0.113, 0.121, 0.14, 24)
  for (let i = 0; i < 5; i++)
    solid(hood, 0, 1.69 + i * 0.245, 0.124, 1, 1, 1, i === 2 ? stone : dark).rotation.x = Math.PI / 2
}

function tree({ solid, dark, stone }: Components) {
  const branch = new CylinderGeometry(0.68, 1, 1, 9)
  const leaves = new IcosahedronGeometry(1, 1)
  function limb(a: Vector3, b: Vector3, r: number) {
    const delta = b.clone().sub(a)
    const center = a.clone().lerp(b, 0.5)
    solid(branch, center.x, center.y, center.z, r, delta.length() + r, r, dark)
      .quaternion.setFromUnitVectors(new Vector3(0, 1, 0), delta.normalize())
  }
  const fork = new Vector3(0, 0.41, 0)
  limb(new Vector3(), fork, 0.033)
  for (let i = 0; i < 6; i++) {
    const angle = 2.4 * i
    const tip = new Vector3(Math.cos(angle) * 0.18, 0.73 + 0.032 * i, Math.sin(angle) * 0.18)
    limb(fork, tip, 0.016)
    for (const side of [-1, 1]) {
      const end = tip.clone().add(new Vector3(0.065 * side, 0.08, 0.049 * side))
      limb(tip, end, 0.006)
      solid(leaves, end.x, end.y, end.z, 0.053, 0.044, 0.067, stone)
    }
  }
}
