import {
  Box3, DoubleSide, Mesh, MeshBasicMaterial, MeshStandardMaterial, Vector3,
  type Material, type Object3D, type PerspectiveCamera, type Scene, type WebGLRenderer,
} from 'three'
import { diagnostic, type InspectionMode } from './inspection.ts'
import type { VolumeScene } from './volumeScene.ts'

// The imported surface already carries colors for every direction. Only
// substitute materials during a draw. Visibility here is independent of edits.
type VolumeRenderer = Pick<WebGLRenderer, 'render' | 'autoClear'> & { shadowMap: { enabled: boolean } }
export function volumeDisplay(volume: VolumeScene, renderer: VolumeRenderer, scene: Scene) {
  const clay = new MeshStandardMaterial({ color: 0xc6c6ce, roughness: 0.9, side: DoubleSide })
  const chosen = clay.clone()
  chosen.emissive.setHex(0x48328b)
  const ground = clay.clone()
  ground.color.setHex(0xa6a6b0)
  const wire = new MeshBasicMaterial({ color: 0x383641, wireframe: true, depthWrite: false, transparent: true, opacity: 0.58 })
  const center = new Vector3(), extent = new Vector3()
  const diagnostics = [diagnostic(false, center, extent), diagnostic(true, center, extent)]
  const materials: Material[] = [clay, chosen, ground, wire, ...diagnostics]
  const parts: { mesh: Mesh; texture: Mesh['material']; highlight?: Mesh['material']; visible: boolean;
    id: number; overlay: boolean; floor: boolean }[] = []

  function tint(m: Material) {
    if (!(m instanceof MeshBasicMaterial)) return m
    const copy = m.clone()
    copy.color.multiplyScalar(1.13)
    copy.color.g *= 0.74
    copy.color.b *= 1.35
    materials.push(copy)
    return copy
  }
  function collect(root: Object3D, id: number) {
    root.traverse(mesh => {
      if (!(mesh instanceof Mesh)) return
      let overlay = false, floor = false
      for (let node: Object3D | null = mesh; node && node !== root; node = node.parent) {
        overlay ||= /^(sky|shadow)/i.test(node.name)
        floor ||= /^ground/i.test(node.name)
      }
      const texture = mesh.material as Mesh['material']
      const highlight = id >= 0 && !overlay ? (Array.isArray(texture) ? texture.map(tint) : tint(texture)) : undefined
      parts.push({ mesh, id, overlay, floor, texture, highlight, visible: mesh.visible })
    })
  }
  collect(volume.environment, -1)
  volume.models.forEach(({ group }, i) => collect(group, i))

  function draw(camera: PerspectiveCamera, mode: InspectionMode, selected = -1, solo = false) {
    const backdrop = scene.background, clear = renderer.autoClear, shadows = renderer.shadowMap.enabled
    const isolated = solo && selected >= 0
    const useClay = mode === 'geometry' || mode === 'wireframe'
    if (mode === 'depth') {
      const bounds = new Box3()
      volume.models.forEach(({ group, proxy }, i) => {
        if (group.visible && (!isolated || selected === i)) bounds.expandByObject(proxy)
      })
      bounds.getCenter(center)
      bounds.getSize(extent)
    }
    diagnostics.forEach(m => { m.uniforms.normals.value = mode === 'normals' })
    try {
      renderer.shadowMap.enabled = useClay
      for (const { mesh, id, overlay, floor, visible, texture, highlight } of parts) {
        const active = selected >= 0 && selected === id
        mesh.visible = visible && (!isolated || active) && (!overlay || (mode === 'texture' && !isolated))
        if (!mesh.visible) continue
        if (mode === 'texture') mesh.material = active && highlight ? highlight : texture
        else if (useClay) mesh.material = active ? chosen : floor ? ground : clay
        else mesh.material = diagnostics[Number(active)]
      }
      renderer.render(scene, camera)
      if (mode === 'wireframe') {
        scene.background = null
        renderer.autoClear = false
        for (const { mesh } of parts) mesh.material = wire
        renderer.render(scene, camera)
      }
    } finally {
      for (const { mesh, visible, texture } of parts) {
        mesh.visible = visible
        mesh.material = texture
      }
      scene.background = backdrop
      renderer.autoClear = clear
      renderer.shadowMap.enabled = shadows
    }
  }
  return { draw, dispose: () => materials.forEach(m => m.dispose()) }
}
