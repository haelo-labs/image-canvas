import {
  Box3,
  Color,
  DirectionalLight,
  GridHelper,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  MOUSE,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  RingGeometry,
  Scene,
  TOUCH,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three'
export { loadingScene } from './loading.ts'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { surface } from '../document/composite.ts'
import { lens, setLens } from './lens.ts'
import { groundDrag } from './motion.ts'
import { groundLevel } from './support.ts'
import { proxy, dimensionsOf, releaseProxies } from './projection.ts'
import { sculptScene } from './geometry.ts'
import { inspection, type InspectionMode } from './inspection.ts'
import type { VolumeScene } from './volumeScene.ts'
import { volumeDisplay } from './volumeDisplay.ts'
import { walkControls } from './walkControls.ts'
import type { MeshAudit } from './geminiMesh.ts'
import type { refineMeshes } from './hybrid.ts'
import {
  constrain,
  sameFraming,
  type Framing,
  type Placements,
  type Position,
  type Reconstruction,
} from './model.ts'

export function photoCamera(data: Reconstruction) {
  return lens({ ...data.original, focal: data.focal, horizon: data.horizon }, data.aspect).camera
}

function subjectBounds(data: Reconstruction, groups: ReturnType<typeof sculptScene>[number]['group'][]) {
  const important = data.objects.flatMap((s, i) => {
    if (
      s.kind === 'terrain' ||
      ['background', 'distant', 'sky'].includes(s.observation?.role ?? '') ||
      s.observation?.visibility === 'inferred'
    )
      return []
    return [{ i, s, area: s.box.width * s.box.height }]
  })
  const focus = Math.hypot(data.original.target.y, data.original.target.z)
  const bounds = new Box3()
  for (const { i, s, area } of important) {
    if (
      important.length > 1 &&
      (Math.abs(s.origin.z) > 2.5 * focus ||
        Math.max(s.depth, s.width, s.height) > 3 * focus ||
        area < 0.0004)
    )
      continue
    bounds.expandByObject(groups[i], true)
  }
  if (bounds.isEmpty()) groups.forEach((g) => bounds.expandByObject(g, true))
  return bounds
}

export function createStudio(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('webgl2', { antialias: true, alpha: false })
  if (!context)
    throw new Error('Spatial editing needs WebGL 2. Enable hardware acceleration or try another browser.')
  const renderer = new WebGLRenderer({ canvas, context, antialias: true })
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = PCFShadowMap
  renderer.shadowMap.autoUpdate = false
  return renderer
}

export function mountScene(
  renderer: WebGLRenderer,
  data: Reconstruction,
  preview: HTMLCanvasElement,
  select: (index: number) => void,
  commit: (index: number, position: Position, free?: boolean) => void,
  reportAngle: (angle: string) => void,
  source?: HTMLCanvasElement,
  allowEdits = true,
  volume?: VolumeScene,
) {
  const canvas = renderer.domElement
  const scene = new Scene()
  scene.background = new Color(0xe4e4e9)
  const camera = new PerspectiveCamera(volume ? 56 : 38, 1, volume ? 0.008 : 0.02, 500)
  const locked = photoCamera(data)
  const controls = new OrbitControls(camera, canvas)
  const finder = new OrbitControls(locked, preview)
  finder.enabled = false
  finder.minDistance = 0.3
  finder.maxDistance = 250
  finder.minPolarAngle = 0.05
  finder.maxPolarAngle = Math.PI - 0.05
  controls.minPolarAngle = 0.05
  controls.maxPolarAngle = Math.PI * 0.494
  controls.minDistance = 0.45
  controls.maxDistance = 250
  controls.zoomToCursor = true
  if (volume) {
    for (const orbit of [controls, finder]) {
      orbit.minPolarAngle = 0
      orbit.maxPolarAngle = Math.PI
      orbit.minDistance = 0.01
      orbit.maxDistance = Infinity
    }
    scene.add(volume.environment)
  }
  const began = performance.now()
  const models = volume?.models ?? sculptScene(data.objects)
  if (import.meta.env?.DEV) {
    let meshes = 0,
      triangles = 0
    for (const { full, proxy } of models)
      (full ?? proxy).traverse((node) => {
        if (!(node instanceof Mesh)) return
        meshes++
        triangles += (node.geometry.index ?? node.geometry.attributes.position).count / 3
      })
    console.debug('[spatial geometry]', { ms: performance.now() - began, meshes, triangles })
  }
  const groups = models.map((m) => m.group)
  let mode: InspectionMode = volume ? 'texture' : 'geometry',
    hybrid = false
  let display: ReturnType<typeof inspection> | undefined
  let refined: ReturnType<typeof refineMeshes> | undefined
  scene.add(...groups)
  if (volume) scene.updateMatrixWorld(true)
  const bounds = volume ? models.reduce((box, m) => box.expandByObject(m.proxy), new Box3()) : subjectBounds(data, groups)
  const center = bounds.getCenter(new Vector3())
  const original = data.original
  let activeFrame = original
  const previewCamera = photoCamera(data)
  let composing = false
  const span = Math.max(2, bounds.getSize(new Vector3()).length())
  const level = groundLevel(data.objects, data.relations ?? [])
  const editableBases = data.objects
    .filter(
      (s) =>
        !['terrain', 'tree', 'conifer', 'ceiling', 'window', 'fence'].includes(s.kind) &&
        s.observation?.role !== 'background',
    )
    .map((s) => s.origin.y)
  // A shared ground estimate must not cut off a lower, independent group.
  const floor = editableBases.length ? Math.min(level ?? Infinity, ...editableBases) : (level ?? bounds.min.y)
  const ground = new Mesh(
    new PlaneGeometry(400, 400),
    new MeshStandardMaterial({
      color: 0xd9d9dd,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    }),
  )
  ground.position.set(0, floor - 0.006, 0)
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  const grid = new GridHelper(44, 44, 0x888a9b, 0x888a9b)
  grid.material.depthWrite = false
  grid.position.y = floor
  grid.material.transparent = true
  grid.material.opacity = 0.21
  const marker = new Mesh(new RingGeometry(0.94, 1, 80), new MeshBasicMaterial({ color: 0x8170d3 }))
  marker.rotation.x = -Math.PI / 2
  marker.visible = false
  scene.add(marker)
  const sun = new DirectionalLight(0xfffaf4, 2.12)
  sun.target.position.copy(center)
  sun.position.copy(center).add(new Vector3(-6, 11, 5).multiplyScalar(span / 5))
  sun.castShadow = true
  const extent = Math.max(11, span)
  Object.assign(sun.shadow.camera, {
    left: -extent,
    right: extent,
    top: extent,
    bottom: -extent,
    far: span * 7,
  })
  sun.shadow.camera.updateProjectionMatrix()
  sun.shadow.mapSize.set(2048, 2048)
  sun.shadow.normalBias = 0.008
  sun.shadow.bias = -0.00012
  const fill = new DirectionalLight(0xe1e7ff, 0.67)
  fill.position.set(3, 4, -3)
  scene.add(ground, grid, sun, sun.target, fill, new HemisphereLight(0xffffff, 0xaaa9ba, 1.65))
  if (volume) grid.visible = ground.visible = false
  const baked = volume && volumeDisplay(volume, renderer, scene)

  let selected = -1,
    walking = false,
    isolated = false,
    pan = false,
    frame = 0,
    dirty = true,
    frozen = false
  let drag: {
    id: number
    index: number
    x: number
    y: number
    original: Vector3
    move: ReturnType<typeof groundDrag>
  } | null = null
  const ray = new Raycaster()
  const controller = new AbortController()
  const options = { signal: controller.signal, capture: true }
  const walk = volume && walkControls(camera, controls, canvas, groups, original.eye.y, invalidate)

  // Only an explicit camera edit changes the preview and API guide. Orbiting
  // the workspace is independent, including after a custom view is locked.
  function setFraming(value: Framing | null) {
    const frame = value ?? original
    activeFrame = frame
    // OrbitControls assumes world-up. Restore optical roll on the separate
    // capture lens after each update, including on the very first frame.
    setLens(locked, frame, data.aspect)
    finder.target.copy(frame.target)
    finder.update()
    dirty = true
    invalidate()
  }
  function snapshot(control: OrbitControls, offset: number): Framing {
    const point = ({ x, y, z }: Vector3) => ({ x, y, z })
    const lens = control.object as PerspectiveCamera
    return {
      eye: point(lens.position),
      target: point(control.target),
      horizon: offset,
      roll: control === finder ? activeFrame.roll : 0,
      principalX: control === finder ? activeFrame.principalX : 0.5,
      focal: 0.5 / Math.tan((lens.fov * Math.PI) / 360),
    }
  }
  function framing() {
    const current = snapshot(finder, activeFrame.horizon)
    return sameFraming(current, original) ? null : current
  }
  setFraming(null)

  function capture(
    target: HTMLCanvasElement,
    edge: number,
    lens = setLens(previewCamera, snapshot(finder, activeFrame.horizon), data.aspect),
  ) {
    const w = Math.max(1, Math.round(edge * Math.min(1, data.aspect)))
    const h = Math.max(1, Math.round(edge * Math.min(1, 1 / data.aspect)))
    target.width = w
    target.height = h
    const ctx = target.getContext('2d')!
    if (canvas.width < w || canvas.height < h)
      renderer.setSize(Math.max(canvas.width, w), Math.max(canvas.height, h), false)
    // Keep selection colors, handles and the floor grid out of both the
    // photo preview and the reference, even if a moved subject is selected.
    const tint = models[selected]?.materials
    tint?.forEach((m) => m.emissive.setHex(0))
    marker.visible = grid.visible = false
    try {
      renderer.setViewport(0, 0, w, h)
      // The photo camera stays locked to the actual mesh colors. Use neutral
      // geometry for AI guides, regardless of workspace mode and isolation.
      if (baked) baked.draw(lens, target === preview ? 'texture' : 'geometry')
      else renderer.render(scene, lens)
      ctx.drawImage(canvas, 0, canvas.height - h, w, h, 0, 0, w, h)
    } finally {
      grid.visible = !volume
      tint?.forEach((m) => m.emissive.setHex(0x48328b))
    }
  }
  function draw() {
    frame = 0
    marker.visible = false
    if (dirty) {
      const previewEdge = Math.min(moving ? 480 : 768, canvas.width, canvas.height)
      capture(preview, composing ? 1280 : previewEdge)
      if (composing) {
        const degrees = (radians: number) => Math.round((radians * 1800) / Math.PI) / 10
        const side = degrees(finder.getAzimuthalAngle())
        const height = degrees(Math.PI / 2 - finder.getPolarAngle())
        const orbit = side ? Math.abs(side) + '° ' + (side < 0 ? 'left' : 'right') : '0°'
        reportAngle(
          orbit + ' · ' + (height ? Math.abs(height) + (height > 0 ? '° above' : '° below') : 'Level'),
        )
      }
      dirty = false
    }
    if (composing) return
    if (selected >= 0 && groups[selected].visible && !walking && !isolated) {
      const { width, depth } = dimensionsOf(data.objects[selected])
      marker.scale.set(Math.max(0.23, width * 0.75), Math.max(0.23, depth * 0.75), 1)
      marker.position.copy(groups[selected].position)
      const base = proxy(data.objects[selected]).anchors.base
      if (base) marker.position.add(new Vector3().copy(base))
      marker.position.y += 0.009
      marker.visible = true
    }
    renderer.setViewport(0, 0, canvas.width, canvas.height)
    if (baked) {
      baked.draw(camera, mode, selected, isolated)
      return
    }
    // Keep the editable solids and generation contract independent of the
    // inspection pass. A render guide can never pick up wireframe, local
    // geometry or projected pixels, even after a selection or a drag.
    const replacements = hybrid && !moving ? refined?.meshes : undefined
    const backdrop = scene.background,
      clear = renderer.autoClear,
      ring = marker.visible
    try {
      replacements?.forEach(({ mesh }, i) => {
        const { group, full, proxy } = models[i]
        const base = full ?? proxy
        base.visible = false
        group.add(mesh)
      })
      if (mode === 'wireframe') {
        // Fill depth with the visible solids first. Interior and rear
        // triangles would otherwise obscure the front of dense objects.
        renderer.render(scene, camera)
        scene.background = null
        renderer.autoClear = false
        marker.visible = grid.visible = ground.visible = false
      }
      if (mode !== 'geometry' && source) {
        display ??= inspection(renderer, data, groups, source, hybrid ? refined?.registered : undefined)
        display.apply(mode, selected, moving)
      }
      renderer.render(scene, camera)
    } finally {
      if (mode === 'wireframe') {
        renderer.autoClear = clear
        scene.background = backdrop
        ground.visible = grid.visible = true
        marker.visible = ring
      }
      display?.restore()
      replacements?.forEach(({ mesh }, i) => {
        const { group, full, proxy } = models[i]
        group.remove(mesh)
        const base = full ?? proxy
        base.visible = true
      })
    }
  }
  function invalidate() {
    if (!frame) frame = requestAnimationFrame(draw)
  }
  function update() {
    renderer.shadowMap.needsUpdate = true
    dirty = true
    invalidate()
  }
  let moving = false
  let settle: ReturnType<typeof setTimeout> | undefined
  function detail(inMotion: boolean) {
    if (volume || !allowEdits || moving === inMotion) return
    moving = inMotion
    for (const { proxy, full } of models) {
      if (!full) continue
      proxy.visible = inMotion
      full.visible = !inMotion
    }
    update()
  }
  function interact() {
    detail(true)
    clearTimeout(settle)
    settle = setTimeout(() => detail(false), 150)
    invalidate()
  }
  function reset() {
    if (volume) {
      camera.position.copy(original.eye)
      camera.fov = 2 * Math.atan(0.5 / original.focal) * 180 / Math.PI
      camera.updateProjectionMatrix()
      // Use the photograph's eye position with a centered workspace lens.
      controls.target.copy(center)
      controls.update()
      invalidate()
      return
    }
    // Fit the actual 3D bounding box along the initial viewing direction.
    const direction = new Vector3().copy(data.workspaceDirection ?? { x: 0.43, y: 0.36, z: 1 }).normalize()
    camera.position.copy(center).add(direction)
    camera.lookAt(center)
    const inverse = camera.quaternion.clone().invert()
    const tangent = Math.tan((camera.fov * Math.PI) / 360)
    let distance = 1
    for (const x of [bounds.min.x, bounds.max.x])
      for (const y of [bounds.min.y, bounds.max.y])
        for (const z of [bounds.min.z, bounds.max.z]) {
          const p = new Vector3(x, y, z).sub(center).applyQuaternion(inverse)
          distance = Math.max(
            distance,
            p.z + Math.max(Math.abs(p.x) / camera.aspect, Math.abs(p.y)) / tangent,
          )
        }
    camera.position.copy(center).addScaledVector(direction, distance * 1.14)
    controls.target.copy(center)
    controls.update()
    invalidate()
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas
    if (!w || !h) return
    const ratio = Math.min(devicePixelRatio, 2, 2560 / Math.max(w, h))
    renderer.setSize(Math.round(w * ratio), Math.round(h * ratio), false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    update()
  }
  function aim(e: PointerEvent) {
    const r = canvas.getBoundingClientRect()
    ray.setFromCamera(
      new Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2),
      camera,
    )
  }
  function hit(e: PointerEvent) {
    aim(e)
    const result = ray.intersectObjects(
      models.filter(({ group }, i) => group.visible && (!isolated || selected === i)).map(({ proxy }) => proxy),
      true,
    )[0]
    if (!result) return
    let node = result.object
    while (node.parent && node.parent !== scene) node = node.parent
    const index = groups.indexOf(node as (typeof groups)[number])
    if (index < 0 || (index !== selected && ['wall', 'floor', 'ceiling'].includes(data.objects[index].kind)))
      return
    return { index, point: result.point }
  }
  function down(e: PointerEvent) {
    if (frozen || drag) return e.stopImmediatePropagation()
    if (walking || !allowEdits || pan || !e.isPrimary || e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey) return
    const touch = hit(e)
    if (!touch || touch.index < 0) return
    e.stopImmediatePropagation()
    canvas.setPointerCapture(e.pointerId)
    canvas.focus({ preventScroll: true })
    const original = groups[touch.index].position.clone()
    drag = {
      id: e.pointerId,
      index: touch.index,
      original,
      x: e.clientX,
      y: e.clientY,
      move: groundDrag(camera, canvas.getBoundingClientRect().height, touch.point, original),
    }
    controls.enabled = false
    canvas.style.cursor = 'grabbing'
    select(touch.index)
  }
  function motion(e: PointerEvent) {
    if (frozen || walking) return
    if (!drag) {
      if (!e.buttons && e.pointerType !== 'touch')
        canvas.style.cursor = allowEdits && !pan && !e.shiftKey && hit(e) ? 'move' : 'grab'
      return
    }
    if (e.pointerId !== drag.id) return
    const p = drag.move(e.clientX - drag.x, e.clientY - drag.y)
    groups[drag.index].position.copy(constrain(data, data.objects[drag.index], p, drag.original, activeFrame))
    interact()
    update()
  }
  function release(e?: PointerEvent) {
    if (!drag || (e && e.pointerId !== drag.id)) return
    const { index, original, id } = drag
    drag = null
    controls.enabled = !frozen && !walking
    const p = groups[index].position
    if (e?.type === 'pointerup' && p.distanceTo(original) > 0.001)
      commit(index, { x: p.x, y: p.y, z: p.z }, e.altKey)
    else p.copy(original)
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id)
    canvas.style.cursor = 'grab'
    update()
  }
  function highlight(index: number) {
    selected = index
    if (selected < 0) isolated = false
    models.forEach(({ materials }, i) =>
      materials.forEach((m) => m.emissive.setHex(i === selected ? 0x48328b : 0)),
    )
    update()
  }
  function guides(includeOriginal: boolean) {
    if (renderer.getContext().isContextLost()) throw new Error('Reopen Spatial edit to restore the 3D view.')
    const after = surface(1, 1).canvas
    detail(false)
    try {
      // An isolated clay view may have cached only one subject's shadows.
      if (baked) renderer.shadowMap.needsUpdate = true
      capture(after, 1280)
      if (!includeOriginal) return { after }
      // Reuse the full meshes synchronously. A separate lens keeps the saved
      // camera and OrbitControls untouched, including after a cancelled render.
      const before = surface(1, 1).canvas
      const saved = groups.map((group) => ({ position: group.position.clone(), visible: group.visible }))
      try {
        groups.forEach((group, i) => {
          group.visible = true
          group.position.copy(data.objects[i].origin)
        })
        renderer.shadowMap.needsUpdate = true
        capture(before, 1280, photoCamera(data))
      } finally {
        groups.forEach((group, i) => {
          group.position.copy(saved[i].position)
          group.visible = saved[i].visible
        })
        renderer.shadowMap.needsUpdate = true
      }
      return { before, after }
    } finally {
      resize()
    }
  }
  resize()
  reset()
  const observer = new ResizeObserver(() => {
    const aspect = camera.aspect
    resize()
    if (!volume && Math.abs(camera.aspect / aspect - 1) > 0.05) reset()
  })
  observer.observe(canvas)
  controls.addEventListener('change', interact)
  finder.addEventListener('change', () => {
    dirty = true
    interact()
  })
  canvas.addEventListener('pointerdown', down, options)
  canvas.addEventListener('pointermove', motion, options)
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
    canvas.addEventListener(type, release, options)
  window.addEventListener('blur', () => release(), options)
  return {
    reset,
    setWalking(enabled: boolean) {
      if (!walk) return
      release()
      walking = enabled
      controls.enabled = !frozen && !walking
      walk.enable(enabled)
      canvas.style.cursor = enabled ? 'crosshair' : 'grab'
      invalidate()
    },
    inside() {
      walk?.inside()
      canvas.focus({ preventScroll: true })
    },
    snap(angle: number | 'above') {
      walk?.snap(angle, selected)
      canvas.focus({ preventScroll: true })
    },
    press(code: string, down: boolean) { walk?.press(code, down) },
    isolate(enabled: boolean) {
      isolated = enabled && selected >= 0
      renderer.shadowMap.needsUpdate = true
      invalidate()
    },
    setMode(next: InspectionMode) {
      mode = next
      canvas.focus({ preventScroll: true })
      detail(false)
      invalidate()
    },
    async refine(signal: AbortSignal, progress: (stage: string) => void) {
      if (!source) throw new Error('Photo unavailable.')
      const active = AbortSignal.any([signal, controller.signal])
      active.throwIfAborted()
      const [{ estimateLocalDepth }, { refineMeshes }] = await Promise.all([
        import('./localDepth.ts'),
        import('./hybrid.ts'),
      ])
      active.throwIfAborted()
      progress('Preparing local depth…')
      const photo = await new Promise<Blob>((resolve, reject) =>
        source.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Photo unavailable.')))),
      )
      const local = await estimateLocalDepth(photo, active, progress)
      active.throwIfAborted()
      progress('Checking mesh alignment…')
      await new Promise(requestAnimationFrame)
      active.throwIfAborted()
      const next = refineMeshes(data, models, local)
      refined?.meshes.forEach(({ mesh }) => mesh.geometry.dispose())
      refined = next
      let added = 0,
        adjusted = 0
      for (const proposal of next.meshes.values()) {
        adjusted += proposal.adjusted
        added += proposal.added
      }
      return {
        backend: local.backend,
        width: local.width,
        height: local.height,
        subjects: next.meshes.size,
        added,
        adjusted,
      }
    },
    async refineGemini(normals: ImageData, instances: ImageData, audit?: MeshAudit) {
      const { refineGeminiMeshes } = await import('./geminiMesh.ts')
      controller.signal.throwIfAborted()
      const next = refineGeminiMeshes(data, models, normals, instances, audit)
      refined?.meshes.forEach(({ mesh }) => mesh.geometry.dispose())
      refined = next
      display?.dispose()
      display = undefined
      invalidate()
      return next.stats
    },
    setHybrid(enabled: boolean) {
      if (!allowEdits) renderer.shadowMap.needsUpdate = true
      hybrid = enabled && !!refined?.meshes.size
      detail(false)
      display?.dispose()
      display = undefined
      invalidate()
    },
    guides,
    highlight,
    framing,
    workspaceFrame: () => snapshot(controls, 0.5),
    setFraming,
    nudge(horizontal: number, vertical: number) {
      if (!composing) return
      if (horizontal) finder.rotateLeft((-horizontal * Math.PI) / 180)
      if (vertical) finder.rotateUp((vertical * Math.PI) / 180)
    },
    useWorkspaceView() {
      const frame = snapshot(controls, 0.5)
      // Use the center crop of the workspace at the picture's aspect ratio.
      frame.focal *= Math.max(1, data.aspect / camera.aspect)
      setFraming(frame)
    },
    compose(enabled: boolean) {
      composing = enabled
      finder.enabled = enabled
      resize()
    },
    enlarge() {
      detail(false)
      marker.visible = false
      capture(preview, 1280)
      resize()
      dirty = false
    },
    setPositions(positions: Placements) {
      release()
      positions.forEach((p, i) => {
        groups[i].visible = p !== null
        if (p) groups[i].position.copy(p)
      })
      update()
    },
    setPan(enabled: boolean) {
      pan = enabled
      controls.mouseButtons.LEFT = pan ? MOUSE.PAN : MOUSE.ROTATE
      controls.touches.ONE = pan ? TOUCH.PAN : TOUCH.ROTATE
      finder.mouseButtons.LEFT = controls.mouseButtons.LEFT
      finder.touches.ONE = controls.touches.ONE
    },
    freeze(enabled: boolean) {
      frozen = enabled
      if (enabled) release()
      walk?.freeze(enabled)
      controls.enabled = !enabled && !walking
    },
    destroy() {
      controller.abort()
      walk?.destroy()
      baked?.dispose()
      if (volume) {
        scene.remove(volume.environment, ...groups)
        volume.dispose()
      }
      display?.dispose()
      refined?.meshes.forEach(({ mesh }) => mesh.geometry.dispose())
      clearTimeout(settle)
      observer.disconnect()
      cancelAnimationFrame(frame)
      controls.dispose()
      finder.dispose()
      releaseProxies(data.objects)
      sun.shadow.dispose()
      const seen = new Set()
      scene.traverse((node) => {
        if (!(node instanceof Mesh || node instanceof GridHelper)) return
        if (!seen.has(node.geometry)) node.geometry.dispose()
        if (!seen.has(node.material)) node.material.dispose()
        seen.add(node.geometry)
        seen.add(node.material)
      })
    },
  }
}
