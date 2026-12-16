import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { Box3, BoxGeometry, Group, Mesh, PerspectiveCamera, Vector3 } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { walkControls } from '../src/spatial/walkControls.ts'

function setup(t: TestContext, aspect = 1.65) {
  let now = 0, draws = 0
  let callback: FrameRequestCallback | undefined
  const host = Object.assign(new EventTarget(), {
    performance: { now: () => now },
    requestAnimationFrame(fn: FrameRequestCallback) { callback = fn; return 1 },
    cancelAnimationFrame() { callback = undefined },
  })
  const captured = new Set<number>()
  const canvas = Object.assign(new EventTarget(), {
    clientHeight: 700, ownerDocument: { defaultView: host }, focus() {},
    setPointerCapture(id: number) { captured.add(id) },
    hasPointerCapture(id: number) { return captured.has(id) },
    releasePointerCapture(id: number) { captured.delete(id) },
  }) as unknown as HTMLCanvasElement
  const camera = new PerspectiveCamera(50, aspect, 0.01, 500)
  const controls = new OrbitControls(camera)
  camera.position.set(0, 1.55, 0)
  controls.target.set(0, 1.55, -5)
  controls.update()
  const groups = [-1.4, 1].map((x, i) => {
    const body = new Mesh(new BoxGeometry(1, 2, 1.25))
    body.position.y = 1
    const group = new Group().add(body, new Mesh(new BoxGeometry(200, 0.1, 200)))
    group.position.set(x, 0, -4 - i)
    return group
  })
  const walk = walkControls(camera, controls, canvas, groups, 1.55, () => { draws++ })
  t.after(() => walk.destroy())
  function tick(ms = 20) {
    now += ms
    const frame = callback
    callback = undefined
    frame?.(now)
  }
  function send(name: string, attrs: Record<string, unknown> = {}) {
    const e = Object.assign(new Event(name, { cancelable: true }), { button: 0, pointerId: 1, clientX: 0, clientY: 0, ...attrs })
    canvas.dispatchEvent(e)
    return e
  }
  return { walk, camera, groups, controls, host, captured, tick, send, draws: () => draws }
}

test('orbit presets frame the current meshes through a full turn and ignore shadows', t => {
  const { walk, groups, controls, camera } = setup(t, 0.58)
  const distances = new Set<number>()
  for (const angle of [0, 45, 90, 180, 270, 360, 'above'] as const) {
    walk.snap(angle, -1)
    if (angle !== 'above') distances.add(+controls.getDistance().toFixed(6))
    for (const group of groups) {
      const { min, max } = new Box3().setFromObject(group.children[0])
      for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) {
        const p = new Vector3(x, y, z).project(camera)
        assert.ok(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) <= 1)
      }
    }
    assert.ok(controls.getDistance() < 9)
  }
  assert.equal(distances.size, 1)
  groups[1].position.x = 5
  walk.snap(90, 1)
  assert.ok(controls.target.distanceTo(new Vector3(5, 1, -5)) < 1e-8)
  assert.ok(camera.position.x > 5)
  groups[1].visible = false
  walk.snap(180, -1)
  assert.ok(controls.target.distanceTo(new Vector3(-1.4, 1, -4)) < 1e-8)
  assert.ok(camera.position.z < -4)
})

test('Inside enters at eye height and hands the exact walked pose back to Orbit and Reframe', t => {
  const { walk, groups, controls, camera, send } = setup(t)
  walk.inside()
  assert.equal(camera.position.y, 1.55)
  assert.equal(camera.fov, 58)
  assert.ok(groups.every(group => new Box3().setFromObject(group.children[0]).distanceToPoint(camera.position) >= 0.28))
  walk.enable(true)
  send('pointerdown')
  send('pointermove', { clientX: 1200, clientY: -380 })
  const start = camera.position.clone()
  assert.ok(camera.getWorldDirection(new Vector3()).y > 0)
  walk.press('KeyW', true)
  assert.ok(start.distanceTo(camera.position) > 0)
  assert.equal(start.y, camera.position.y)
  const position = camera.position.clone(), direction = camera.getWorldDirection(new Vector3())
  walk.enable(false)
  controls.update()
  assert.ok(position.distanceTo(camera.position) < 1e-8)
  assert.ok(direction.distanceTo(camera.getWorldDirection(new Vector3())) < 1e-8)
  assert.ok(direction.distanceTo(controls.target.clone().sub(position).normalize()) < 1e-8)
})

test('walk keys are scoped to Walk and stop on blur, freeze, release and teardown', t => {
  const { walk, camera, host, tick, send, draws } = setup(t)
  send('keydown', { code: 'KeyW' })
  assert.equal(draws(), 0)
  walk.enable(true)
  assert.equal(send('keydown', { code: 'ArrowUp' }).defaultPrevented, false)
  assert.equal(send('keydown', { code: 'KeyW' }).defaultPrevented, true)
  tick(100)
  const distance = -camera.position.z
  assert.ok(Math.abs(distance - 0.155) < 1e-6)
  walk.press('ShiftLeft', true)
  tick(100)
  assert.ok(Math.abs(camera.position.z + distance + 0.48) < 1e-6)
  host.dispatchEvent(Object.assign(new Event('keyup'), { code: 'KeyW' }))
  const stopped = camera.position.clone()
  tick()
  assert.deepEqual(camera.position, stopped)
  walk.press('KeyE', true)
  assert.ok(camera.position.y > stopped.y)
  host.dispatchEvent(new Event('blur'))
  const held = draws()
  tick()
  walk.freeze(true)
  walk.press('KeyD', true)
  walk.freeze(false)
  tick()
  walk.destroy()
  send('wheel', { deltaY: 100 })
  assert.equal(draws(), held)
})

test('two-finger pinch and wheel translate the camera along the viewing direction', t => {
  const { walk, camera, send, captured } = setup(t)
  walk.enable(true)
  send('pointerdown', { clientX: 100 })
  send('pointerdown', { pointerId: 2, clientX: 200 })
  send('pointermove', { clientX: 50 })
  send('pointermove', { pointerId: 2, clientX: 250 })
  assert.ok(Math.abs(camera.position.x) < 1e-7)
  assert.ok(camera.position.z < -1)
  const before = camera.position.z
  assert.ok(send('wheel', { deltaY: 50 }).defaultPrevented)
  assert.ok(camera.position.z > before)
  walk.freeze(true)
  assert.equal(captured.size, 0)
  assert.ok(!send('wheel', { deltaY: 50 }).defaultPrevented)
})
