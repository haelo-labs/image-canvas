import type { visibility } from './visibility.ts'

export type PhotoRaster = ReturnType<typeof visibility>
export type PerceptionMap = Pick<ImageData, 'data' | 'width' | 'height'>

// Gemini paints approximate solid colours. Cluster the modes of a small RGB
// histogram before matching. Adjacent antialiased edge tones are not objects.
export function matchInstances(input: PerceptionMap, raster: PhotoRaster) {
  const { width, height, ids } = raster
  const { data } = input
  const histogram = new Uint32Array(32768)
  const labels = new Uint16Array(ids.length)
  for (let i = 0; i < ids.length; i++) {
    const x = Math.floor((((i % width) + 0.5) * input.width) / width)
    const y = Math.floor(((Math.floor(i / width) + 0.5) * input.height) / height)
    const j = (y * input.width + x) * 4
    if (data[j + 3] < 200) continue
    const code = ((data[j] >> 3) << 10) | ((data[j + 1] >> 3) << 5) | (data[j + 2] >> 3)
    labels[i] = code
    histogram[code]++
  }
  const modes = Array.from(histogram.keys())
    .filter((k) => histogram[k] >= Math.max(12, ids.length / 50000))
    .sort((a, b) => histogram[b] - histogram[a])
  const palette = new Uint16Array(32768)
  let n = 0
  for (const k of modes) {
    if (palette[k] || k === 0 || n >= 256) continue
    const r = k >> 10,
      g = (k >> 5) & 31,
      b = k & 31
    if (Math.max(r, g, b) < 3) continue
    n++
    for (let x = Math.max(0, r - 2); x <= Math.min(31, r + 2); x++)
      for (let y = Math.max(0, g - 2); y <= Math.min(31, g + 2); y++)
        for (let z = Math.max(0, b - 2); z <= Math.min(31, b + 2); z++)
          if ((x - r) ** 2 + (y - g) ** 2 + (z - b) ** 2 <= 6) palette[(x << 10) | (y << 5) | z] ||= n
  }

  // A single editable subject may have several masks (e.g. a rider and
  // a vehicle). Keep those boundaries even if the owner is the same.
  const overlap = Array.from({ length: n + 1 }, () => new Uint32Array(raster.objects.length + 1))
  const area = new Uint32Array(n + 1)
  for (let i = 0; i < ids.length; i++) {
    const label = (labels[i] = palette[labels[i]])
    overlap[label][ids[i]]++
    area[label]++
  }
  const owner = new Uint8Array(n + 1)
  for (let l = 1; l <= n; l++) {
    const hits = overlap[l]
    let best = 0,
      second = 0,
      id = 0
    for (let k = 1; k < hits.length; k++) {
      if (hits[k] > best) {
        second = best
        best = hits[k]
        id = k
      } else second = Math.max(second, hits[k])
    }
    if (best >= 64 && best >= area[l] * 0.37 && best > second * 1.6) owner[l] = id
  }
  const target = new Uint8Array(ids.length)
  for (let i = 0; i < ids.length; i++) target[i] = owner[labels[i]]
  return { target, labels, matches: owner.filter(Boolean).length }
}

export type Segments = ReturnType<typeof matchInstances>
