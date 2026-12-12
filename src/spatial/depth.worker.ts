import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm'
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'

// Depth Anything V2 Small, Apache-2.0. Only this fixed, anonymous GET
// leaves the worker. Never send pixels, the document name or the page URL.
const url =
  'https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model_quantized.onnx'
const sha256 = 'fcf51f1b230362b28690bb9d1809bf0431f29cad20534e3f589bd7285547f20d'

async function weights() {
  const cache = await self.caches?.open('image-canvas-depth-v1').catch(() => undefined)
  const hit = await cache?.match(url)
  const response = hit ?? (await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' }))
  if (!response.ok) throw new Error('Depth model unavailable')
  const bytes = await response.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  if (Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') !== sha256) {
    await cache?.delete(url)
    throw new Error('Invalid depth model')
  }
  if (!hit) await cache?.put(url, new Response(bytes)).catch(() => {})
  return new Uint8Array(bytes)
}

async function infer({ width, height, data }: ImageData) {
  env.wasm.numThreads = 1
  env.wasm.wasmPaths = { wasm }
  const session = await InferenceSession.create(await weights(), { executionProviders: ['wasm'] })
  try {
    const n = width * height
    const rgb = new Float32Array(3 * n)
    for (let i = 0; i < n; i++) {
      rgb[i] = (data[4 * i] / 255 - 0.485) / 0.229
      rgb[n + i] = (data[4 * i + 1] / 255 - 0.456) / 0.224
      rgb[2 * n + i] = (data[4 * i + 2] / 255 - 0.406) / 0.225
    }
    const result = await session.run({ [session.inputNames[0]]: new Tensor('float32', rgb, [1, 3, height, width]) })
    const output = result[session.outputNames[0]]
    if (output.dims.at(-2) !== height || output.dims.at(-1) !== width || output.data.length !== n)
      throw new Error('Invalid depth size')
    return { width, height, values: new Float32Array(output.data as Float32Array) }
  } finally {
    await session.release()
  }
}

self.onmessage = async (event: MessageEvent<ImageData>) => {
  try {
    const result = await infer(event.data)
    self.postMessage(result, { transfer: [result.values.buffer] })
  } catch (error) {
    self.postMessage({ error: String(error) })
  }
}
