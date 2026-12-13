// Isolated UI test fixture for cancellation, undo, redo and stale response handling.
// Run from tests/workflow.html only. No credentials, uploads or outbound requests.
import { fixture, paintDepth } from './fixtures/spatial.ts'
import { surface } from '../src/document/composite.ts'
import { bytes, decode, dimensions, draw } from '../src/document/raster.ts'
import { photo } from '../src/ai/client.ts'
import type { Photo, RequestData } from '../src/ai/protocol.ts'
import sampleZip from '../src/assets/last-light.zip?url'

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
if (new URLSearchParams(location.search).has('no-storage')) {
  Object.defineProperty(window, 'sessionStorage', {
    get() { throw new DOMException('Storage blocked in this fixture', 'SecurityError') },
  })
  const guard = document.createElement('button')
  guard.textContent = 'Check refresh warning'
  guard.style.cssText = 'position:fixed;right:8px;bottom:2px;z-index:10;font:12px monospace'
  guard.onclick = () => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    guard.textContent = event.defaultPrevented ? 'Warning active' : 'No warning'
  }
  document.body.appendChild(guard)
}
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

// Only the registered base, mask and layout share the same dimensions.
// The optional projection and appearance crops have independent resolutions.
function checkReferences(request: RequestData, fixed: number) {
  const count = Number(request.prompt.match(/The last (\d+) inputs are appearance crops only/)?.[1] ?? 0)
  const projection = request.task === 'reframe' && request.prompt.includes('Image 3 is a partial projection')
  const firstCrop = fixed + Number(projection)
  if (count > 4 || request.images.length !== firstCrop + count) throw new Error('Missing layout or appearance reference')
  for (const [i, image] of request.images.slice(fixed).entries()) {
    const { width, height } = dimensions(bytes(image.data))
    if (Math.max(width, height) > 800 || (i + fixed >= firstCrop && image.mimeType !== 'image/png'))
      throw new Error('Unexpected detail reference')
  }
}

async function sunset(image: Photo) {
  const bitmap = await decode(new Blob([bytes(image.data)], { type: image.mimeType }))
  const ctx = draw(bitmap, bitmap)
  bitmap.close()
  ctx.globalCompositeOperation = 'source-atop'
  ctx.fillStyle = 'rgba(255,111,12,0.28)'
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  try { return await photo(ctx.canvas) }
  finally { ctx.canvas.width = 0 }
}

const localFetch = window.fetch.bind(window)
window.fetch = async (url, init) => {
  if (url === sampleZip) return localFetch(sampleZip)
  if (byok && typeof url === 'string' && url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/')) {
    if (new Headers(init?.headers).get('x-goog-api-key') !== 'simulated-key-for-ui-checks')
      return Response.json({error:{message:'API_KEY_INVALID'}}, {status:400})
    if (init?.method === 'GET') return Response.json({name:'models/' + url.split('/').at(-1)})
    const request = JSON.parse(String(init?.body))
    const plan = url.includes('gemini-4-neon')
    const inputs: { text?: string; inlineData?: Photo }[] = request.contents[0].parts
    const layers = inputs.some(p => p.text?.includes('Decompose the first image'))
    const relight = inputs.some(p => p.text?.startsWith('Relight the entire scene'))
    const images = inputs.flatMap(p => p.inlineData ?? [])
    if (relight && images.length !== 2) throw new Error('Missing lighting guide')
    const parts = plan ? [{text:'{"action":"image"}'}] :
      relight ? [{inlineData:await sunset(images[0])}] :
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
  if (request.task === 'layoutReview' || request.task === 'renderReview') {
    const layout = request.task === 'layoutReview'
    const extra = request.images.length - (layout ? 2 : 3)
    if (extra < 0 || (layout ? extra > 3 : extra > 4 || extra % 2 !== 0))
      throw new Error('Missing original, proof or result')
    return Response.json({ text: layout ? '{"corrections":[]}' : '{"issues":[]}', assets: [] })
  }
  if (request.task === 'spatialPlan') {
    if (request.images.length !== 3) throw new Error('Missing before or after view')
    const scene = JSON.parse(request.prompt.split('\n').at(-1)!)
    const edits = scene.objects.flatMap(({ id, action, name }: { id:number; action:string; name:string }) =>
      action === 'keep' ? [] : [{ id, action, subject: name, destination: action === 'move' ? 'near the steps' : '' }])
    const camera = scene.camera.changed ? 'Retake the scene from the new viewpoint.' : ''
    const omit = new URLSearchParams(location.search).has('incomplete')
    return Response.json({ text: JSON.stringify({ camera, edits: omit ? edits.slice(1) : edits }), assets: [] })
  }
  const lighting = request.task === 'image' && request.prompt.startsWith('Relight the entire scene')
  if (request.task === 'mask' || lighting) {
    const painted = request.prompt.includes('Edit only the marked area')
    const retouch = request.prompt.includes('white mask in this registered crop')
    if (lighting && (request.images.length !== 2 || request.size !== '1K')) throw new Error('Missing lighting guide')
    if (painted && request.images.length < 2) throw new Error('Missing paint mask')
    if (retouch && request.images.length < 3) throw new Error('Missing context for local retouch')
    if (!lighting && !painted && !retouch) {
      checkReferences(request, 3)
      if (!/(Move|Remove|Leave) /.test(request.prompt)) throw new Error('Missing placement guide')
    }
    const { width, height } = dimensions(bytes(request.images[0].data))
    if (retouch && (width % 32 || height % 32)) throw new Error('Unaligned detail crop')
    if (request.images.slice(0, lighting || painted || retouch ? 2 : 3).some(image => {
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
    if (spatial) checkReferences(request, 2)
    if (!request.images.length || request.prompt.includes('{')) throw new Error('Missing camera')
    return Response.json({ assets: [plate], text: '' })
  }
  if (request.task === 'plan') {
    const prompt = request.prompt.split('\nUser request: ').at(-1)!
    const plan = !request.images.length ? { action: 'image' }
      : /sunset|golden hour|lighting only/i.test(prompt) ? { action: 'edit', target: 'scene', lightingOnly: true }
      : /jacket|retouch/i.test(prompt) ? { action: 'edit', localBox: [333,250,778,584] }
      : { action: 'layers', separationOnly: true }
    return Response.json({ text: JSON.stringify(plan), assets: [] })
  }
  if (request.prompt.includes('Change only illumination') && ['image','layers','transparent'].includes(request.task)) {
    const inputs = request.task === 'layers' ? request.images.slice(1) : request.images.slice(0, 1)
    return Response.json({ assets: await Promise.all(inputs.map(sunset)), text: '' })
  }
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
