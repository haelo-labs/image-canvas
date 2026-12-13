// Isolated UI test fixture for cancellation, undo, redo and stale response handling.
// Run from tests/workflow.html only. No credentials, uploads or outbound requests.
import { fixture, paintDepth } from './fixtures/spatial.ts'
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
const depth = surface(720, 540)
paintDepth(depth)
const map = await photo(depth.canvas)
const part = await photo(subject.canvas)
const update = surface(240, 240)
update.fillStyle = '#5845b0'
update.beginPath()
update.arc(120, 120, 120, 0, Math.PI * 2)
update.fill()
const edited = await photo(update.canvas)
const byok = new URLSearchParams(location.search).has('byok')
const drop = document.createElement('button')
drop.textContent = 'Simulate file drop'
drop.style.cssText = 'position:fixed;left:8px;bottom:2px;z-index:10;font:12px monospace'
drop.onclick = () => {
  const dt = new DataTransfer()
  dt.items.add(new File([bytes(full.data)], 'test-photo.png', {type:'image/png'}))
  for (const type of ['dragenter', 'dragover', 'drop']) {
    document.querySelector('main')!.dispatchEvent(new DragEvent(type, {bubbles:true,cancelable:true,dataTransfer:dt}))
  }
}
document.body.appendChild(drop)
let calls = 0
let failOnce = new URLSearchParams(location.search).has('hold')
window.fetch = async (url, init) => {
  if (byok && typeof url === 'string' && url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/')) {
    if (new Headers(init?.headers).get('x-goog-api-key') !== 'simulated-key-for-ui-checks')
      return Response.json({error:{message:'API_KEY_INVALID'}}, {status:400})
    if (init?.method === 'GET') return Response.json({name:'models/' + url.split('/').at(-1)})
    const request = JSON.parse(String(init?.body))
    const plan = url.includes('gemini-4-neon')
    const layers = request.contents[0].parts.some((p: {text?:string}) => p.text?.includes('Decompose the first image'))
    const parts = plan ? [{text:'{"action":"image"}'}] :
      layers ? [{inlineData:plate},{inlineData:part},{text:'["Ground","Disc"]'}] : [{inlineData:full}]
    document.querySelector('aside')!.textContent = 'TEST ONLY · simulated Google responses · ' + ++calls + ' calls'
    return Response.json({candidates:[{finishReason:'STOP', content:{parts}}]})
  }
  if (url !== '/api/canvas') throw new Error('Unexpected request in UI test')
  if (new Headers(init?.headers).get('X-Canvas-Status')) return Response.json({ configured: !byok })
  const request: RequestData = JSON.parse(String(init?.body))
  document.querySelector('aside')!.textContent = 'TEST ONLY · simulated responses · ' + ++calls + ' calls'
  if (request.task === 'scene') {
    return Response.json({ text:JSON.stringify(fixture), assets:[map] })
  }
  if (request.task === 'spatialPlan') {
    if (request.images.length !== 3) throw new Error('Missing before or after view')
    const scene = JSON.parse(request.prompt.split('\n').at(-1)!)
    const edits = scene.objects.flatMap(({ id, action, name }: { id:number; action:string; name:string }) =>
      action === 'keep' ? [] : [{ id, action, subject: name, destination: action === 'move' ? 'near the steps' : '' }])
    const camera = scene.camera.changed ? 'Retake the scene from the new viewpoint.' : ''
    return Response.json({ text: JSON.stringify({ camera, edits }), assets: [] })
  }
  const lighting = request.task === 'image' && request.prompt.startsWith('Relight the entire scene')
  if (request.task === 'mask' || lighting) {
    const painted = request.images.length === 2 && request.prompt.includes('Edit only the marked area')
    if (lighting && (request.images.length !== 2 || request.size !== '1K')) throw new Error('Missing lighting guide')
    if (!lighting && !painted && (request.images.length !== 3 || !/(Move|Remove) /.test(request.prompt)))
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
  if (request.task === 'reframe') {
    const spatial = request.prompt.includes('Match the camera angle')
    if (request.images.length !== (spatial ? 2 : 1) || request.prompt.includes('{')) throw new Error('Missing camera')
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
