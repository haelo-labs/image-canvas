import { BoxGeometry, ConeGeometry, TorusGeometry } from 'three'
import { clamp } from '../canvas/camera.ts'
import type { Components } from './components.ts'
import type { Subject } from './model.ts'

// A closed roof, from wide eaves to a much narrower ridge. The deformed
// bottom corners have the same height as the corresponding named landmarks.
export function hipRoof(flare: number, resolution: number) {
  const segments = 2 * Math.max(2, Math.round(6 * resolution))
  const roof = new BoxGeometry(1, 1, 1, segments, Math.round(8 * resolution), segments)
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

export function building(s: Subject, kit: Components, resolution: number) {
  const { solid, cube, pane, stone, dark, anchor, segments } = kit
  const pagoda = s.kind === 'pagoda'
  const spire = clamp(s.structure?.spire ?? 0.195, 0.12, 0.47)
  const { bays, taper, opening, openingWidth, pitch, curvature, overhang, stories } = s.structure ?? {}
  const n = s.count
  const flare = curvature ?? (pagoda ? 1 : 0)
  const roof = pagoda || pitch ? hipRoof(flare, resolution * Math.min(1, Math.sqrt(6 / n))) : undefined
  const trim = n > 6 ? pane : cube
  const bayCount = clamp(Math.round(bays ?? 3), 1, 7)
  const entry = clamp((opening ?? 0.5) - 0.5, -0.39, 0.39)
  const weights = Array.from({ length: n }, (_, i) => clamp(stories?.[i] ?? 1, 0.08, 1))
  const total = weights.reduce((sum, value) => sum + value, 0)
  solid(cube, 0, 0.025, 0, 1, 0.05, 1, stone)
  anchor('foundation', 0, 0, 0)
  anchor('frontEdge', 0, 0, 0.5)
  let y = 0.05
  for (let i = 0; i < n; i++) {
    const story = ((pagoda ? 0.975 - spire : 0.92) * weights[i]) / total
    const w = (pagoda ? 0.74 : 0.94) * (1 - (i / n) * (taper ?? (pagoda ? 0.42 : 0)) * 0.95)
    // Let adjacent floors meet inside the cornice. No daylight between levels.
    solid(cube, 0, y + story * 0.5, 0, w, story, w)
    const doorWidth = clamp(openingWidth ?? 0.194, 0.06, 1 - 2 * Math.abs(entry))
    if (i === 0) {
      anchor('entrance', entry * w, y, w / 2)
      anchor('entranceCenter', entry * w, y + 0.34 * story, w / 2)
      anchor('wall', 0, y + 0.5 * story, w / 2)
    }
    for (const side of [-1, 1]) {
      function aperture(u: number, front: boolean, door = false) {
        const width = (door ? doorWidth : 0.58 / bayCount) * w
        const base = door ? 0 : 0.165
        const height = door ? 0.68 : 0.53
        const tile = (v: number, dx: number, dy: number, offset: number, material = stone) => {
          const edge = side * (w * 0.5 + offset)
          if (front) solid(pane, u * w, y + v * story, edge, dx, dy * story, 0.015, material)
          else solid(pane, edge, y + v * story, u * w, 0.015, dy * story, dx, material)
        }
        tile(base + height / 2, width, height, 0, dark)
        tile(base + height / 2, width * 0.055, height, 0.007)
        tile(0.55, width, 0.022, 0.008)
        tile(base + 0.015, width * 1.12, 0.04, 0.014)
      }
      const hasEntry = i === 0 && side > 0
      if (hasEntry) aperture(entry, true, true)
      for (let j = 0; j < bayCount; j++) {
        const u = ((j + 0.5) / bayCount - 0.5) * 0.93
        if (!hasEntry || Math.abs(u - entry) > (doorWidth + 0.62 / bayCount) / 2) aperture(u, true)
        aperture(u, false)
      }
      if (pagoda)
        for (const corner of [-1, 1])
          solid(trim, corner * w * 0.5, y + story * 0.46, side * w * 0.5, 0.054, story * 0.92, 0.054, stone)
    }
    const cornice = w * (pagoda ? 1.1 : 1.035 + (overhang ?? 0) * 0.24)
    solid(cube, 0, y + (pagoda ? 0.87 : 0.985) * story, 0, cornice, story * 0.055, cornice, stone)
    const level = 'roof' + (i + 1)
    if (roof && (pagoda || i === n - 1)) {
      const span = w * (1 + (overhang ?? (pagoda ? 0.45 : 0.13)))
      const rise = story * clamp(pitch ?? 0.39, 0.1, 0.82)
      const roofY = y + story * (pagoda ? 0.99 : 1) + (pagoda ? 0 : rise * 0.44)
      solid(roof, 0, roofY, 0, span, rise, span, stone)
      if (pagoda) solid(roof, 0, roofY - 0.03 * story, 0, span * 0.972, rise, span * 0.972, dark)
      const tip = roofY + rise * (0.32 * flare - 0.5)
      anchor(level + 'Left', -span / 2, tip, span / 2)
      anchor(level + 'Right', span / 2, tip, span / 2)
    } else {
      anchor(level + 'Left', -cornice / 2, y + story, cornice / 2)
      anchor(level + 'Right', cornice / 2, y + story, cornice / 2)
    }
    if (pagoda) {
      solid(cube, 0, y + 0.1 * story, 0, w * 1.32, story * 0.055, w * 1.32, stone)
      for (const side of [-1, 1]) {
        solid(trim, 0, y + 0.29 * story, side * w * 0.62, 1.27 * w, 0.033 * story, 0.022)
        solid(trim, side * w * 0.62, y + 0.29 * story, 0, 0.022, 0.033 * story, 1.27 * w)
        const posts = bayCount + 1
        for (let j = -posts; j <= posts; j++) {
          const offset = (j * 0.6 * w) / posts
          solid(pane, offset, y + story * 0.2, side * w * 0.62, 0.012, story * 0.18, 0.012, stone)
          solid(pane, side * w * 0.62, y + story * 0.2, offset, 0.012, story * 0.18, 0.012, stone)
        }
      }
    }
    y += story
  }
  if (pagoda) {
    solid(new ConeGeometry(0.021, spire, segments(32)), 0, 1.021 - spire / 2, 0, 1, 1, 1, stone)
    anchor('spireTip', 0, 1.021, 0)
    const finial = new TorusGeometry(0.39, 0.11, segments(12), segments(36))
    for (let i = 0; i < 7; i++) {
      const w = 0.054 - i * 0.004
      solid(finial, 0, 1.021 - ((0.137 - i * 0.016) * spire) / 0.195, 0, w, w, 0.045).rotation.x = Math.PI / 2
    }
  }
}

export function fence(s: Subject, { solid, cube, stone, anchor }: Components) {
  const { opening, openingWidth, bays } = s.structure ?? {}
  const half = openingWidth || opening !== undefined ? clamp(openingWidth ?? 0.22, 0, 0.85) / 2 : 0
  const center = clamp((opening ?? 0.5) - 0.5, -0.5 + half, 0.5 - half)
  const spans = half
    ? [
        [-0.5, center - half],
        [center + half, 0.5],
      ]
    : [[-0.5, 0.5]]
  if (half) anchor('opening', center, 0, 0)
  for (const [left, right] of spans) {
    const length = right - left
    if (length < 0.04) continue
    const count = Math.max(1, Math.round(length * clamp(bays ?? 4, 1, 8) * 6))
    for (let i = 0; i <= count; i++) {
      const main = i === count || i % 6 === 0
      const x = left + 0.02 + ((length - 0.04) * i) / count
      solid(cube, x, 0.5, 0, main ? 0.03 : 0.016, main ? 1 : 0.84, 0.09, stone)
      if (main) solid(cube, x, 0.99, 0, 0.04, 0.06, 0.19)
    }
    for (const y of [0.12, 0.87]) solid(cube, (left + right) / 2, y, 0, length, 0.077, 0.14)
  }
}

export function stairs(n: number, { solid, cube, stone, clay, anchor, support }: Components) {
  for (let i = 0; i < n; i++) {
    const y = (i + 1) / n
    const z = 0.5 - (i + 0.5) / n
    solid(cube, 0, y / 2 - 0.045 / n, z, 1, y - 0.09 / n, 1 / n, i % 2 ? stone : clay)
    solid(cube, 0, y - 0.065 / n, z, 1.014, 0.13 / n, 1 / n)
    support('tread' + (i + 1), 0, y, z, 1, 1 / n)
  }
  anchor('landing', 0, 1, -0.5)
  anchor('bottom', 0, 0, 0.5)
}
