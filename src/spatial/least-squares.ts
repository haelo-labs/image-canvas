import { clamp } from '../canvas/camera.ts'

// Columns are changes in units of their prior standard deviation. Each
// measurement touches at most two subjects. Positive residuals violate a
// one-sided constraint. Equalities are signed.
export interface Equation {
  terms: [number, number][]
  offset: number
  limit?: boolean
}

export function residual(row: Equation, x: Float64Array) {
  let value = row.offset
  for (const [i, a] of row.terms) value += a * x[i]
  return row.limit ? Math.max(0, value) : value
}

function loss(rows: Equation[], x: Float64Array) {
  let result = x.reduce((sum, v) => sum + v * v, 0)
  for (const row of rows) {
    const r = Math.abs(residual(row, x))
    result += r < 3 ? r * r : 6 * r - 9
  }
  return result
}

// Iteratively reweighted least squares with Huber loss. The unit prior makes
// the normal matrix positive definite, even with no independent scale cue.
// The scene cap keeps it small (at most 120 x 120).
export function solve(rows: Equation[], n: number) {
  const matrix = Array.from({ length: n }, () => new Float64Array(n))
  const step = new Float64Array(n),
    trial = new Float64Array(n),
    x = new Float64Array(n)
  let cost = loss(rows, x)
  for (let iteration = 0; iteration < 9 && cost > 1e-8; ++iteration) {
    step.fill(0)
    for (let i = 0; i < n; ++i) matrix[i].fill(0)[i] = 1
    for (const row of rows) {
      const error = Math.abs(residual(row, x))
      if (row.limit && !error) continue
      const w = error > 3 ? 3 / error : 1
      for (const [i, a] of row.terms) {
        step[i] -= w * a * row.offset
        for (const [j, b] of row.terms) matrix[i][j] += w * a * b
      }
    }
    // Cholesky and forward/back substitution, in place.
    for (let i = 0; i < n; ++i) {
      for (let j = 0; j <= i; ++j) {
        let value = matrix[i][j]
        for (let k = 0; k < j; ++k) value -= matrix[i][k] * matrix[j][k]
        if (j === i) matrix[i][j] = Math.sqrt(value)
        else {
          matrix[i][j] = value / matrix[j][j]
          step[i] -= matrix[i][j] * step[j]
        }
      }
      step[i] /= matrix[i][i]
    }
    for (let i = n - 1; i >= 0; --i) {
      for (let j = i + 1; j < n; ++j) step[i] -= matrix[j][i] * step[j]
      step[i] /= matrix[i][i]
    }
    let next = Infinity
    for (let t = 1; t >= 1 / 32; t /= 2) {
      for (let i = 0; i < n; ++i) trial[i] = x[i] + t * (clamp(step[i], -2.5, 2.5) - x[i])
      next = loss(rows, trial)
      if (next < cost) break
    }
    if (!(next < cost)) break
    x.set(trial)
    if (cost - next < 1e-5 * cost) break
    cost = next
  }
  return x
}
