import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BoxGeometry, Color, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, Scene,
  ShaderMaterial,
} from 'three'
import { volumeDisplay } from '../src/spatial/volumeDisplay.ts'
import { adaptVolumeScene } from '../src/spatial/volumeScene.ts'

function workspace() {
  const scene = new Scene()
  const background = scene.background = new Color(0xeeeeee)
  const root = new Group()
  const [subject, other, shadow, sky, ground] = ['subject_0', 'subject_1', 'shadow_0', 'sky', 'ground'].map(name => {
    const mesh: Mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial())
    mesh.name = name
    mesh.position.set(name === 'subject_1' ? 1 : 0, 0.5, -4)
    root.add(mesh)
    return mesh
  })
  const volume = adaptVolumeScene(root, {
    eye: [0, 1, 0], target: [0, 1, -4], aspect: 1.5, fov: 50, subjects: [{}, {}],
  })
  scene.add(volume.environment, ...volume.models.map(m => m.group))
  const renderer = { shadowMap: { enabled: false }, autoClear: true, render: () => {} }
  const display = volumeDisplay(volume, renderer, scene)
  const camera = new PerspectiveCamera()
  return { scene, camera, background, renderer, subject, other, shadow, sky, ground, display,
    dispose() { display.dispose(); volume.dispose() } }
}

test('isolating and highlighting a mesh never alters the photo preview or neutral render guide', t => {
  const { renderer, subject, other, shadow, sky, ground, display, camera, dispose } = workspace()
  t.after(dispose)
  const original = subject.material
  renderer.render = () => {
    assert.notEqual(subject.material, original)
    assert(subject.material instanceof MeshBasicMaterial)
    assert(subject.visible && !other.visible && !shadow.visible && !sky.visible && !ground.visible)
  }
  display.draw(camera, 'texture', 0, true)
  renderer.render = () => {
    assert.equal(subject.material, original)
    assert(subject.visible && other.visible && shadow.visible && sky.visible && ground.visible)
  }
  display.draw(camera, 'texture')
  renderer.render = () => {
    assert(subject.material instanceof MeshStandardMaterial)
    assert.equal(subject.material, other.material)
    assert(subject.visible && other.visible && !shadow.visible && !sky.visible && ground.visible)
    assert(renderer.shadowMap.enabled)
  }
  display.draw(camera, 'geometry')
  assert.equal(subject.material, original)
  assert(!renderer.shadowMap.enabled)
})

test('diagnostic materials and a failed wireframe pass leave the editor ready for the next draw', t => {
  const { scene, camera, background, renderer, subject, sky, display, dispose } = workspace()
  t.after(dispose)
  const original = subject.material
  for (const mode of ['depth', 'normals'] as const) {
    renderer.render = () => {
      assert(subject.material instanceof ShaderMaterial)
      assert.equal(subject.material.uniforms.normals.value, mode === 'normals')
      assert(!sky.visible)
    }
    display.draw(camera, mode)
  }
  let draws = 0
  renderer.render = () => {
    if (++draws === 1) return
    assert(subject.material instanceof MeshBasicMaterial && subject.material.wireframe)
    assert.equal(scene.background, null)
    assert(!renderer.autoClear)
    throw new Error('test interruption')
  }
  assert.throws(() => display.draw(camera, 'wireframe'), /test interruption/)
  assert.equal(draws, 2)
  assert.equal(scene.background, background)
  assert.equal(subject.material, original)
  assert(renderer.autoClear && sky.visible && !renderer.shadowMap.enabled)
})
