import { detailField, type DetailField } from './detailField.ts'
import type { sculptScene } from './geometry.ts'
import type { LocalDepth } from './localDepth.ts'
import type { Reconstruction } from './model.ts'
import { localMesh } from './projection.ts'
import { subdivide } from './refinedMesh.ts'
import { visibility } from './visibility.ts'

type Proposal = NonNullable<ReturnType<typeof subdivide>>
type Models = ReturnType<typeof sculptScene>

// Test the actual triangles, including interpolation between samples.
// A candidate cannot take a single source pixel from a neighbour or worsen
// the aggregate fit to high-confidence Gemini measurements.
function check(field: DetailField, trial: ReturnType<typeof visibility>, count: number) {
  const { raster, measured, prior } = field
  const scores = Array.from({ length: count }, () => ({
    changed: 0,
    improvement: 0,
    regression: 0,
    reject: false,
  }))
  for (let i = 0; i < raster.ids.length; i++) {
    const id = raster.ids[i]
    if (trial.ids[i] !== id) {
      if (id) scores[id - 1].reject = true
      if (trial.ids[i]) scores[trial.ids[i] - 1].reject = true
      continue
    }
    if (!id) continue
    const a = raster.depth[i],
      b = trial.depth[i]
    const score = scores[id - 1]
    if (!(Math.abs(b / a - 1) <= 0.0061)) score.reject = true
    if (prior[i]) score.regression += (Math.abs(b - prior[i]) - Math.abs(a - prior[i])) / a
    if (!measured[i]) continue
    if (Math.abs(a - b) > 0.0001 * a) score.changed++
    score.improvement += (Math.abs(a - measured[i]) - Math.abs(b - measured[i])) / a
  }
  return scores
}

export function refineMeshes(
  scene: Reconstruction,
  models: Models,
  local: LocalDepth,
): {
  meshes: Map<number, Proposal>
  registered?: DetailField['registered']
} {
  const { width, height, inverse } = local
  const accepted = new Map<number, Proposal>()
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    Math.min(width, height) < 32 ||
    Math.max(width, height) > 1536 ||
    Math.abs(width / height / scene.aspect - 1) > 0.05 ||
    inverse.length !== width * height ||
    !inverse.every(Number.isFinite)
  )
    return { meshes: accepted }

  const origins = scene.objects.map((s) => s.origin)
  const roots = models.map((m) => m.full ?? m.proxy)
  const base = roots.map(localMesh)
  const before = visibility(scene, origins, scene.original, width, height, base)
  const field = detailField(scene, local, before)
  if (!field) return { meshes: accepted }
  const order = roots.map((_, i) => i).sort((a, b) => field.counts[b] - field.counts[a])
  // Limit *extra* working memory, never downsample the existing meshes.
  let budget = 240_000
  for (const i of order) {
    if (field.counts[i] < 64 || budget < 1_000) break
    const candidate = subdivide(scene, i, roots[i], base[i], field, budget)
    if (!candidate) continue
    accepted.set(i, candidate)
    budget -= (candidate.indices.length - base[i].indices.length) / 3
  }
  // Removing a front proposal may expose a previously hidden one. Validate
  // the exact surviving combination after each rollback.
  while (accepted.size) {
    const previous = accepted.size
    const trial = visibility(
      scene,
      origins,
      scene.original,
      width,
      height,
      base.map((m, i) => accepted.get(i) ?? m),
    )
    const checks = check(field, trial, scene.objects.length)
    for (const [i, proposal] of accepted) {
      const { reject, changed, improvement, regression } = checks[i]
      if (reject || changed < 48 || improvement <= 0 || regression > 0) {
        proposal.mesh.geometry.dispose()
        accepted.delete(i)
      }
    }
    if (accepted.size === previous) break
  }
  return { meshes: accepted, registered: field.registered }
}
