import type { ImageDocument } from '../document/model.ts'
import { reconstruct } from './model.ts'
import { refineLayout } from './reconstruction.ts'

// Hand-placed observations for Last Light. Use the actual layer transforms
// so the boat, sun and trees follow local edits, even after undo or resize.
export function lastLight(doc: ImageDocument, signal: AbortSignal) {
  const objects: object[] = []
  function add(id: string, name: string, kind: string, depthCm: number,
    left: number, top: number, right: number, bottom: number, extra: object = {}) {
    const layer = doc.layers.find(layer => layer.id === id)
    if (!layer?.visible) return
    const x = (n: number) => 1000 * (layer.x + layer.width * n) / doc.width
    const y = (n: number) => 1000 * (layer.y + layer.height * n) / doc.height
    objects.push({ name, kind, depthCm, box: [y(top), x(left), y(bottom), x(right)], ...extra })
  }
  add('boat', 'Crimson sail', 'sailboat', 600, .27, .03, .69, .61, { yaw: -14 })
  add('sun', 'Sun', 'sphere', 4200, 0, 0, 1, 1, {role: 'distant'})
  add('ridge', 'Alpenglow', 'terrain', 2800, 0, .04, 1, .92, {
    ridge: [53,48,57,65,58,87,100,78,61,44,32,28,21,32,42,49,46],
  })
  add('headland', 'Far pines', 'terrain', 1450, .05, .33, 1, .8, {
    ridge: [3,6,9,13,16,24,28,35,42,48,53,69,67,81,78,99,93],
  })
  for (let i = 0; i < 7; i++) {
    const left = .35 + i * .087
    add('headland', 'Pine ' + (i + 1), 'conifer', 1200, left, .64 - .034 * i, left + .085, .79)
  }
  add('forest', 'Lakeside forest', 'terrain', 410, 0, .04, .82, 1, {
    ridge: [98,96,92,82,84,66,59,54,49,39,34,32,23,12,11,5,0],
  })
  const layout = reconstruct(JSON.stringify({focal: 1050, horizon: 585, focusCm: 650, objects}), doc)
  return refineLayout(layout, undefined, signal, doc)
}
