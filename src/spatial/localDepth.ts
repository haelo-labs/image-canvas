/** Relative inverse depth from the original photo. Larger values are nearer.
 * The scale and offset are unknown, even between two frames of the same scene. */
export interface LocalDepth {
  width: number
  height: number
  inverse: Float32Array
  backend: 'WebGPU' | 'WebAssembly'
}

type Reply = LocalDepth | { stage: string } | { error: string }

export async function estimateLocalDepth(
  blob: Blob,
  signal: AbortSignal,
  progress: (stage: string) => void,
): Promise<LocalDepth> {
  signal.throwIfAborted()
  if (typeof Worker === 'undefined' || !/^https?:$/.test(location.protocol))
    throw new Error('Local depth requires a browser worker and a web server.')

  const url = new URL(`${import.meta.env.BASE_URL}spatial-depth/worker.js`, location.href)
  if (url.origin !== location.origin) throw new Error('Local depth requires same-origin assets.')
  const stop = AbortSignal.any([signal, AbortSignal.timeout(180_000)])
  const worker = new Worker(url, { name: 'Image Canvas depth' })
  let abort: (() => void) | undefined
  try {
    return await new Promise<LocalDepth>((resolve, reject) => {
      abort = () => reject(stop.reason)
      stop.addEventListener('abort', abort, { once: true })
      worker.onerror = (event) => {
        event.preventDefault()
        reject(new Error('Local depth worker unavailable.'))
      }
      worker.onmessageerror = () => reject(new Error('Cannot read local depth.'))
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        if ('error' in data) reject(new Error(data.error))
        else if ('stage' in data) progress(data.stage)
        else resolve(data)
      }
      worker.postMessage(blob)
    })
  } finally {
    if (abort) stop.removeEventListener('abort', abort)
    // Drop the model, session and all in-flight inference on close or cancel.
    worker.terminate()
  }
}
