import {
  BackSide, Box3, Color, DirectionalLight, DoubleSide, HemisphereLight, LoadingManager,
  MathUtils, MeshBasicMaterial, MeshNormalMaterial, MeshStandardMaterial, PCFShadowMap,
  PerspectiveCamera, Raycaster, Scene, SRGBColorSpace, Vector3, WebGLRenderer,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

const el = selector => document.querySelector(selector)
const canvas = el('canvas')
const viewport = el('main')
const original = el('#original')
const message = el('#message')
const subject = el('#subject')
const mode = el('#mode')
const select = (selector, value) => el(selector).setAttribute('aria-pressed', String(value))
const vec = xyz => new Vector3().fromArray(xyz)
const deg = Math.PI / 180
const zero = () => new Vector3()

function take(id) {
  const block = el(id)
  const data = block.textContent
  block.remove()
  return data
}

function decode(source) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(source)
  const bin = atob(source)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

// The glTF stores photographic colors. Keep sRGB textures and linear vertex
// colors in the same pipeline with no exposure, tone mapping or relighting.
function photoMaterial(m, anisotropy) {
  const unlit = new MeshBasicMaterial({
    color: m.color, map: m.map, vertexColors: m.vertexColors, side: m.side,
    alphaMap: m.alphaMap, alphaTest: m.alphaTest, opacity: m.opacity,
    transparent: m.transparent, depthTest: m.depthTest, depthWrite: m.depthWrite,
    aoMap: m.aoMap, aoMapIntensity: m.aoMapIntensity,
    polygonOffset: m.polygonOffset, polygonOffsetFactor: m.polygonOffsetFactor,
    polygonOffsetUnits: m.polygonOffsetUnits, toneMapped: false,
  })
  if (unlit.map && unlit.map.anisotropy !== anisotropy) {
    unlit.map.anisotropy = anisotropy
    unlit.map.needsUpdate = true
  }
  return unlit
}

// A circular envelope per height band keeps one framing distance across
// azimuths. A single enclosing sphere leaves too much room around the mesh.
function framing(box, items) {
  const axis = box.getCenter(zero())
  const h = Math.max(0.001, box.max.y - axis.y)
  const slices = new Float32Array(128)
  const bin = h * 2 / slices.length
  const point = zero()
  for (const { node } of items) {
    const coords = node.geometry.attributes.position
    for (let j = 0; j < coords.count; j++) {
      point.fromBufferAttribute(coords, j).applyMatrix4(node.matrixWorld).sub(axis)
      const k = MathUtils.clamp(Math.floor((point.y + h) / bin), 0, slices.length - 1)
      slices[k] = Math.max(slices[k], point.x ** 2 + point.z ** 2)
    }
  }
  return (aspect, fov, pitch) => {
    const ty = Math.tan(fov * deg / 2)
    const tx = ty * aspect
    const v = -Math.sin(pitch), u = Math.cos(pitch)
    let distance = 0.02
    for (let k = 0; k < slices.length; k++) {
      const r = Math.sqrt(slices[k])
      if (!r) continue
      for (const y of [k * bin - h, (k + 1) * bin - h]) {
        distance = Math.max(distance,
          r * Math.hypot(u, 1 / tx) + y * v,
          r * Math.abs(u - v / ty) + y * (v + u / ty),
          r * Math.abs(u + v / ty) + y * (v - u / ty))
      }
    }
    return 1.075 * distance
  }
}

function setupMeshes(scene, root, meta, maxAnisotropy) {
  const unlit = m => photoMaterial(m, Math.max(1, Math.min(8, maxAnisotropy)))
  const body = new MeshStandardMaterial({ color: 0xbbbdc0, roughness: 0.88, side: DoubleSide })
  body.shadowSide = BackSide
  const floor = new MeshStandardMaterial({ color: 0x999ca1, roughness: 0.9, side: DoubleSide })
  const wire = new MeshBasicMaterial({ color: 0xdadddf, wireframe: true, side: DoubleSide })
  const normals = new MeshNormalMaterial({ side: DoubleSide })
  const meshes = []
  const bounds = meta.subjects.map(() => new Box3())
  const all = new Box3()
  root.updateMatrixWorld(true)
  root.traverse(node => {
    if (!node.isMesh) return
    let i = -1, sky = false, ground = false, shadow = false
    for (let part = node; part; part = part.parent) {
      const match = part.name.match(/^subject_(\d+)(?:\D|$)/i)
      if (match) i = Number(match[1])
      sky ||= /^sky/i.test(part.name)
      ground ||= /^ground/i.test(part.name)
      shadow ||= /^shadow/i.test(part.name)
    }
    const geometry = node.geometry
    if (!geometry.attributes.normal) geometry.computeVertexNormals()
    const faces = (geometry.index ?? geometry.attributes.position).count / 3
    if (bounds[i] && !shadow) {
      geometry.computeBoundingBox()
      const box = geometry.boundingBox.clone().applyMatrix4(node.matrixWorld)
      bounds[i].union(box)
      all.union(box)
    }
    const texture = Array.isArray(node.material) ? node.material.map(unlit) : unlit(node.material)
    if (shadow) node.renderOrder = 1
    meshes.push({ node, i, texture, ground, sky, shadow, faces, visible: node.visible })
    node.castShadow = i >= 0 && !shadow && !sky
    node.receiveShadow = !shadow && !sky
  })
  if (!meshes.length) throw Error('Empty mesh.')
  if (bounds.some(b => b.isEmpty())) throw Error('Subject metadata does not match the mesh node names.')
  if (all.isEmpty()) all.setFromCenterAndSize(vec(meta.target), new Vector3(3, 3, 3))

  const center = all.getCenter(zero())
  const extent = Math.max(0.5, all.getSize(zero()).length() / 2)
  const key = new DirectionalLight(0xfffaf4, 2.45)
  key.target.position.copy(center)
  key.position.copy(center).addScaledVector(new Vector3(0.74, 1.65, 0.58), extent * 2)
  key.castShadow = true
  key.shadow.mapSize.set(2048, 2048)
  const size = extent * 1.12
  Object.assign(key.shadow.camera, { left: -size, bottom: -size, top: size, right: size, near: extent, far: extent * 7 })
  key.shadow.camera.updateProjectionMatrix()
  key.shadow.normalBias = 0.0014 * size
  key.shadow.bias = -0.00006
  key.shadow.radius = 3
  const rim = new DirectionalLight(0xe4efff, 1.2)
  rim.position.set(-0.88, 0.7, -1.5)
  scene.add(root, new HemisphereLight(0xfafcff, 0xe7dcd5, 1.5), key.target, key, rim)

  function setDisplay(display, solo) {
    let count = 0
    const textured = display === 'texture'
    scene.background = new Color(display === 'wire' || display === 'normals' ? 0x191b1f :
      textured && solo >= 0 ? 0x44464a : 0xe0e2e5)
    for (const mesh of meshes) {
      const { node, i, sky, ground, shadow, texture, faces, visible } = mesh
      node.visible = visible && (solo < 0 || i === solo) && (!(sky || shadow) || (textured && solo < 0))
      if (!node.visible) continue
      node.material = textured ? texture : display === 'wire' ? wire :
        display === 'normals' ? normals : ground ? floor : body
      if (!sky && !shadow) count += faces
    }
    el('#stats').textContent = Math.round(count).toLocaleString('en-US') + ' triangles'
    el('#stats').title = 'Shown mesh groups, excluding panorama and shadow planes'
  }
  const orbiters = meshes.filter(m => bounds[m.i] && !m.shadow && !m.sky)
  const profiles = new Map()
  function distance(index, aspect, fov, pitch) {
    if (!profiles.has(index)) {
      profiles.set(index, framing(bounds[index] ?? all, orbiters.filter(m => index < 0 || m.i === index)))
    }
    return profiles.get(index)(aspect, fov, pitch)
  }
  function pick(camera, x, y) {
    const ray = new Raycaster()
    ray.setFromCamera({ x, y }, camera)
    const nodes = orbiters.filter(m => m.node.visible && ray.ray.intersectsBox(bounds[m.i]))
    const [hit] = ray.intersectObjects(nodes.map(m => m.node), false)
    return hit ? nodes.find(m => m.node === hit.object)?.i : undefined
  }
  return { setDisplay, all, bounds, distance, pick }
}

// Choose a nearby standing position, keeping clear of the actual subject
// bounds. Score subjects in separate horizontal bands so the initial view
// doesn't stack them all behind one another. Free movement has no collision
// or angle constraints after the jump.
function insidePose(bounds, eye, camera, baseYaw) {
  const items = bounds.map(box => {
    const size = box.getSize(zero())
    return { point: box.getCenter(zero()), height: size.y, width: Math.hypot(size.x, size.z) }
  })
  const ty = Math.tan(camera.fov * deg / 2)
  const tx = camera.aspect * ty
  let best
  for (const { point, width, height } of items) {
    const range = Math.max(width * 0.75, width * 0.36 / tx, height * 0.68 / ty + width * 0.28, 0.25)
    for (let k = 0; k < 24; k++) {
      const az = baseYaw + 2 * Math.PI * k / 24
      const pos = new Vector3(point.x - Math.sin(az) * range, eye.y, point.z + Math.cos(az) * range)
      const clearance = Math.min(...bounds.map(box => box.distanceToPoint(pos)))
      if (clearance < 0.28) continue
      const pitch = Math.atan2(point.y - eye.y, range)
      for (const offset of [-0.39, 0, 0.39]) {
        const yaw = az + Math.atan(tx * offset)
        const bins = [0, 0, 0, 0, 0]
        for (const item of items) {
          const x = item.point.x - pos.x, z = item.point.z - pos.z
          const d = x * Math.sin(yaw) - z * Math.cos(yaw)
          if (d <= 0.1) continue
          const u = (x * Math.cos(yaw) + z * Math.sin(yaw)) / (d * tx)
          if (Math.abs(u) >= 1) continue
          const fill = item.height / (2 * d * ty)
          const slot = Math.floor((1 + u) * 2.5)
          const weight = (1 - 0.45 * u ** 2) * Math.min(1, fill * 1.65, 1 / fill)
          bins[slot] = Math.max(bins[slot], weight)
        }
        const score = bins.reduce((s, value) => s + value, 0) + 0.22 * Math.cos(yaw - baseYaw)
          - 2 * Math.max(0, 1 - clearance / (height * 0.68))
        if (!best || score > best.score) best = { pos, pitch, yaw, range, score }
      }
    }
  }
  return best
}

async function start() {
  // Keep the file export self-contained. In the editor, fetch the binary
  // directly so large meshes don't need another full base64 copy.
  const embedded = !!el('#meta')
  async function local(path) {
    const response = await fetch(path, { mode: 'same-origin', redirect: 'error', cache: 'no-store' })
    if (!response.ok) throw Error('Reopen the scene from the canvas.')
    return response
  }
  const meta = embedded ? JSON.parse(take('#meta')) : await (await local('scene.json')).json()
  original.src = embedded ? 'data:image/png;base64,' + take('#photo') : 'input-preview.png'
  const manager = new LoadingManager()
  manager.setURLModifier(url => {
    if (!/^(blob:|data:)/.test(url)) throw Error('Only local embedded resources are allowed.')
    return url
  })
  const loader = new GLTFLoader(manager)
  const bytes = embedded ? decode(take('#scene')).buffer : await (await local('scene.glb')).arrayBuffer()
  const [gltf] = await Promise.all([loader.parseAsync(bytes, ''), original.decode()])
  const scene = new Scene()
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  renderer.outputColorSpace = SRGBColorSpace
  renderer.shadowMap.type = PCFShadowMap
  renderer.shadowMap.autoUpdate = false
  const { setDisplay, all, bounds, distance, pick } = setupMeshes(scene, gltf.scene, meta, renderer.capabilities.getMaxAnisotropy())
  const camera = new PerspectiveCamera(meta.fov, meta.aspect, 0.008, 2000)
  meta.subjects.forEach((s, i) => subject.add(new Option(s.name || 'Subject ' + (i + 1), i)))
  const keys = new Set()
  const pointers = new Map()
  const center = zero()
  const eye = vec(meta.eye)
  const originalAxis = vec(meta.target).sub(eye)
  const skyYaw = Math.atan2(originalAxis.x, -originalAxis.z)
  const initialPitch = Math.atan2(originalAxis.y, Math.hypot(originalAxis.x, originalAxis.z))
  const defaultRadius = originalAxis.length()
  let yaw = skyYaw, pitch = initialPitch, radius = defaultRadius
  let cropped = true, orbit = false, isolated = false, focus = -1, comparing = false
  let customFov
  let raf = 0, last = 0
  const forward = () => new Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch))
  const right = () => new Vector3(Math.cos(yaw), 0, Math.sin(yaw))
  function updatePose() {
    if (orbit) camera.position.copy(center).addScaledVector(forward(), -radius)
    else center.copy(camera.position).addScaledVector(forward(), radius)
    camera.rotation.set(pitch, -yaw, 0, 'YXZ')
    queue()
  }
  function viewportSize() {
    const w = viewport.clientWidth, h = viewport.clientHeight
    const fit = Math.min(w / meta.aspect, h)
    const width = Math.max(1, Math.round(cropped ? fit * meta.aspect : w))
    const height = Math.max(1, Math.round(cropped ? fit : h))
    if (canvas.clientWidth !== width || canvas.clientHeight !== height || !canvas.style.width) {
      renderer.setSize(width, height)
    }
    const framed = orbit && focus >= 0
    camera.fov = customFov ?? (framed ? 47 : cropped ? meta.fov : MathUtils.clamp(meta.fov, 52, 80))
    if (cropped && !framed) {
      camera.setViewOffset(meta.aspect, 1, (0.5 - (meta.principalX ?? 0.5)) * meta.aspect,
        0.5 - (meta.horizon ?? 0.5), meta.aspect, 1)
    } else {
      camera.aspect = width / height
      camera.clearViewOffset()
    }
    queue()
  }
  function sync() {
    const solo = isolated ? focus : -1
    const clay = mode.value === 'clay'
    select('#walk', !orbit)
    select('#orbit', orbit)
    select('#isolate', isolated)
    el('#isolate').disabled = focus < 0
    subject.value = String(focus)
    el('#frame').textContent = cropped ? 'Expand' : 'Fit frame'
    el('#hint').textContent = orbit
      ? 'Drag to orbit · Scroll to zoom · Right-drag to pan'
      : 'Drag to look · WASD to walk · Q / E for height · Shift for speed'
    renderer.shadowMap.enabled = clay
    renderer.shadowMap.needsUpdate = clay
    setDisplay(mode.value, solo)
    viewportSize()
  }
  function compare(active) {
    comparing = active
    original.hidden = !active
    select('#compare', active)
    if (active) stopInput()
  }
  function reset() {
    stopInput()
    compare(false)
    focus = -1
    customFov = undefined
    orbit = isolated = false
    cropped = true
    yaw = skyYaw
    pitch = initialPitch
    radius = defaultRadius
    camera.position.copy(eye)
    sync()
    updatePose()
  }
  function navigation(enabled) {
    compare(false)
    if (orbit === enabled) return
    orbit = enabled
    sync()
    updatePose()
  }
  function frame() {
    compare(false)
    customFov = undefined
    cropped = !cropped
    viewportSize()
    el('#frame').textContent = cropped ? 'Expand' : 'Fit frame'
  }
  function inside() {
    reset()
    customFov = 58
    cropped = false
    sync()
    const pose = insidePose(bounds, eye, camera, skyYaw)
    if (!pose) return
    yaw = pose.yaw
    pitch = pose.pitch
    radius = pose.range
    camera.position.copy(pose.pos)
    updatePose()
  }
  function snap(angle, index = focus) {
    stopInput()
    compare(false)
    orbit = true
    cropped = false
    customFov = undefined
    focus = index
    if (index < 0) isolated = false
    sync()
    const box = bounds[index] ?? all
    box.getCenter(center)
    const above = angle === 'above'
    const axis = center.clone().sub(eye)
    yaw = Math.atan2(axis.x, -axis.z) - (above ? 28 : +angle) * deg
    pitch = -(above ? 62 : 6) * deg
    radius = distance(index, camera.aspect, camera.fov, pitch)
    updatePose()
  }
  function isolate() {
    if (focus < 0) return
    compare(false)
    isolated = !isolated
    sync()
  }
  function display(value) {
    compare(false)
    mode.value = value
    sync()
  }

  function translate(delta) {
    if (orbit) center.add(delta)
    else camera.position.add(delta)
    updatePose()
  }
  function pan(dx, dy) {
    const distance = orbit ? radius : Math.min(radius, 3)
    const factor = 2 * distance * Math.tan(camera.fov * deg / 2) / canvas.clientHeight
    const up = right().cross(forward())
    translate(right().multiplyScalar(-dx * factor).addScaledVector(up, dy * factor))
  }
  function zoom(logScale) {
    if (orbit) {
      radius = Math.max(0.01, radius * Math.exp(logScale))
      updatePose()
    } else {
      translate(forward().multiplyScalar(-logScale * 2.3))
    }
  }
  function gesture() {
    const [a, b] = pointers.values()
    if (!a) return null
    if (!b) return { x: a.x, y: a.y, pan: a.pan, span: 0 }
    return {
      x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
      pan: true, span: Math.hypot(a.x - b.x, a.y - b.y),
    }
  }
  canvas.oncontextmenu = e => e.preventDefault()
  canvas.ondblclick = e => {
    const box = canvas.getBoundingClientRect()
    const index = pick(camera, (e.clientX - box.left) * 2 / box.width - 1, 1 - (e.clientY - box.top) * 2 / box.height)
    if (index !== undefined) snap(0, index)
  }
  canvas.onpointerdown = e => {
    compare(false)
    canvas.focus({ preventScroll: true })
    canvas.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, pan: e.button !== 0 || e.shiftKey })
  }
  canvas.onpointermove = e => {
    const point = pointers.get(e.pointerId)
    if (!point) return
    const before = gesture()
    point.x = e.clientX
    point.y = e.clientY
    const after = gesture()
    const dx = after.x - before.x
    const dy = after.y - before.y
    if (after.pan) {
      pan(dx, dy)
      if (before.span > 1 && after.span > 1) zoom(Math.log(before.span / after.span))
    } else {
      const gain = orbit ? Math.PI * 1.5 / Math.min(canvas.clientHeight, canvas.clientWidth)
        : Math.max(0.7, camera.fov * deg * 1.8) / canvas.clientHeight
      yaw += dx * gain
      pitch -= dy * gain
      updatePose()
    }
  }
  canvas.onpointerup = canvas.onpointercancel = canvas.onlostpointercapture = e => pointers.delete(e.pointerId)
  canvas.addEventListener('wheel', e => {
    e.preventDefault()
    compare(false)
    const units = e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? canvas.clientHeight : 1
    zoom(MathUtils.clamp(0.00175 * units * e.deltaY, -1, 1))
  }, { passive: false })

  const actions = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE',
    'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'ShiftLeft', 'ShiftRight'])
  function move(seconds) {
    const has = (a, b) => Number(keys.has(a) || keys.has(b))
    const z = has('KeyW', 'ArrowUp') - has('KeyS', 'ArrowDown')
    const x = has('KeyD', 'ArrowRight') - has('KeyA', 'ArrowLeft')
    const y = has('KeyE') - has('KeyQ')
    if (!x && !y && !z) return false
    const speed = has('ShiftLeft', 'ShiftRight') ? 4.8 : 1.55
    const delta = right().multiplyScalar(x).addScaledVector(new Vector3(Math.sin(yaw), 0, -Math.cos(yaw)), z)
    delta.y = y
    delta.normalize().multiplyScalar(speed * seconds)
    if (orbit) center.add(delta)
    else camera.position.add(delta)
    return true
  }
  function render(now) {
    raf = 0
    const seconds = Math.min(0.12, Math.max(0, now - last) / 1000)
    last = now
    if (move(seconds)) updatePose()
    renderer.render(scene, camera)
  }
  function queue() {
    if (!raf) raf = requestAnimationFrame(render)
  }
  function press(key) {
    compare(false)
    if (!keys.size) last = performance.now()
    keys.add(key)
    if (move(0.012)) updatePose()
  }
  function stopInput() {
    keys.clear()
    pointers.clear()
  }
  el('#walk').onclick = () => navigation(false)
  el('#orbit').onclick = () => navigation(true)
  el('#inside').onclick = inside
  el('#home').onclick = reset
  el('#frame').onclick = frame
  el('#isolate').onclick = isolate
  el('#compare').onclick = () => compare(!comparing)
  document.addEventListener('click', e => {
    if (e.detail && e.target instanceof HTMLButtonElement) canvas.focus({ preventScroll: true })
  })
  subject.onchange = () => {
    snap(0, +subject.value)
    canvas.focus({ preventScroll: true })
  }
  mode.onchange = () => {
    display(mode.value)
    canvas.focus({ preventScroll: true })
  }
  for (const button of document.querySelectorAll('[data-angle]')) {
    button.onclick = () => snap(button.dataset.angle)
  }
  for (const button of document.querySelectorAll('[data-key]')) {
    button.onpointerdown = e => {
      e.preventDefault()
      button.setPointerCapture(e.pointerId)
      press(button.dataset.key)
    }
    button.onlostpointercapture = button.onpointercancel = button.onpointerup = () => keys.delete(button.dataset.key)
  }
  let held = false
  window.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.target instanceof HTMLSelectElement) return
    if (actions.has(e.code)) {
      e.preventDefault()
      if (!e.repeat) press(e.code)
      return
    }
    if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault()
      held = true
      compare(true)
    }
    if (e.repeat) return
    switch (e.code) {
      case 'KeyV': navigation(false); break
      case 'KeyO': navigation(true); break
      case 'KeyX': inside(); break
      case 'KeyI': isolate(); break
      case 'KeyF': frame(); break
      case 'KeyR': reset(); break
      case 'Escape': compare(false); break
      case 'Digit1': case 'Digit2': case 'Digit3': case 'Digit4':
        display(mode.options[Number(e.code[5]) - 1].value)
        break
    }
  })
  window.addEventListener('keyup', e => {
    keys.delete(e.code)
    if (e.code === 'Space' && held) {
      compare(false)
      held = false
    }
  })
  window.addEventListener('blur', () => {
    stopInput()
    if (held) compare(false)
    held = false
  })
  const resize = new ResizeObserver(viewportSize)
  resize.observe(viewport)
  reset()
  render(performance.now())
  message.hidden = true
  el('#steps').disabled = el('#tools').disabled = false
  if (!embedded) canvas.focus({ preventScroll: true })

  // Expose only camera transforms for reproducible offline captures.
  window.review = {
    pose: () => ({
      eye: camera.position.toArray(), center: center.toArray(), yaw, pitch, radius,
      width: canvas.width, height: canvas.height, aspect: camera.aspect,
      fov: camera.fov, matrix: camera.projectionMatrix.toArray(),
      display: mode.value, cropped, orbit, focus, isolated,
    }),
    place: (position, target, fov = 52) => {
      stopInput()
      compare(false)
      cropped = orbit = false
      customFov = fov
      sync()
      camera.position.fromArray(position)
      const delta = vec(target).sub(camera.position)
      yaw = Math.atan2(delta.x, -delta.z)
      pitch = Math.atan2(delta.y, Math.hypot(delta.x, delta.z))
      radius = delta.length()
      updatePose()
    },
  }
}

start().catch(error => {
  console.error(error)
  message.textContent = 'Could not open the local scene. ' + error.message
})
