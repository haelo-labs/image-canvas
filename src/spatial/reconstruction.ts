import { protects, recoverOcclusion } from './occlusion.ts'
import { matchLayers } from './silhouette.ts'
import type { ImageDocument } from '../document/model.ts'
import type { Reconstruction } from './model.ts'
import { solveScene } from './constraints.ts'
import { buildSurfaces, refineScene } from './depth.ts'
import { edges, fitScene } from './fit.ts'
import { meshBounds, releaseProxies } from './projection.ts'
import { photoEvidence, type SourcePhoto } from './photo-evidence.ts'

type Pixels = Pick<ImageData, 'data' | 'width' | 'height'>

export function projectionError(scene: Reconstruction) {
  let total = 0,
    count = 0
  for (const s of scene.objects) {
    const box = meshBounds(scene.original, scene.aspect, s, s.origin)
    if (!box) continue
    const expected = edges(s.box)
    edges(box).forEach((value, i) => {
      const status = s.observation?.edges[i]
      if (status === 'hidden') return
      const d = value - expected[i]
      const error = status === 'cropped' ? Math.max(0, d * (i < 2 ? 1 : -1)) : Math.abs(d)
      total += error * (i % 2 ? scene.aspect : 1)
      count++
    })
  }
  return count ? (total * 720) / count : undefined
}

export function refineLayout(
  layout: Reconstruction,
  pixels?: Pixels,
  signal?: AbortSignal,
  doc?: ImageDocument,
  photo?: SourcePhoto,
) {
  signal?.throwIfAborted()
  const start = performance.now()
  const geometry = recoverOcclusion(fitScene(layout))
  const layered = doc ? matchLayers(doc, geometry) : geometry
  const evidence = photoEvidence(layered, doc, photo)
  const fitted = evidence ? evidence.refine() : layered
  const fit = performance.now()
  signal?.throwIfAborted()
  const proposal = pixels ? refineScene(fitted, pixels) : fitted
  const validate = evidence?.accepts ?? protects(fitted)
  const measured = validate && proposal !== fitted && !validate(proposal) ? fitted : proposal
  const depth = performance.now()
  const { scene, accepted, rejected } = solveScene(measured, validate)
  const solved = performance.now()
  signal?.throwIfAborted()
  const result = buildSurfaces(!accepted && rejected ? { ...scene, relations: [] } : scene)
  if (import.meta.env?.DEV)
    console.debug('[spatial reconstruction]', {
      fitMs: fit - start,
      depthMs: depth - fit,
      solveMs: solved - depth,
      surfaceMs: performance.now() - solved,
      accepted,
      rejected,
      beforePx720: projectionError(layout),
      afterPx720: projectionError(result),
    })
  releaseProxies(layout.objects.filter((s) => !result.objects.includes(s)))
  return result
}
