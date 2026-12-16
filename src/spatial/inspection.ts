import {
  Box3,
  CanvasTexture,
  Color,
  DataTexture,
  DepthTexture,
  FloatType,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NearestFilter,
  RedFormat,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  Vector3,
  WebGLRenderTarget,
  type WebGLRenderer,
} from 'three'
import type { DetailField } from './detailField.ts'
import { lens } from './lens.ts'
import type { Reconstruction } from './model.ts'

export type InspectionMode = 'geometry' | 'texture' | 'wireframe' | 'depth' | 'normals'

// Rasterize the original pose once. A deleted or moved foreground object
// still occludes the background in the photograph. Clone only the scene graph,
// sharing the immutable geometry with the live viewport.
function projectPhoto(
  renderer: WebGLRenderer,
  data: Reconstruction,
  groups: Group[],
  source: HTMLCanvasElement,
  registered?: DetailField['registered'],
) {
  const { camera, matrix } = lens(data.original, data.aspect)
  const size = Math.min(2048, renderer.capabilities.maxTextureSize)
  const width = Math.max(1, Math.round(size * Math.min(data.aspect, 1)))
  const height = Math.max(1, Math.round(size * Math.min(1 / data.aspect, 1)))
  const target = new WebGLRenderTarget(width, height, {
    minFilter: NearestFilter,
    magFilter: NearestFilter,
    depthTexture: new DepthTexture(width, height),
  })
  const scene = new Scene()
  scene.background = new Color(0)
  const labels = groups.map((group, i) => {
    const copy = group.clone()
    copy.visible = true
    copy.position.copy(data.objects[i].origin)
    const label = new MeshBasicMaterial({ color: new Color((i + 1) / 255, 0, 0) })
    copy.traverse((node) => {
      if (node instanceof Mesh) node.material = label
    })
    scene.add(copy)
    return label
  })
  const previous = renderer.getRenderTarget()
  try {
    renderer.setRenderTarget(target)
    renderer.render(scene, camera)
  } catch (error) {
    target.dispose()
    throw error
  } finally {
    renderer.setRenderTarget(previous)
    labels.forEach((m) => m.dispose())
  }

  // Bound GPU memory on large imports without resampling the document.
  const scale = Math.min(4096, renderer.capabilities.maxTextureSize) / Math.max(source.width, source.height)
  let image = source
  if (scale < 1) {
    image = document.createElement('canvas')
    image.width = Math.max(1, Math.round(source.width * scale))
    image.height = Math.max(1, Math.round(source.height * scale))
    image.getContext('2d')!.drawImage(source, 0, 0, image.width, image.height)
  }
  const photo = new CanvasTexture(image)
  photo.colorSpace = SRGBColorSpace
  photo.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy())

  // Layer alpha can contradict even an apparently good mesh fit.
  const mask = data.silhouettes
  const owners = new DataTexture(
    mask?.ids ?? new Uint8Array(1),
    mask?.width ?? 1,
    mask?.height ?? 1,
    RedFormat,
  )
  owners.needsUpdate = true
  // The scene z-buffer cannot see a foreground pixel that lies just
  // outside its modelled silhouette. Reject out-of-layer photo samples
  // independently with the registered local prediction.
  const disparity = new DataTexture(
    registered?.inverse ?? new Float32Array(1),
    registered?.width ?? 1,
    registered?.height ?? 1,
    RedFormat,
    FloatType,
  )
  disparity.needsUpdate = true
  const shifts = groups.map(() => new Vector3())
  const projected = groups.map(() => new Map<MeshStandardMaterial, MeshStandardMaterial>())
  function material(clay: MeshStandardMaterial, i: number) {
    const existing = projected[i].get(clay)
    if (existing) return existing
    const painted = clay.clone()
    // Preserve the actual lit clay at back faces, grazing angles, occlusions
    // and outside the photograph. Visible color is already lit in the photo.
    painted.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, {
        photo: { value: photo },
        sourceDepth: { value: target.depthTexture },
        sourceOwner: { value: target.texture },
        layerOwner: { value: owners },
        disparity: { value: disparity },
        objectId: { value: i + 1 },
        sourceMatrix: { value: matrix },
        sourceShift: { value: shifts[i] },
        sourceEye: { value: camera.position },
        pixelAngle: { value: 1 / (height * data.original.focal) },
        clipNear: { value: camera.near },
        clipFar: { value: camera.far },
      })
      const varying = 'varying vec4 photoClip; varying vec3 photoRay;\n'
      shader.vertexShader =
        varying +
        `
        uniform mat4 sourceMatrix;
        uniform vec3 sourceShift, sourceEye;
      ` +
        shader.vertexShader.replace(
          '#include <project_vertex>',
          `
        #include <project_vertex>
        vec3 original = (modelMatrix * vec4(transformed, 1.)).xyz + sourceShift;
        photoClip = sourceMatrix * vec4(original, 1.);
        photoRay = sourceEye - original;
      `,
        )
      shader.fragmentShader =
        varying +
        `
        uniform sampler2D photo, sourceDepth, sourceOwner, layerOwner, disparity;
        uniform float objectId, pixelAngle, clipNear, clipFar;
      ` +
        shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          `
        vec2 uvPhoto = photoClip.xy * (0.5 / max(clipNear, photoClip.w)) + 0.5;
        vec3 rgbPhoto = texture2D(photo, uvPhoto).rgb;
        float id = texture2D(sourceOwner, uvPhoto).r * 255.;
        float layer = texture2D(layerOwner, vec2(uvPhoto.x, 1.-uvPhoto.y)).r * 255.;
        float predicted = texture2D(disparity, vec2(uvPhoto.x, 1.-uvPhoto.y)).r;
        float agreement = predicted > 0. ? 1. - smoothstep(0.16, 0.34, abs(predicted * photoClip.w - 1.)) : 1.;
        float z = texture2D(sourceDepth, uvPhoto).r;
        float recorded = clipNear * clipFar / (clipFar + (clipNear - clipFar) * z);
        float facing = dot(normal * mat3(viewMatrix), normalize(photoRay));
        float tolerance = max(0.0015, pixelAngle / max(0.2, facing));
        if (photoClip.w >= clipNear && photoClip.w <= clipFar &&
            all(lessThanEqual(abs(uvPhoto - 0.5), vec2(0.5))) &&
            abs(id - objectId) < 0.5 && (layer < 0.5 || abs(layer - objectId) < 0.5) &&
            abs(recorded - photoClip.w) < tolerance * photoClip.w) {
          outgoingLight = mix(outgoingLight, rgbPhoto + emissive, agreement * smoothstep(0.12, 0.38, facing));
        }
        #include <opaque_fragment>
      `,
        )
    }
    projected[i].set(clay, painted)
    return painted
  }
  return {
    material,
    shifts,
    dispose() {
      projected.forEach((materials) => materials.forEach((m) => m.dispose()))
      owners.dispose()
      disparity.dispose()
      target.dispose()
      photo.dispose()
    },
  }
}

export function diagnostic(selected: boolean, center: Vector3, extent: Vector3) {
  return new ShaderMaterial({
    uniforms: {
      center: { value: center },
      extent: { value: extent },
      normals: { value: false },
      selected: { value: selected },
    },
    vertexShader: `
      uniform vec3 center, extent;
      varying vec3 n;
      varying float depth;
      void main() {
        vec4 p = modelViewMatrix * vec4(position, 1.);
        gl_Position = projectionMatrix * p;
        n = normalMatrix * normal;
        vec3 axis = vec3(viewMatrix[0].z, viewMatrix[1].z, viewMatrix[2].z);
        float span = max(0.001, dot(abs(axis), extent));
        depth = 0.5 + (p.z - (viewMatrix * vec4(center, 1.)).z) / span;
      }`,
    fragmentShader: `
      uniform bool normals, selected;
      varying vec3 n;
      varying float depth;
      void main() {
        vec3 color = normals ? normalize(n) * 0.5 + 0.5 : vec3(clamp(depth, 0., 1.));
        if (selected) color = mix(color, vec3(0.54, 0.35, 1.), 0.38);
        gl_FragColor = vec4(color, 1.);
      }`,
  })
}

// Apply only around the workspace draw. No change to the model, geometry,
// live selection, photo preview or generation guides survives restore().
export function inspection(
  renderer: WebGLRenderer,
  data: Reconstruction,
  groups: Group[],
  source: HTMLCanvasElement,
  registered?: DetailField['registered'],
) {
  const saved = new Map<Mesh, Mesh['material']>()
  const center = new Vector3(),
    extent = new Vector3()
  const diagnostics = [diagnostic(false, center, extent), diagnostic(true, center, extent)]
  const lines = [0x363943, 0x6330ce].map((color) => {
    const material = new MeshStandardMaterial({
      color,
      wireframe: true,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    })
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <project_vertex>',
        '#include <project_vertex>\ngl_Position.z -= 0.000003 * gl_Position.w;',
      )
    }
    return material
  })
  let projection: ReturnType<typeof projectPhoto> | undefined
  function restore() {
    saved.forEach((material, mesh) => {
      mesh.material = material
    })
    saved.clear()
  }
  return {
    restore,
    apply(mode: InspectionMode, selected: number, moving = false) {
      if (mode === 'geometry') return
      // The motion proxy never defines the persistent source depth buffer.
      if (mode === 'texture' && !projection && moving) return
      if (mode === 'texture') projection ??= projectPhoto(renderer, data, groups, source, registered)
      if (mode === 'depth') {
        const bounds = new Box3()
        for (const group of groups) if (group.visible) bounds.expandByObject(group)
        bounds.getCenter(center)
        bounds.getSize(extent)
      }
      diagnostics.forEach((m) => {
        m.uniforms.normals.value = mode === 'normals'
      })
      groups.forEach((group, i) => {
        const active = Number(selected === i)
        const subject = data.objects[i]
        if (mode === 'texture' && subject.observation?.visibility === 'inferred') return
        // Placements are translations. Undo the current edit when sampling
        // the source so texture remains fixed in each object's local frame.
        projection?.shifts[i].copy(subject.origin).sub(group.position)
        const paint = (clay: MeshStandardMaterial) => {
          const painted = projection!.material(clay, i)
          painted.emissive.setHex(active ? 0x48328b : 0)
          return painted
        }
        group.traverseVisible((node) => {
          if (!(node instanceof Mesh)) return
          const clay = node.material
          saved.set(node, clay)
          if (mode === 'texture') node.material = Array.isArray(clay) ? clay.map(paint) : paint(clay)
          else node.material = mode === 'wireframe' ? lines[active] : diagnostics[active]
        })
      })
    },
    dispose() {
      restore()
      projection?.dispose()
      diagnostics.forEach((m) => m.dispose())
      lines.forEach((m) => m.dispose())
    },
  }
}
