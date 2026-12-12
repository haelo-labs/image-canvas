import {
  Box3,
  CanvasTexture,
  Color,
  DepthTexture,
  DirectionalLight,
  HemisphereLight,
  LinearFilter,
  MeshStandardMaterial,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector3,
  WebGLRenderTarget,
  type Material,
  type Object3D,
} from 'three'
import { surface } from '../document/composite.ts'
import { sculpt } from './geometry.ts'
import type { Framing, Placements, Reconstruction } from './model.ts'
import { createStudio, photoCamera } from './viewport.ts'

// Project the photo through the original lens onto the same solids the user
// edited. For a moved object, look up its texture at its *old* world position.
const vertexShader = `
  uniform mat4 originalCamera;
  uniform vec3 undoMove;
  varying vec4 sourcePoint;
  varying vec3 normalView;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.);
    sourcePoint = originalCamera * (world + vec4(undoMove, 0.));
    normalView = normalMatrix * normal;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`

// The first depth pass includes objects subsequently removed. Gray means
// newly exposed, cropped or hidden in the source, to be synthesized.
const fragmentShader = `
  uniform sampler2D originalPhoto;
  uniform sampler2D originalDepth;
  varying vec4 sourcePoint;
  varying vec3 normalView;
  void main() {
    vec3 uvz = 0.5 * (sourcePoint.xyz / sourcePoint.w + 1.);
    float depth = texture2D(originalDepth, uvz.xy).r;
    float bias = min(.00006, 1.5 * fwidth(uvz.z) + .000001);
    if (sourcePoint.w > 0. && all(greaterThanEqual(uvz.xy, vec2(0.))) &&
        all(lessThanEqual(uvz.xy, vec2(1.))) && uvz.z <= depth + bias) {
      gl_FragColor = texture2D(originalPhoto, uvz.xy);
    } else {
      float light = dot(normalize(normalView), normalize(vec3(-.4,.8,.5)));
      gl_FragColor = vec4(vec3(.78 + .13 * light), 1.);
    }
  }
`

function camera(model: Reconstruction, frame: Framing) {
  const lens = photoCamera({ ...model, ...frame })
  lens.position.copy(frame.eye)
  lens.lookAt(new Vector3().copy(frame.target))
  lens.updateMatrixWorld()
  return lens
}

export function projectPhoto(
  source: HTMLCanvasElement,
  model: Reconstruction,
  positions: Placements,
  frame: Framing,
  guide?: HTMLCanvasElement,
) {
  const renderer = createStudio(document.createElement('canvas'))
  const width = Math.max(1, Math.round(1536 * Math.min(1, model.aspect)))
  const height = Math.max(1, Math.round(1536 * Math.min(1, 1 / model.aspect)))
  const scene = new Scene()
  const texture = surface(width, height)
  texture.drawImage(source, 0, 0, width, height)
  const photo = new CanvasTexture(texture.canvas)
  photo.minFilter = LinearFilter
  photo.generateMipmaps = false
  const depth = new WebGLRenderTarget(width, height, { depthTexture: new DepthTexture(width, height) })
  const opaque = new MeshBasicMaterial()
  const materials = new Set<Material>([opaque])
  const snapshot = () => {
    const target = surface(width, height)
    target.drawImage(renderer.domElement, 0, 0)
    return target.canvas
  }
  try {
    renderer.setSize(width, height, false)
    renderer.shadowMap.enabled = false
    scene.background = new Color(0xe4e4e9)
    const groups = model.objects.map((s) => sculpt(s).group)
    scene.add(...groups)
    const box = new Box3().setFromObject(scene)
    const ground = new Mesh(new PlaneGeometry(400, 400), new MeshStandardMaterial({ color: 0xd9d9dd }))
    ground.rotation.x = -Math.PI / 2
    ground.position.y = Math.min(-0.4, box.min.y) - 0.006
    // Include otherwise unmodeled distant scenery and the continuous floor.
    const backdrop = new Mesh(new PlaneGeometry(400, 400), new MeshBasicMaterial({ color: 0xe4e4e9 }))
    backdrop.position.z = Math.min(-12, box.min.z - 2)
    scene.add(ground, backdrop)
    const original = camera(model, model.original)
    const target = camera(model, frame)
    const originalCamera = new Matrix4().multiplyMatrices(original.projectionMatrix, original.matrixWorldInverse)
    // A fitted mannequin rarely follows the exact silhouette of the clothes.
    // Block the rest of each foreground footprint behind its proxy during
    // the depth pass, or those pixels get stretched across the floor.
    const blockers = model.objects.flatMap((s, i) => {
      const p = positions[i]
      if (p && p.x === s.origin.x && p.z === s.origin.z && !['person', 'walking', 'seated'].includes(s.kind))
        return []
      const scale = 1 + (s.depth * 0.5 + 0.01) / -s.origin.z
      const blocker = new Mesh(new PlaneGeometry(s.width * scale, s.height * scale), opaque)
      blocker.position.copy(s.origin)
      blocker.position.y += s.height / 2
      blocker.position.multiplyScalar(scale)
      scene.add(blocker)
      return [blocker]
    })
    scene.overrideMaterial = opaque
    renderer.setRenderTarget(depth)
    renderer.render(scene, original)
    blockers.forEach((b) => (b.visible = false))
    scene.overrideMaterial = null
    renderer.setRenderTarget(null)
    groups.forEach((group, i) => {
      const p = positions[i]
      group.visible = !!p
      if (p) group.position.copy(p)
    })
    if (!guide) {
      const sun = new DirectionalLight(0xfffaf4, 2.12)
      sun.position.set(-6, 11, 5)
      scene.add(sun, new HemisphereLight(0xffffff, 0xaaa9ba, 1.65))
      renderer.render(scene, target)
      guide = snapshot()
    }
    function map(node: Object3D, undoMove = new Vector3()) {
      const material = new ShaderMaterial({
        uniforms: {
          originalCamera: { value: originalCamera },
          originalPhoto: { value: photo },
          originalDepth: { value: depth.depthTexture },
          undoMove: { value: undoMove },
        },
        vertexShader,
        fragmentShader,
      })
      materials.add(material)
      node.traverse((child) => {
        if (child instanceof Mesh) {
          materials.add(child.material)
          child.material = material
        }
      })
    }
    map(ground)
    map(backdrop)
    groups.forEach((group, i) => map(group, new Vector3().copy(model.objects[i].origin).sub(group.position)))
    renderer.render(scene, target)
    if (renderer.getContext().isContextLost())
      throw new Error('Unable to build the camera view. Try reopening the image.')
    return { projected: snapshot(), guide }
  } finally {
    scene.traverse((node) => {
      if (node instanceof Mesh) {
        node.geometry.dispose()
        materials.add(node.material)
      }
    })
    materials.forEach((m) => m.dispose())
    depth.dispose()
    photo.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }
}
