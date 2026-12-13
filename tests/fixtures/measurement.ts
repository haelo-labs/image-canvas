import { Mesh, Vector3 } from 'three'
import type { Camera, Position, Reconstruction, Subject } from '../../src/spatial/model.ts'
import { sculpt } from '../../src/spatial/geometry.ts'
import { photoCamera } from '../../src/spatial/viewport.ts'

// The legacy analytical round trip still tests initialization independently
// of the resulting mesh. It no longer drives movement or editing.
export function initialRectangle(camera: Camera, s: Subject, p: Position) {
  const scale = camera.focal / -p.z
  const width = (s.width * scale) / camera.aspect
  return {
    x: 0.5 + (p.x * scale) / camera.aspect - width / 2,
    y: camera.horizon - (p.y + s.height) * scale,
    width,
    height: s.height * scale,
  }
}

export function measuredMesh(model: Reconstruction, s: Subject, position: Position, detail = 1) {
  const { group } = sculpt(s, detail)
  group.position.copy(position)
  group.updateMatrixWorld(true)
  const camera = photoCamera(model)
  const point = new Vector3()
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity
  group.traverse((o) => {
    if (!(o instanceof Mesh)) return
    const a = o.geometry.attributes.position
    for (let i = 0; i < a.count; i++) {
      point.fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld).project(camera)
      left = Math.min(left, (1 + point.x) / 2)
      top = Math.min(top, (1 - point.y) / 2)
      right = Math.max(right, (1 + point.x) / 2)
      bottom = Math.max(bottom, (1 - point.y) / 2)
    }
  })
  return { x: left, y: top, width: right - left, height: bottom - top }
}
