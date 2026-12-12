import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  Mesh,
  MeshBasicMaterial,
  Scene,
  SRGBColorSpace,
  WebGLRenderTarget,
  type PerspectiveCamera,
  type WebGLRenderer,
} from 'three'
import { surface } from '../document/composite.ts'
import type { Field } from './depth.ts'
import type { Placements, Reconstruction } from './model.ts'

// Unproject every sample with the same off-axis lens as Photo view. Drop
// triangles across depth jumps so a foreground edge never stretches into
// a wall. Cross-object triangles stay intact until one object is moved.
export function surfaceGeometry(model: Reconstruction, field: Field) {
  const { width, height, values, owners } = field
  const xyz = new Float32Array(values.length * 3)
  const uv = new Float32Array(values.length * 2)
  const indices = new Uint32Array((width - 1) * (height - 1) * 6)
  let count = 0
  function triangle(a: number, b: number, c: number) {
    const near = Math.min(values[a], values[b], values[c])
    const far = Math.max(values[a], values[b], values[c])
    if (far - near > near * 0.035) return
    indices[count++] = a
    indices[count++] = b
    indices[count++] = c
  }
  for (let i = 0; i < values.length; i++) {
    const x = i % width,
      y = Math.floor(i / width)
    const u = x / (width - 1),
      v = y / (height - 1)
    const z = values[i]
    xyz[3 * i] = ((u - 0.5) * model.aspect * z) / model.focal
    xyz[3 * i + 1] = ((model.horizon - v) * z) / model.focal
    xyz[3 * i + 2] = -z
    uv[2 * i] = u
    uv[2 * i + 1] = 1 - v
    if (x && y) {
      triangle(i - width - 1, i - 1, i - width)
      triangle(i - 1, i, i - width)
    }
  }
  const geometry = new BufferGeometry()
  const vertices = new BufferAttribute(xyz.slice(), 3)
  const faces = new BufferAttribute(indices.slice(0, count), 1)
  geometry.setAttribute('position', vertices)
  geometry.setAttribute('uv', new BufferAttribute(uv, 2))
  geometry.setIndex(faces)
  function place(positions: Placements) {
    const delta = positions.map((p, i) => {
      if (!p) return null
      const origin = model.objects[i].origin
      if (p.x === origin.x && p.y === origin.y && p.z === origin.z) return undefined
      return { x: p.x - origin.x, y: p.y - origin.y, z: p.z - origin.z }
    })
    vertices.array.set(xyz)
    for (let i = 0; i < values.length; i++) {
      const d = delta[owners[i] - 1]
      if (!d) continue
      vertices.array[3 * i] += d.x
      vertices.array[3 * i + 1] += d.y
      vertices.array[3 * i + 2] += d.z
    }
    let size = 0
    for (let i = 0; i < count; i += 3) {
      const a = indices[i],
        b = indices[i + 1],
        c = indices[i + 2]
      const d = delta[owners[a] - 1]
      if (d === null || d !== delta[owners[b] - 1] || d !== delta[owners[c] - 1]) continue
      faces.array[size++] = a
      faces.array[size++] = b
      faces.array[size++] = c
    }
    geometry.setDrawRange(0, size)
    vertices.needsUpdate = faces.needsUpdate = true
  }
  return { geometry, place }
}

// The preview and final coverage mask share one mesh, texture and camera.
// Transparent pixels have no reliable source and must be reconstructed.
export function photoSurface(renderer: WebGLRenderer, model: Reconstruction, source: HTMLCanvasElement) {
  if (!model.field) return
  const { geometry, place } = surfaceGeometry(model, model.field)
  const scale = Math.min(1, 2048 / Math.max(source.width, source.height))
  const copy = surface(Math.round(source.width * scale), Math.round(source.height * scale))
  copy.imageSmoothingQuality = 'high'
  copy.drawImage(source, 0, 0, copy.canvas.width, copy.canvas.height)
  const texture = new CanvasTexture(copy.canvas)
  texture.colorSpace = SRGBColorSpace
  const material = new MeshBasicMaterial({ map: texture, toneMapped: false })
  const mesh = new Mesh(geometry, material)
  mesh.frustumCulled = false
  const scene = new Scene()
  scene.add(mesh)
  scene.background = new Color(0xbcbcc5)
  function project(camera: PerspectiveCamera, width: number, height: number) {
    const target = new WebGLRenderTarget(width, height)
    target.texture.colorSpace = SRGBColorSpace
    const background = scene.background
    const previous = renderer.getRenderTarget()
    const color = renderer.getClearColor(new Color()),
      alpha = renderer.getClearAlpha()
    const pixels = new Uint8Array(width * height * 4)
    try {
      scene.background = null
      renderer.setRenderTarget(target)
      renderer.setClearColor(0, 0)
      renderer.render(scene, camera)
      renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels)
    } finally {
      renderer.setRenderTarget(previous)
      renderer.setClearColor(color, alpha)
      scene.background = background
      target.dispose()
    }
    const ctx = surface(width, height)
    const output = ctx.createImageData(width, height)
    for (let y = 0; y < height; y++)
      output.data.set(pixels.subarray(4 * y * width, 4 * (y + 1) * width), 4 * (height - y - 1) * width)
    ctx.putImageData(output, 0, 0)
    return ctx.canvas
  }
  return {
    scene,
    place,
    project,
    dispose() {
      texture.dispose()
      copy.canvas.width = 0
      material.dispose()
      geometry.dispose()
    },
  }
}
