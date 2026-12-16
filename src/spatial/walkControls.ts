import { Box3, MathUtils, Vector3, type Group, type PerspectiveCamera } from 'three'
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js'

// Use the editable body, excluding the contact shadow. Re-read world transforms
// after edits so framing always follows the current placement and visibility.
function bodyBounds(groups: Group[], selected = -1) {
  const boxes: Box3[] = []
  groups.forEach((group, i) => {
    if (!group.visible || !group.children.length || (selected >= 0 && selected !== i)) return
    group.updateWorldMatrix(true, false)
    const box = new Box3().setFromObject(group.children[0])
    if (!box.isEmpty()) boxes.push(box)
  })
  return boxes
}

// Score standing positions by visible coverage across the frame. Clearance is
// only used to choose a starting point. Walking has no collision boundary.
function standingView(boxes: Box3[], eyeHeight: number, aspect: number, tangent: number) {
  const items = boxes.map(box => {
    const size = box.getSize(new Vector3())
    return { point: box.getCenter(new Vector3()), height: size.y, width: Math.hypot(size.x, size.z) }
  })
  const tx = tangent * aspect
  let best: { eye: Vector3; yaw: number; pitch: number; range: number; score: number } | undefined
  for (const { point, width, height } of items) {
    const range = Math.max(width * 0.75, width * 0.36 / tx, height * 0.68 / tangent + width * 0.28, 0.25)
    for (let k = 0; k < 24; k++) {
      const az = 2 * Math.PI * k / 24
      const eye = new Vector3(point.x - Math.sin(az) * range, eyeHeight, point.z + Math.cos(az) * range)
      const clearance = Math.min(...boxes.map(box => box.distanceToPoint(eye)))
      if (clearance < 0.28) continue
      const pitch = Math.atan2(point.y - eyeHeight, range)
      for (const offset of [-0.39, 0, 0.39]) {
        const yaw = az + Math.atan(tx * offset)
        const bins = [0, 0, 0, 0, 0]
        for (const item of items) {
          const x = item.point.x - eye.x, z = item.point.z - eye.z
          const depth = x * Math.sin(yaw) - z * Math.cos(yaw)
          if (depth <= 0.1) continue
          const u = (x * Math.cos(yaw) + z * Math.sin(yaw)) / (depth * tx)
          if (Math.abs(u) >= 1) continue
          const fill = item.height / (2 * depth * tangent)
          const slot = Math.min(4, Math.floor((1 + u) * 2.5))
          bins[slot] = Math.max(bins[slot], (1 - 0.45 * u ** 2) * Math.min(1, fill * 1.65, 1 / fill))
        }
        const score = bins.reduce((s, value) => s + value, 0) + 0.22 * Math.cos(yaw)
          - 2 * Math.max(0, 1 - clearance / (height * 0.68))
        if (!best || score > best.score) best = { eye, pitch, yaw, range, score }
      }
    }
  }
  return best
}

export function walkControls(
  camera: PerspectiveCamera,
  controls: OrbitControls,
  canvas: HTMLCanvasElement,
  groups: Group[],
  eyeHeight: number,
  redraw: () => void,
) {
  const host = canvas.ownerDocument.defaultView!
  const events = new AbortController()
  const options = { signal: events.signal }
  const pointers = new Map<number, { x: number; y: number; pan: boolean }>()
  const keys = new Set<string>()
  const movement = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE'])
  let enabled = false, frozen = false, frame = 0, last = 0

  function stop() {
    if (frame) host.cancelAnimationFrame(frame)
    frame = 0
    keys.clear()
    for (const id of pointers.keys()) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id)
    pointers.clear()
  }

  function look(yaw: number, pitch: number, distance: number) {
    // Keep an upright camera at the poles and allow unlimited yaw.
    const pole = Math.PI / 2 - 1e-5
    camera.rotation.set(MathUtils.clamp(pitch, -pole, pole), -yaw, 0, 'YXZ')
    controls.target.copy(camera.position).addScaledVector(camera.getWorldDirection(new Vector3()), distance)
    redraw()
  }
  function translate(delta: Vector3) {
    camera.position.add(delta)
    controls.target.add(delta)
    camera.updateMatrixWorld()
    redraw()
  }

  function inside() {
    stop()
    const pose = standingView(bodyBounds(groups), eyeHeight, camera.aspect, Math.tan(MathUtils.degToRad(29)))
    if (!pose) return
    camera.fov = 58
    camera.clearViewOffset()
    camera.position.copy(pose.eye)
    look(pose.yaw, pose.pitch, pose.range)
  }

  function snap(angle: number | 'above', selected: number) {
    stop()
    const boxes = bodyBounds(groups, selected)
    if (!boxes.length) return
    const bounds = boxes.reduce((box, part) => box.union(part), new Box3())
    const center = bounds.getCenter(controls.target)
    const elevation = MathUtils.degToRad(angle === 'above' ? 62 : 6)
    const azimuth = MathUtils.degToRad(angle === 'above' ? 28 : angle)
    // On a portrait viewport widen the vertical lens instead of forcing
    // the camera far behind the subject to accommodate a narrow screen.
    const minHorizontal = selected < 0 ? 46 : 36
    const portraitFov = 2 * Math.atan(Math.tan(MathUtils.degToRad(minHorizontal / 2)) / camera.aspect)
    camera.fov = MathUtils.clamp(MathUtils.radToDeg(portraitFov), selected < 0 ? 52 : 47, 94)
    camera.clearViewOffset()
    const ty = Math.tan(MathUtils.degToRad(camera.fov / 2)), tx = ty * camera.aspect
    const s = Math.sin(elevation), c = Math.cos(elevation)
    // Fit a full turn at one distance. The four frustum planes must each
    // clear the cylinder swept out by each subject as the camera orbits.
    let distance = 0.1
    for (const { min, max } of boxes) {
      const radius = Math.hypot(Math.max(center.x - min.x, max.x - center.x), Math.max(center.z - min.z, max.z - center.z))
      for (const y of [min.y - center.y, max.y - center.y]) {
        distance = Math.max(distance,
          radius * Math.hypot(c, 1 / tx) + y * s,
          radius * Math.abs(c - s / ty) + y * (s + c / ty),
          radius * Math.abs(c + s / ty) + y * (s - c / ty))
      }
    }
    // Leave room beneath a single subject for the editing toolbar.
    const margin = selected < 0 ? 1.12 : 1.23
    camera.position.setFromSphericalCoords(distance * margin, Math.PI / 2 - elevation, azimuth).add(center)
    camera.lookAt(center)
    camera.updateMatrixWorld()
    redraw()
  }

  function move(now: number) {
    frame = 0
    const seconds = MathUtils.clamp((now - last) / 1000, 0, 0.1)
    last = Math.max(last, now)
    const x = +keys.has('KeyD') - +keys.has('KeyA')
    const y = +keys.has('KeyE') - +keys.has('KeyQ')
    const z = +keys.has('KeyW') - +keys.has('KeyS')
    if (!x && !y && !z) return
    const forward = camera.getWorldDirection(new Vector3())
    forward.setY(0).normalize()
    const delta = new Vector3(-forward.z, 0, forward.x).multiplyScalar(x).addScaledVector(forward, z)
    const speed = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 4.8 : 1.55
    translate(delta.setY(y).normalize().multiplyScalar(speed * seconds))
    frame = host.requestAnimationFrame(move)
  }
  function press(code: string, down: boolean) {
    if (!enabled || frozen || (!movement.has(code) && code !== 'ShiftLeft' && code !== 'ShiftRight')) return
    if (keys.has(code) === down) return
    if (down) keys.add(code)
    else keys.delete(code)
    if (!frame && movement.has(code)) {
      // Even a quick tap between animation frames should move one small step.
      last = host.performance.now()
      move(last + 12)
    }
  }
  canvas.addEventListener('keydown', e => {
    if (!enabled || frozen || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return
    if (movement.has(e.code)) e.preventDefault()
    if (!e.repeat) press(e.code, true)
  }, options)
  host.addEventListener('keyup', e => press(e.code, false), options)
  host.addEventListener('blur', stop, options)
  canvas.addEventListener('blur', stop, options)

  canvas.addEventListener('pointerdown', e => {
    if (!enabled || frozen || pointers.size >= 2) return
    canvas.focus({ preventScroll: true })
    canvas.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, pan: e.button !== 0 || e.shiftKey })
  }, options)
  for (const name of ['pointercancel', 'pointerup', 'lostpointercapture'] as const)
    canvas.addEventListener(name, e => pointers.delete(e.pointerId), options)
  canvas.addEventListener('pointermove', e => {
    const point = pointers.get(e.pointerId)
    if (!point) return
    const dx = e.clientX - point.x, dy = e.clientY - point.y
    const other = [...pointers.values()].find(p => p !== point)
    const before = other && Math.hypot(other.x - point.x, other.y - point.y)
    point.x = e.clientX
    point.y = e.clientY
    const h = Math.max(1, canvas.clientHeight)
    const range = camera.position.distanceTo(controls.target)
    const forward = camera.getWorldDirection(new Vector3())
    if (other || point.pan) {
      const scale = 2 * Math.min(range, 3) * Math.tan(MathUtils.degToRad(camera.fov / 2)) / h
      const delta = new Vector3(-dx, dy, 0).applyQuaternion(camera.quaternion).multiplyScalar(other ? scale / 2 : scale)
      if (other && before && before > 1) {
        const after = Math.hypot(other.x - point.x, other.y - point.y)
        if (after > 1) delta.addScaledVector(forward, Math.log(after / before) * 2.3)
      }
      translate(delta)
    } else {
      const gain = MathUtils.degToRad(camera.fov) * 1.8 / h
      const pitch = Math.atan2(forward.y, Math.hypot(forward.x, forward.z))
      look(Math.atan2(forward.x, -forward.z) + dx * gain, pitch - dy * gain, range)
    }
  }, options)
  canvas.addEventListener('contextmenu', e => { if (enabled && !frozen) e.preventDefault() }, options)
  canvas.addEventListener('wheel', e => {
    if (!enabled || frozen) return
    e.preventDefault()
    const unit = e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? canvas.clientHeight : 1
    translate(camera.getWorldDirection(new Vector3()).multiplyScalar(MathUtils.clamp(-0.004 * unit * e.deltaY, -2.3, 2.3)))
  }, { ...options, passive: false })

  return {
    enable(walk: boolean) {
      if (!walk) stop()
      enabled = walk
    },
    freeze(value: boolean) {
      if (value) stop()
      frozen = value
    },
    inside,
    snap,
    press,
    destroy() {
      enabled = false
      events.abort()
      stop()
    },
  }
}
