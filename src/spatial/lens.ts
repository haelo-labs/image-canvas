import { Matrix4, PerspectiveCamera, Vector3 } from 'three'
import type { Framing, Position } from './model.ts'

export const near = 0.025,
  far = 500

// 'horizon' retains the legacy name for the vertical principal point.
// A pitched lens also has a physical horizon, generally at a different y.
export function setLens(camera: PerspectiveCamera, frame: Framing, aspect: number) {
  camera.fov = (2 * Math.atan(0.5 / frame.focal) * 180) / Math.PI
  camera.setViewOffset(aspect, 1, (0.5 - (frame.principalX ?? 0.5)) * aspect, 0.5 - frame.horizon, aspect, 1)
  camera.position.copy(frame.eye)
  camera.lookAt(new Vector3().copy(frame.target))
  camera.rotateZ(frame.roll ?? 0)
  camera.updateMatrixWorld()
  return camera
}

export function lens(frame: Framing, aspect: number) {
  const camera = setLens(new PerspectiveCamera(50, aspect, near, far), frame, aspect)
  const matrix = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  const e = matrix.elements
  const depthAt = (p: Position) => e[3] * p.x + e[7] * p.y + e[11] * p.z + e[15]
  function project(p: Position) {
    const depth = depthAt(p)
    if (depth < near || depth > far) return
    const { x, y, z } = p
    return {
      x: 0.5 + (0.5 * (e[0] * x + e[4] * y + e[8] * z + e[12])) / depth,
      y: 0.5 - (0.5 * (e[1] * x + e[5] * y + e[9] * z + e[13])) / depth,
      depth,
    }
  }
  function unproject(x: number, y: number, depth: number): Position {
    const v = new Vector3(
      ((x - (frame.principalX ?? 0.5)) * aspect * depth) / frame.focal,
      ((frame.horizon - y) * depth) / frame.focal,
      -depth,
    ).applyMatrix4(camera.matrixWorld)
    return { x: v.x, y: v.y, z: v.z }
  }
  const dx = frame.eye.x - frame.target.x,
    dz = frame.eye.z - frame.target.z
  const azimuth = (Math.atan2(dx, dz) * 180) / Math.PI
  const elevation = (Math.atan2(frame.eye.y - frame.target.y, Math.hypot(dx, dz)) * 180) / Math.PI
  return { camera, matrix, depthAt, project, unproject, azimuth, elevation }
}
