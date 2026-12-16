import test from 'node:test'
import assert from 'node:assert/strict'
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, type Scene, type WebGLRenderer } from 'three'
import { inspection } from '../src/spatial/inspection.ts'
import { reconstruct } from '../src/spatial/model.ts'

function studio() {
  const size = { width: 640, height: 480 }
  const object = { kind: 'custom', name: 'Box', box: [200, 200, 700, 700], depthCm: 200 }
  const scene = reconstruct(JSON.stringify({ objects: [object, { ...object, depthCm: 600 }] }), size)
  const groups = scene.objects.map((s) => {
    const group = new Group()
    group.position.copy(s.origin)
    return group
  })
  const clay = new MeshStandardMaterial()
  const original = [clay, new MeshStandardMaterial()]
  const first = new Mesh(new BoxGeometry(), original)
  const second = new Mesh(new BoxGeometry(), clay)
  groups[0].add(first)
  groups[1].add(second)
  const captures: Scene[] = []
  const renderer = {
    capabilities: { maxTextureSize: 2048, getMaxAnisotropy: () => 1 },
    target: null as unknown,
    getRenderTarget() {
      return this.target
    },
    setRenderTarget(target: unknown) {
      this.target = target
    },
    render(scene: Scene) {
      captures.push(scene)
    },
  }
  const view = inspection(renderer as unknown as WebGLRenderer, scene, groups, size as HTMLCanvasElement)
  return { view, groups, first, second, original, clay, captures, renderer, scene }
}

test('inspection restores both the original material array and single material after every workspace pass', () => {
  const { view, first, second, original, clay, captures, renderer } = studio()
  clay.emissive.setHex(0x48328b)
  for (const mode of ['geometry', 'depth', 'wireframe', 'normals', 'texture'] as const) {
    view.apply(mode, 0)
    assert.equal(first.material === original, mode === 'geometry')
    assert.equal(second.material === clay, mode === 'geometry')
    if (mode === 'texture') {
      assert.equal(first.material.length, original.length)
      assert.notEqual(first.material[0], second.material)
      assert.equal(first.material[0].emissive.getHex(), 0x48328b)
      assert.equal(second.material.emissive.getHex(), 0)
    } else assert.equal(captures.length, 0)
    view.restore()
    assert.equal(first.material, original)
    assert.equal(second.material, clay)
    assert.equal(clay.emissive.getHex(), 0x48328b)
    assert.equal(renderer.target, null)
  }
  view.dispose()
})

test('the source pass sees moved and deleted subjects at their original poses without altering the edit', () => {
  const { view, groups, scene, captures, first, original } = studio()
  groups[0].position.x += 3
  groups[1].visible = false
  view.apply('texture', -1)
  view.restore()
  assert.equal(groups[1].visible, false)
  assert.equal(groups[0].position.x, scene.objects[0].origin.x + 3)
  const updatedX = scene.objects[0].origin.x + 1
  groups[0].position.x = updatedX
  view.apply('texture', -1)
  assert.equal(captures.length, 1)
  assert.equal(captures[0].children[1].visible, true)
  assert.equal(captures[0].children[0].position.x, scene.objects[0].origin.x)
  assert.equal(groups[0].position.x, updatedX)
  view.dispose()
  assert.equal(first.material, original)
})

test('a moving proxy cannot seed the photo depth texture', () => {
  const { view, captures } = studio()
  view.apply('texture', -1, true)
  view.restore()
  assert.equal(captures.length, 0)
  view.apply('texture', -1, false)
  view.restore()
  assert.equal(captures.length, 1)
  view.dispose()
})
