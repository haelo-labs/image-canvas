import { clamp } from '../canvas/camera.ts'
import type { Components } from './components.ts'
import type { Subject } from './model.ts'

export function interior(s: Subject, kit: Components) {
  const { solid, cube, pane, stone, dark, anchor, support } = kit
  const p = s.structure ?? {}
  const t = clamp(p.thickness ?? 0.075, 0.025, 0.2)
  function rim(y: number) {
    anchor('frontEdge', 0, y, 0.5)
    anchor('backEdge', 0, y, -0.5)
    anchor('leftEdge', -0.5, y, 0)
    anchor('rightEdge', 0.5, y, 0)
  }
  function legs(height: number, inset: number) {
    for (const side of [-1, 1])
      for (const end of [-1, 1]) solid(cube, side * inset, height / 2, end * inset, t, height, t, stone)
  }
  switch (s.kind) {
    case 'table':
      legs(1 - t, 0.39)
      solid(cube, 0, 1 - t / 2, 0, 1, t, 1)
      support('tabletop', 0, 1, 0, 1, 1)
      rim(1)
      for (const side of [-1, 1])
        for (const end of [-1, 1])
          anchor('top' + (end > 0 ? 'Front' : 'Back') + (side < 0 ? 'Left' : 'Right'), side / 2, 1, end / 2)
      break
    case 'chair':
    case 'sofa':
    case 'bed': {
      const chair = s.kind === 'chair'
      const sofa = s.kind === 'sofa'
      const seat = clamp(p.seat ?? (chair ? 0.48 : 0.54), 0.3, 0.72)
      const back = chair ? t : 0.16
      const arms = sofa ? 0.12 : 0
      if (chair) legs(seat - t, 0.39)
      else {
        legs(0.13, 0.38)
        solid(cube, 0, (seat - 0.04) / 2, 0, 0.98, seat - 0.25, 0.98, stone)
      }
      const cushion = chair ? t : 0.16
      const count = sofa ? clamp(s.structure?.bays ?? 3, 1, 6) : 1
      for (let i = 0; i < count; i++) {
        const w = (1 - 2 * arms) / count
        solid(cube, (i + 0.5 - count / 2) * w, seat - cushion / 2, back / 2, w, cushion, 1 - back)
      }
      solid(cube, 0, (1 + seat - cushion) / 2, (back - 1) / 2, 1, 1 - seat + cushion, back, stone)
      if (sofa)
        for (const side of [-1, 1])
          solid(cube, side * (0.5 - arms / 2), seat, back / 2, arms, 0.37, 1 - back, stone)
      if (s.kind === 'bed')
        for (const side of [-1, 1]) solid(cube, side * 0.23, seat + 0.055, -0.21, 0.42, 0.11, 0.21)
      support('seat', 0, seat, back / 2, 1 - 2 * arms, 1 - back)
      break
    }
    case 'shelf':
    case 'cabinet': {
      const count = Math.min(s.count, 8)
      const panel = Math.min(t, 0.32 / count)
      solid(pane, 0, 0.5, (t - 1) / 2, 1, 1, t, dark)
      for (const side of [-1, 1]) solid(cube, side * (0.5 - t / 2), 0.5, 0, t, 1, 1, stone)
      for (let i = 0; i <= count; i++) {
        const y = panel + ((1 - panel) * i) / count
        solid(cube, 0, y - panel / 2, 0, 1 - 2 * t, panel, 1)
        if (i === count) support('top', 0, 1, 0, 1, 1)
        else if (s.kind === 'shelf') support('shelf' + (i + 1), 0, y, t / 2, 1 - 2 * t, 1 - t)
        else {
          const mid = y + ((1 - panel) / count - panel) / 2
          solid(cube, 0, mid, 0.5 - t / 2, 1 - 2 * t, (1 - panel) / count - panel, t)
          solid(cube, 0, mid, 0.52, 0.17, 0.035, 0.05, dark)
        }
      }
      break
    }
    case 'wall': {
      const gap = clamp(p.openingWidth ?? 0, 0, 0.85)
      const x = clamp((p.opening ?? 0.5) - 0.5, (gap - 1) / 2, (1 - gap) / 2)
      if (gap) {
        for (const side of [-1, 1]) {
          const width = (1 - gap) / 2 - side * x
          if (width > 0.001) solid(pane, (side * (1 - width)) / 2, 0.5, 0, width, 1, 1)
        }
        solid(pane, x, 0.9, 0, gap, 0.2, 1)
        anchor('opening', x, 0, 0.5)
      } else solid(pane, 0, 0.5, 0, 1, 1, 1)
      anchor('wall', 0, 0.5, 0.5)
      break
    }
    case 'door':
    case 'window':
      solid(pane, 0, 0.5, -0.25, 1, 1, 0.5, s.kind === 'window' ? dark : stone)
      for (const side of [-1, 1]) {
        solid(cube, (side * (1 - t)) / 2, 0.5, 0, t, 1, 1)
        solid(cube, 0, 0.5 + (side * (1 - t)) / 2, 0, 1 - 2 * t, t, 1)
      }
      if (s.kind === 'door') {
        solid(cube, 0.33, 0.47, 0.25, 0.13, 0.025, 0.5, dark)
        anchor('entrance', 0, 0, 0.5)
      } else {
        const count = clamp(s.structure?.bays ?? 2, 1, 8)
        for (let i = 1; i < count; i++) solid(pane, i / count - 0.5, 0.5, 0, t / 3, 1, 0.75)
      }
      break
    default:
      solid(s.kind === 'platform' ? cube : pane, 0, 0.5, 0, 1, 1, 1, stone)
      rim(1)
      if (s.kind !== 'ceiling') support('top', 0, 1, 0, 1, 1)
  }
}
