// Classic worker. No image bytes leave the worker during inference.
const progress = (stage) => self.postMessage({ stage })

async function prepare(blob) {
  const bitmap = await createImageBitmap(blob)
  try {
    // V2 Small uses a 14px patch stride. Keep both axes aligned to patches.
    const scale = 55 / Math.max(bitmap.width, bitmap.height)
    const dimension = (n) => 14 * Math.max(4, Math.round(n * scale))
    const width = dimension(bitmap.width)
    const height = dimension(bitmap.height)
    const context = new OffscreenCanvas(width, height).getContext('2d', { alpha: false })
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, width, height)
    const rgba = context.getImageData(0, 0, width, height).data
    const pixels = width * height
    const input = new Float32Array(3 * pixels)
    for (let i = 0; i < pixels; i++) {
      input[i] = (rgba[4 * i] / 255 - 0.485) / 0.229
      input[i + pixels] = (rgba[4 * i + 1] / 255 - 0.456) / 0.224
      input[i + 2 * pixels] = (rgba[4 * i + 2] / 255 - 0.406) / 0.225
    }
    return { width, height, input, rgba }
  } finally {
    bitmap.close()
  }
}

async function infer(model, tensor, provider) {
  const backend = provider === 'webgpu' ? 'WebGPU' : 'WebAssembly'
  progress(`Estimating local depth with ${backend}…`)
  const session = await ort.InferenceSession.create(model, { executionProviders: [provider] })
  try {
    const output = (await session.run({ pixel_values: tensor })).predicted_depth
    const values = output.data
    if (
      !(values instanceof Float32Array) ||
      values.length !== tensor.data.length / 3 ||
      !values.every(Number.isFinite)
    )
      throw new Error('Invalid local depth prediction.')
    return { values, backend }
  } finally {
    await session.release()
  }
}

// Sharpen only where the depth prediction and photograph both have an edge.
// The correction stays within existing local extrema and keeps the model's
// original disparity scale for alignment to the baseline.
function refine(values, rgba, width, height) {
  const offsets = [-width, width, -1, 1, -2 * width, 2 * width, -2, 2]
  const out = values.slice()
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const i = y * width + x
      let low = values[i],
        high = low
      let sum = low,
        weighted = low,
        weight = 1
      for (const delta of offsets) {
        const j = i + delta
        const dr = rgba[4 * j] - rgba[4 * i]
        const dg = rgba[4 * j + 1] - rgba[4 * i + 1]
        const db = rgba[4 * j + 2] - rgba[4 * i + 2]
        const w = 1 / (1 + (dr * dr + dg * dg + db * db) / 1600)
        weight += w
        weighted += w * values[j]
        sum += values[j]
        low = Math.min(low, values[j])
        high = Math.max(high, values[j])
      }
      const shift = 0.65 * (weighted / weight - sum / 9)
      out[i] = Math.min(high, Math.max(low, values[i] + shift))
    }
  }
  return out
}

self.onmessage = async ({ data: blob }) => {
  try {
    progress('Loading local depth model…')
    const assets = new URL('assets/', self.location.href)
    importScripts(new URL('ort.all.min.js', assets).href)
    ort.env.wasm.wasmPaths = assets.href
    ort.env.wasm.numThreads = 1
    const response = await fetch(new URL('model.onnx', assets), {
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
    })
    if (!response.ok) throw new Error('Missing local model.')
    const model = new Uint8Array(await response.arrayBuffer())
    if (model.byteLength !== 99060839) throw new Error('Incomplete local model.')
    const { width, height, input, rgba } = await prepare(blob)
    const tensor = new ort.Tensor('float32', input, [1, 3, height, width])
    let result
    if (navigator.gpu) {
      try {
        result = await infer(model, tensor, 'webgpu')
      } catch {
        // An adapter can be present without support for this graph.
      }
    }
    result ??= await infer(model, tensor, 'wasm')
    progress('Refining local depth edges…')
    const inverse = refine(result.values, rgba, width, height)
    self.postMessage({ width, height, inverse, backend: result.backend }, [inverse.buffer])
  } catch {
    self.postMessage({ error: 'Local depth model unavailable in this browser.' })
  }
}
