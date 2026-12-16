// Optional, offline-only provisioning. See docs/local-depth.md for pinned sources.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const model = process.argv[2] ?? join(root, '../photo-3d-engine-lab/models/browser/model.onnx')
const runtime = process.argv[3] ?? join(root, '../photo-3d-engine/node_modules/onnxruntime-web/dist')
const destination = join(root, 'public/spatial-depth/assets')
const hashes = {
  'ort.all.min.js': '4f8c9e2241c34eda8515cee38b62ed9eb052c054a1e531591074459c8bd8ff97',
  'ort-wasm-simd-threaded.jsep.mjs': '7838b4b2e77d6f1a739cd0de800e7f18a089328b365e6af4d416a88a94fd7fd3',
  'ort-wasm-simd-threaded.jsep.wasm': '5ab8361783822d02a57d1e97cf2514bceb451a628f2b29ae0d7b6e618201ff8f',
  'model.onnx': 'afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c',
}

// Verify the entire set before changing the local installation.
const files = new Map()
for (const [file, hash] of Object.entries(hashes)) {
  const source = file === 'model.onnx' ? model : join(runtime, file)
  const data = await readFile(source)
  if (createHash('sha256').update(data).digest('hex') !== hash)
    throw new Error(`Unexpected SHA-256 for ${source}. Check the versions in docs/local-depth.md.`)
  files.set(file, data)
}
await mkdir(destination, { recursive: true })
for (const [file, data] of files) await writeFile(join(destination, file), data)
console.log(`Verified and installed Depth Anything V2 Small and ONNX Runtime Web 1.31.1 in ${destination}`)
