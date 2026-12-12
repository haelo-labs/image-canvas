// Isolated UI test fixture for cancellation, undo, redo and stale response handling.
// Run from tests/workflow.html only. No credentials, uploads or outbound requests.
import { surface } from '../src/document/composite.ts'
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
window.fetch = async (url, init) => {
  if (url !== '/api/canvas') throw new Error('Unexpected request in UI test')
  if (new Headers(init?.headers).get('X-Canvas-Status')) return Response.json({ configured: true })
  const request: RequestData = JSON.parse(String(init?.body))
  if (request.task === 'plan')
    return Response.json({
      text: JSON.stringify({ action: request.images.length ? 'layers' : 'image' }),
      assets: [],
    })
  if (request.task === 'layers') return Response.json({ assets: [plate, part], text: '["Ground","Disc"]' })
  if (request.task === 'transparent') {
    // Deliberately return after cancellation to check revision protection.
    await new Promise((resolve) => setTimeout(resolve, 3000))
    return Response.json({ assets: [edited], text: '' })
  }
  return Response.json({ assets: [full], text: '' })
}
await import('../src/main.tsx')
