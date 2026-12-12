import {
  Color,
  DirectionalLight,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  Vector3,
  type WebGLRenderer,
} from 'three'
import { sculpt } from './geometry.ts'
import type { Subject } from './model.ts'

// Small local studies for the waiting screen. Reuse the editor's solid clay
// models, lighting and WebGL context without requesting speculative analysis.
type Study = [Subject['kind'], number, number, number, number, number, number?, number?][]
const studies: Study[] = [
  [
    ['building', -0.8, -1, 2.1, 2.6, 1.8, 0, 3],
    ['building', 1.25, -1.2, 1.8, 1.6, 1.7, 0, 2],
    ['tree', -2.55, -0.4, 1.25, 2.1, 1.1],
    ['tree', 2.65, -0.45, 1.1, 1.85, 1.1],
    ['vehicle', 1.6, 1.1, 1.6, 0.68, 0.86, 1.45],
    ['walking', -0.7, 1.3, 0.38, 1.05, 0.34, -0.6],
    ['person', -1.42, 1.15, 0.33, 0.92, 0.3, 0.85],
    ['fence', -2.5, 0.85, 1.2, 0.53, 0.2],
  ],
  [
    ['terrain', -1.45, -1.65, 5, 2.55, 2.65],
    ['terrain', 1.56, -1.6, 4.7, 1.56, 2.5],
    ['conifer', -2.7, -0.15, 1.1, 2.05, 1],
    ['conifer', -1.97, -0.24, 0.8, 1.4, 0.75],
    ['conifer', 2.5, -0.4, 0.89, 1.74, 0.81],
    ['sailboat', 0.2, 1.05, 1.85, 2.12, 0.58, -0.2],
    ['sailboat', 1.98, 0.12, 0.87, 1.06, 0.34, 0.45],
  ],
  [
    ['pagoda', 0.35, -0.84, 2.35, 3.55, 2.1, 0, 3],
    ['conifer', -1.62, -0.48, 1.05, 1.95, 1],
    ['conifer', 2.15, -0.56, 0.95, 1.66, 0.86],
    ['tree', -2.47, 0.15, 1.32, 2.4, 1.15],
    ['fence', 1.6, 0.54, 2.34, 0.53, 0.11],
    ['stairs', -0.77, 0.83, 1.73, 0.45, 0.95, 0, 4],
    ['walking', 1.34, 1.45, 0.39, 0.99, 0.31, 0.9],
    ['person', -0.08, 1.55, 0.29, 0.88, 0.26, -0.33],
  ],
]

export function loadingScene(renderer: WebGLRenderer) {
  const canvas = renderer.domElement
  const scene = new Scene()
  scene.background = new Color(0xe4e4e9)
  const camera = new OrthographicCamera(-5, 5, 4, -4, 0.1, 80)
  const ground = new Mesh(new PlaneGeometry(160, 160), new MeshStandardMaterial({ color: 0xd9d9dd }))
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  const sun = new DirectionalLight(0xfffaf4, 2.15)
  sun.position.set(-5, 8, 4)
  sun.castShadow = true
  sun.shadow.mapSize.set(1024, 1024)
  sun.shadow.normalBias = 0.008
  sun.shadow.bias = -0.00012
  const fill = new DirectionalLight(0xd8dbff, 0.7)
  fill.position.set(3, 4, -3)
  scene.add(ground, sun, fill, new HemisphereLight(0xffffff, 0xaaa9ba, 1.65))
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const sets = studies.map((study) =>
    study.map(([kind, x, z, width, height, depth, yaw = 0, count = 1]) => {
      const { group } = sculpt({
        kind,
        name: kind,
        box: { x: 0, y: 0, width: 1, height: 1 },
        origin: { x, y: 0, z },
        width,
        height,
        depth,
        yaw,
        count,
        parts: [],
      })
      scene.add(group)
      return { group, scale: group.scale.clone() }
    }),
  )
  const pivot = new Vector3(0, 0.56, 0)
  const start = performance.now()
  let frame = 0,
    previous = 0
  function resize() {
    const w = canvas.clientWidth || 1,
      h = canvas.clientHeight || 1
    const ratio = Math.min(devicePixelRatio, 1.5, 1600 / Math.max(w, h))
    renderer.setSize(Math.round(w * ratio), Math.round(h * ratio), false)
    const span = Math.max(4.6, (4.65 * h) / w)
    camera.left = (-span * w) / h
    camera.right = (span * w) / h
    camera.top = span * 0.98
    camera.bottom = -span * 1.02
    camera.updateProjectionMatrix()
    if (!frame) frame = requestAnimationFrame(draw)
  }
  function draw(now: number) {
    frame = reduced.matches ? 0 : requestAnimationFrame(draw)
    if (frame && now - previous < 32) return
    previous = now
    const t = reduced.matches ? 2 : (now - start) / 1000
    const phase = t % 5.8
    sets.forEach((items, i) => {
      const active = i === Math.floor(t / 5.8) % sets.length
      items.forEach(({ group, scale }, j) => {
        const u = Math.max(0, Math.min(1, (phase - 0.105 * j) / 0.69, (5.8 - phase - 0.038 * j) / 0.46))
        group.visible = active && u > 0
        if (!group.visible) return
        const rise = 1 - (1 - u) ** 3
        group.scale.set(scale.x * (0.82 + 0.18 * rise), scale.y * rise, scale.z * (0.82 + 0.18 * rise))
      })
    })
    const angle = Math.sin(t * 0.55 - 0.7) * 0.49
    camera.position.set(11 * Math.sin(angle), 4.5 + 0.55 * Math.sin(t * 0.8), 11 * Math.cos(angle))
    camera.lookAt(pivot)
    renderer.shadowMap.needsUpdate = true
    renderer.render(scene, camera)
  }
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()
  return () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
    sun.shadow.dispose()
    const seen = new Set()
    scene.traverse((node) => {
      if (!(node instanceof Mesh)) return
      for (const asset of [node.geometry, node.material]) {
        if (!seen.has(asset)) asset.dispose()
        seen.add(asset)
      }
    })
  }
}
