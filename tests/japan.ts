// Manual paid integration test. No bundled photograph or embedded key. This
// page is served by Vite in development and excluded from production builds.
import { configured, localServer } from '../src/ai/client.ts'
import { makeEdit } from '../src/ai/edit.ts'
import { flatten, surface } from '../src/document/composite.ts'
import { importFile } from '../src/document/import.ts'
import type { ImageDocument, Rect } from '../src/document/model.ts'
import { analyze, renderSpatial } from '../src/spatial/render.ts'
import { chooseReview, reviewOutcome } from '../src/spatial/cache.ts'
import { createStudio, mountScene } from '../src/spatial/viewport.ts'
import { front } from '../src/spatial/support.ts'
import { meshBounds, proxy } from '../src/spatial/projection.ts'
import { frameBox, type Placements, type Reconstruction } from '../src/spatial/model.ts'

const run = document.querySelector<HTMLButtonElement>('#run')!
const stop = document.querySelector<HTMLButtonElement>('#stop')!
const skip = document.querySelector<HTMLButtonElement>('#skip')!
const log = (message: string) => {
  document.querySelector('pre')!.textContent += message + '\n'
}
const gallery = document.querySelector('section')!
const job = new AbortController()
const { signal } = job
stop.onclick = () => job.abort()

function show(title: string, c: HTMLCanvasElement, r: Rect = { x: 0, y: 0, width: 1, height: 1 }) {
  const part = document.createElement('figure')
  const label = document.createElement('figcaption')
  label.textContent = title
  const w = r.width * c.width,
    h = r.height * c.height
  const out = surface(600, Math.round((600 * h) / w))
  out.drawImage(c, r.x * c.width, r.y * c.height, w, h, 0, 0, 600, out.canvas.height)
  part.append(label, out.canvas)
  gallery.append(part)
}

function compose(model: Reconstruction) {
  const { objects, original } = model
  const largest = (kinds: string[]) =>
    objects.filter((s) => kinds.includes(s.kind)).sort((a, b) => b.box.height - a.box.height)[0]
  const building = largest(['pagoda', 'building'])
  const man = largest(['person', 'walking'])
  const seated = largest(['seated'])
  if (!building || !man || !seated)
    throw new Error('Review the missing building, traveler or seated visitor.')
  const axis = front(building.yaw)
  const entrance = proxy(building).anchors.entrance
  const pivot = { x: building.origin.x + (entrance?.x ?? 0), z: building.origin.z + (entrance?.z ?? 0) }
  const range = Math.hypot(pivot.x - original.eye.x, pivot.z - original.eye.z)
  const at = (d: number) => ({ x: pivot.x + d * axis.x, z: pivot.z + d * axis.z })
  const rise =
    (original.target.y - original.eye.y) /
    Math.hypot(original.target.x - original.eye.x, original.target.z - original.eye.z)
  const frame = {
    ...original,
    eye: { ...at(range), y: original.eye.y },
    target: { ...pivot, y: original.eye.y + range * rise },
  }
  const positions: Placements = objects.map((s) => s.origin)
  positions[objects.indexOf(seated)] = null
  // Use only the camera and fitted subject to match the launch composition.
  let distance = (man.height * frame.focal) / 0.356
  for (let i = 0; i < 6; i++) {
    const p = { ...at(range - distance), y: man.origin.y }
    const box = meshBounds(frame, model.aspect, man, p)
    if (!box) throw new Error('Traveler is out of frame.')
    positions[objects.indexOf(man)] = p
    if (i === 5) {
      log('Requested traveler box [top, left, bottom, right] / 1000  ' + frameBox(box).join(', '))
      return { positions, frame, box, man }
    }
    distance *= box.height / 0.356
  }
  throw new Error('No target composition.')
}

function cap(box: Rect) {
  return { ...box, y: Math.max(0, box.y - 0.04), height: box.height * 0.39 }
}

async function edit(doc: ImageDocument, prompt: string, select = false) {
  signal.throwIfAborted()
  const layer =
    select && doc.layers.length > 1
      ? doc.layers.find((l) => /\b(man|travell?er|tourist|person|visitor|guy)\b/i.test(l.name))
      : undefined
  const change = await makeEdit({
    doc,
    layer,
    options: { prompt, references: [] },
    signal,
    status: log,
    configured: true,
    confirmLayers: async (size, count) => log('Layer request ' + size + ' · ' + count),
  })
  log(change.label + ' · ' + change.doc.layers.map((l) => l.name).join(' / '))
  return change.doc
}

async function test() {
  const file = document.querySelector<HTMLInputElement>('input[type=file]')!.files?.[0]
  if (!file || !import.meta.env.DEV || !(await configured()) || !localServer())
    throw new Error('Choose a file and run the private development server.')
  const review = document.querySelector<HTMLInputElement>('#review')!.checked
  const doc = await importFile(file)
  const photo = flatten(doc)
  show('Original', photo)
  const [canvas, preview] = document.querySelectorAll<HTMLCanvasElement>('#views canvas')
  const renderer = createStudio(canvas)
  const prepare = async () => {
    chooseReview(doc, 'layout', review)
    log('Reading photo ' + doc.width + ' × ' + doc.height)
    const scene = await analyze(doc, photo, signal, log)
    log(
      scene.objects.length +
        ' objects · ' +
        scene.depthSource +
        ' · review ' +
        (reviewOutcome(scene) ?? 'off'),
    )
    log(
      scene.objects
        .map((s) => s.kind + ' ' + s.name + ' ' + Math.round((s.yaw * 180) / Math.PI) + '°')
        .join(' / '),
    )
    const { frame, positions, box, man } = compose(scene)
    log('Details ' + (man.observation?.details?.map((d) => d.text || d.name).join(', ') || 'none'))
    const view = mountScene(
      renderer,
      scene,
      preview,
      () => {},
      () => {},
      () => {},
    )
    try {
      view.setPositions(positions)
      view.setFraming(frame)
      const guides = view.guides(true)
      show('Fitted scene', guides.before!)
      show('New camera and placement', guides.after)
      show('Original head', photo, cap(man.box))
      return { frame, positions, box, guides, scene }
    } finally {
      view.destroy()
    }
  }
  const { frame, positions, box, guides, scene } = await prepare().finally(() => renderer.dispose())
  chooseReview(doc, 'render', review)
  const shot = await renderSpatial(doc, photo, scene, positions, guides, signal, frame, log)
  log(shot.label)
  let current = shot.doc
  function display(stage: string) {
    const c = flatten(current)
    show(stage, c)
    show(stage + ' · requested head region', c, cap(box))
  }
  display('Reframe')
  try {
    current = await edit(current, 'Separate into layers')
    display('Separated')
  } catch (e) {
    signal.throwIfAborted()
    log(String(e))
    skip.hidden = false
    await new Promise<void>((resolve, reject) => {
      skip.onclick = () => resolve()
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    skip.hidden = true
  }
  current = await edit(
    current,
    "Remove only the dark jacket hanging over the man's arm and put that hand into his trouser pocket.",
    true,
  )
  display('Pocket')
  current = await edit(current, 'Make it sunset.')
  display('Sunset')
  log('Flow complete. Compare the photos, details and framing to the previews.')
}

run.onclick = async () => {
  run.disabled = true
  stop.disabled = false
  try {
    await test()
  } catch (e) {
    log(String(e))
  } finally {
    stop.disabled = true
    skip.hidden = true
  }
}
