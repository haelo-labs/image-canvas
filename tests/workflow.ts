// Isolated UI test fixture for cancellation, undo, redo and stale response handling.
// Run from tests/workflow.html only. No credentials, uploads or outbound requests.
import { surface } from '../src/document/composite.ts'
import { bytes, dimensions } from '../src/document/raster.ts'
import { photo } from '../src/ai/client.ts'
import type { RequestData } from '../src/ai/protocol.ts'

const scene = surface(720, 540)
const subject = surface(720, 540)
scene.fillStyle = '#d1d1c5'
scene.fillRect(0, 0, 720, 540)
subject.fillStyle = '#1e4f49'
subject.beginPath()
subject.arc(300, 300, 120, 0, Math.PI * 2)
subject.fill()
const plate = await photo(scene.canvas)
scene.drawImage(subject.canvas, 0, 0)
const full = await photo(scene.canvas)
const part = await photo(subject.canvas)
const update = surface(240, 240)
update.fillStyle = '#5845b0'
update.beginPath()
update.arc(120, 120, 120, 0, Math.PI * 2)
update.fill()
const edited = await photo(update.canvas)
let calls = 0
let failOnce = new URLSearchParams(location.search).has('hold')
// Keep this fixture offline, including the optional depth weights.
class DepthWorker {
  onmessage?: (event: MessageEvent) => void
  postMessage({ width, height }: ImageData) {
    const values = Float32Array.from({ length: width * height }, (_, i) => {
      const x = (i % width) / width, y = Math.floor(i / width) / height
      return Math.hypot(x * 720 - 300, y * 540 - 300) < 120 ? 1 : y * 0.3
    })
    queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data: { width, height, values } })))
  }
  terminate() { this.onmessage = undefined }
}
Object.defineProperty(window, 'Worker', { value: DepthWorker })
window.fetch = async (url, init) => {
  if (url !== '/api/canvas') throw new Error('Unexpected request in UI test')
  if (new Headers(init?.headers).get('X-Canvas-Status')) return Response.json({ configured: true })
  const request: RequestData = JSON.parse(String(init?.body))
  document.querySelector('aside')!.textContent = 'TEST ONLY · simulated responses · ' + ++calls + ' calls'
  if (request.task === 'scene') {
    const { fixture } = await import('./fixtures/spatial.ts')
    return Response.json({ text:JSON.stringify(fixture), assets:[] })
  }
  if (request.task === 'mask') {
    const painted = request.images.length === 2 && request.prompt.includes('Edit only the marked area')
    const reframe = request.prompt.startsWith('Complete the first photo')
    if (!painted && (request.images.length !== 3 || (!reframe && !/"action":"(move|remove)"/.test(request.prompt))))
      throw new Error('Missing placement guide')
    const { width, height } = dimensions(bytes(request.images[0].data))
    if (request.images.some(image => {
      const size = dimensions(bytes(image.data))
      return size.width !== width || size.height !== height
    })) throw new Error('Mismatched request frames')
    const frame = surface(width, height)
    frame.fillStyle = '#5845b0'
    frame.fillRect(0, 0, width, height)
    return Response.json({ assets: [await photo(frame.canvas)], text: '' })
  }
  if (request.task === 'image' && /Take a new photo|reframe/i.test(request.prompt)) {
    if (request.images.length !== 1 || request.prompt.includes('{')) throw new Error('Missing camera')
    return Response.json({ assets: [plate], text: '' })
  }
  if (request.task === 'plan')
    return Response.json({
      text: JSON.stringify({ action: request.images.length ? 'layers' : 'image' }),
      assets: [],
    })
  if (request.task === 'layers') {
    // ?hold simulates a local failure after the model produced valid layers.
    const flat = document.querySelector<HTMLCanvasElement>('canvas.flat')
    if (failOnce && flat) {
      failOnce = false
      const replace = flat.replaceWith
      flat.replaceWith = () => {
        flat.replaceWith = replace
        throw new Error('Simulated display failure.')
      }
    }
    return Response.json({ assets: [plate, part], text: '["Ground","Disc"]' })
  }
  if (request.task === 'transparent') {
    // Deliberately return after cancellation to check revision protection.
    await new Promise((resolve) => setTimeout(resolve, 3000))
    return Response.json({ assets: [edited], text: '' })
  }
  return Response.json({ assets: [full], text: '' })
}
await import('../src/main.tsx')
