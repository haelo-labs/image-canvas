// Dev-server-only harness. The fixture transport is confined to this test page.
import { bytes, decode, dimensions } from '../src/document/raster.ts'
import { promptAspect } from '../src/ui/RenderStage.tsx'
import { artwork, readLighting } from '../src/document/lighting.ts'
import { makeEdit, type Job } from '../src/ai/edit.ts'
import { prepareRelight, relight } from '../src/ai/relight.ts'
import { configured, generate, photo } from '../src/ai/client.ts'
import { flatten, layerMask, surface } from '../src/document/composite.ts'
import { archive, svgExport } from '../src/document/export.ts'
import { dispose, importFile } from '../src/document/import.ts'
import { createRenderer, prepare } from '../src/canvas/renderer.ts'
import { initialCamera } from '../src/canvas/camera.ts'
import { analyze, renderSpatial, retainedBackground } from '../src/spatial/render.ts'
import { SpatialPlanMismatch } from '../src/spatial/instructions.ts'
import { editRegion, matchLayers } from '../src/spatial/silhouette.ts'
import { fitScene } from '../src/spatial/fit.ts'
import { frameBox, projectBox, reconstruct, shotProjection } from '../src/spatial/model.ts'
import { fixture, paintDepth } from './fixtures/spatial.ts'
import { openPhoto } from '../src/document/photo.ts'
import { setLayerPosition } from '../src/document/model.ts'
import { createRecovery } from '../src/document/recovery.ts'
import { decodeWorkspace, encodeWorkspace, type Workspace } from '../src/document/snapshot.ts'
import { changeText, openSVG, sanitizeSVG, textStyle } from '../src/document/svg.ts'
import type { RequestData, Result } from '../src/ai/protocol.ts'

const log = (s: string) => (document.querySelector('#log')!.textContent += s + '\n')
function check(value: unknown, label: string) {
  if (!value) throw new Error(label)
  log('PASS  ' + label)
}
function pixels(c: HTMLCanvasElement) {
  return c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
}
function same(a: HTMLCanvasElement, b: HTMLCanvasElement) {
  const x = pixels(a),
    y = pixels(b)
  return x.length === y.length && x.every((v, i) => y[i] === v)
}

// Project a distant landmark while orbiting around a foreground person.
function landmarkTest() {
  const scene = surface(800, 600)
  scene.fillStyle = '#426798'
  scene.fillRect(0, 0, 800, 600)
  scene.fillStyle = '#f0ce10'
  scene.fillRect(152, 102, 216, 312)
  scene.fillStyle = '#dc204e'
  scene.fillRect(368, 219, 72, 315)
  const model = reconstruct(
    JSON.stringify({
      ...fixture,
      objects: [
        { ...fixture.objects[0], kind: 'person', box: [365, 460, 890, 550], depthCm: 349, yaw: 0 },
        { ...fixture.objects[2], kind: 'custom', box: [170, 190, 690, 460], depthCm: 720, yaw: 0 },
      ],
    }),
    scene.canvas,
  )
  const origins = model.objects.map((s) => s.origin)
  const orbit = (degrees: number) => {
    const yaw = degrees * Math.PI / 180
    const radius = -origins[0].z
    return {
      ...model.original,
      target: { x: 0, y: 0, z: -radius },
      eye: { x: radius * Math.sin(yaw), y: 0, z: radius * (Math.cos(yaw) - 1) },
    }
  }
  const center = (degrees: number) => shotProjection(orbit(degrees), model.aspect).project(origins[1])!.x
  check(
    center(-32) < 0.24 && center(32) > 0.43,
    'left and right camera orbits move a background landmark in opposite directions',
  )
  const sameView = surface(800, 600)
  sameView.drawImage(scene.canvas, 0, 0)
  sameView.fillStyle = 'black'
  sameView.fillRect(369, 220, 70, 310)
  const view = {model, positions: origins, frame: orbit(35)}
  check(
    retainedBackground(scene.canvas, sameView.canvas, view) &&
      !retainedBackground(scene.canvas, sameView.canvas, {...view, frame: model.original}) &&
      retainedBackground(scene.canvas, scene.canvas),
    'a copied background with just the person changed is flagged for a camera move',
  )
}

// Opt in to the full-size renderer allocation with ?large.
async function checkCameraImport() {
  const width = 5712, height = 4284
  const ctx = surface(width, height)
  ctx.fillStyle = '#339966'
  ctx.fillRect(0, 0, width, height)
  const jpeg = await new Promise<Blob | null>(resolve => ctx.canvas.toBlob(resolve, 'image/jpeg'))
  ctx.canvas.width = 0
  if (!jpeg || jpeg.type !== 'image/jpeg') throw new Error('Could not encode the test JPEG.')
  const doc = await importFile(new File([jpeg], 'camera.jpeg', { type: jpeg.type }))
  try {
    const { flat, textures } = prepare(doc)
    check(
      flat.width === width && flat.height === height && textures[0].alpha.length === width * height &&
        flat.getContext('2d')!.getImageData(width - 1, height - 1, 1, 1).data[1] > 140,
      '5712 × 4284 JPEG opens and renders at full resolution',
    )
    flat.width = 0
    textures.forEach(t => { t.canvas.width = 0 })
  } finally {
    dispose(doc)
  }
  const ref = await openPhoto(new File([jpeg], 'reference.jpeg'), 1280)
  check(ref.image.width === 1280 && ref.image.height === 960, 'large reference decodes straight to its target')
  ref.image.close()
  // EXIF orientation 6 rotates the encoded landscape frame into a portrait.
  const exif = Uint8Array.of(
    255, 225, 0, 34, 69, 120, 105, 102, 0, 0, 73, 73, 42, 0, 8, 0, 0, 0,
    1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0,
  )
  const portrait = new File([jpeg.slice(0, 2), exif, jpeg.slice(2)], 'portrait.jpg', { type: jpeg.type })
  const rotated = await importFile(portrait, 1280)
  check(rotated.width === 960 && rotated.height === 1280 && rotated.original?.height === width,
    'working copy respects EXIF orientation')
  dispose(rotated)
  const panorama = surface(16384, 128)
  panorama.fillStyle = '#0088ff'
  panorama.fillRect(8192, 0, 8192, 128)
  const png = await new Promise<Blob | null>(resolve => panorama.canvas.toBlob(resolve))
  panorama.canvas.width = 0
  if (!png) throw new Error('Could not encode the panorama.')
  const file = new File([png], 'panorama.png', { type: 'image/png' })
  const copy = await importFile(file)
  try {
    check(copy.original?.file === file && copy.original.width === 16384 && copy.original.height === 128 &&
      copy.width === 8192 && copy.height === 64, 'panorama fits the canvas and retains the original file')
    const preview = flatten(copy).getContext('2d')!
    check(preview.getImageData(100, 25, 1, 1).data[3] === 0 &&
      preview.getImageData(8000, 25, 1, 1).data[2] > 240, 'working copy preserves transparency and both edges')
    preview.canvas.width = 0
  } finally {
    dispose(copy)
  }
}

async function recoveryChecks(work: Workspace) {
  const slot = 'image-canvas-test-' + crypto.randomUUID()
  const first = createRecovery(slot)
  const second = createRecovery(slot)
  const capture = (canvas: Workspace) => first.save(attach => encodeWorkspace(canvas, attach), true)
  try {
    await capture(work)
    const raw = sessionStorage.getItem(slot)!
    check(!raw.includes(work.draft.prompt) && Object.keys(JSON.parse(raw)).sort().join() === 'id,pending,reconnect,secret',
      'the tab handle contains only a random project identifier and secret plus two flags')
    const duplicated = slot + '-duplicate'
    sessionStorage.setItem(duplicated, raw)
    check(!await createRecovery(duplicated).restore(decodeWorkspace, false) && !sessionStorage.getItem(duplicated),
      'a newly opened tab ignores a copied handle and leaves the original intact')
    const saved = await second.restore(decodeWorkspace)
    if (!saved) throw new Error('Missing saved project')
    const { document, history, draft, mark, brush } = saved.result
    check(saved.reconnect && !saved.pending && same(flatten(work.document), flatten(document)) &&
      history.original.layers[0].image === document.layers[0].image &&
      history.future.length === 1 && history.past.length === 1 && history.selected === work.history.selected &&
      history.camera.zoom === 2 && textStyle(document.layers[3])?.content === 'Summer',
      'encrypted recovery preserves SVG, placements, original, undo, redo, shared artwork and selection')
    check(mark && same(mark.canvas, work.mark!.canvas) && brush.erase && brush.radius === 27 &&
      draft.prompt === work.draft.prompt && draft.refs[0].data === work.draft.refs[0].data,
      'brush marks, tool settings, references and draft text survive recovery')
    const broken = second.save(attach => {
      attach({}, async () => { throw new Error('Failed to encode') })
      return ''
    }, false)
    await broken.catch(() => {})
    const previous = await createRecovery(slot).restore(decodeWorkspace)
    check(previous?.pending && !previous.reconnect && previous.result.draft.prompt === draft.prompt,
      'a failed write keeps the last committed snapshot and signals that it is stale')
    let clearing: Promise<void> | undefined
    await second.save(attach => {
      attach({}, async () => {
        clearing = second.clear()
        return new Blob(['late image'])
      })
      return 'in flight'
    }, false)
    await clearing
    check(!sessionStorage.getItem(slot) && !await createRecovery(slot).restore(decodeWorkspace),
      'reset revokes recovery even while an image is being encoded')
    sessionStorage.setItem(slot, raw)
    let removed = false
    try { await createRecovery(slot).restore(decodeWorkspace) } catch { removed = true }
    check(removed, 'reset removes the stored snapshot as well as its tab handle')
    for (const project of [saved.result, previous?.result]) {
      if (!project) continue
      for (const d of [project.document, project.history.original, ...project.history.past, ...project.history.future])
        dispose(d)
    }
  } finally { await first.clear() }
}

async function run() {
  if (new URLSearchParams(location.search).has('large')) await checkCameraImport()
  const status = await fetch('/api/canvas', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Canvas-Status': '1' },
    body: '{}',
  })
  const result = await status.json()
  check(
    status.ok && Object.keys(result).length === 1 && typeof result.configured === 'boolean',
    'proxy returns configuration state without credentials',
  )
  const poster = await (await fetch('./fixtures/poster.svg')).text()
  const unsafe = await (await fetch('./fixtures/unsafe.svg')).text()
  for (const [i, s] of [
    unsafe,
    '<svg><image href="https://invalid.invalid/"/></svg>',
    '<svg><rect style="fill:url(https://invalid.invalid/)"/></svg>',
    '<svg><g onclick="alert(1)"/></svg>',
    '<!DOCTYPE svg><svg/>',
    '<svg><foreignObject/></svg>',
  ].entries()) {
    let rejected = false
    try {
      sanitizeSVG(s)
    } catch {
      rejected = true
    }
    check(rejected, 'reject unsafe SVG ' + i)
  }
  const doc = await openSVG(poster, 'Poster')
  const title = await changeText(doc.layers[3], { content: 'Summer', font: 'Arial', color: '#440022' })
  const edited = setLayerPosition({ ...doc, layers: doc.layers.map((l, i) => (i === 3 ? title : l)) }, title.id, {
    x: 135,
    width: 260,
  })
  const restored = await importFile(new File([await archive(edited)], 'poster.zip'))
  check(
    textStyle(restored.layers[3])?.content === 'Summer' && textStyle(restored.layers[3])?.color === '#440022',
    'ZIP retains editable text',
  )
  check(same(flatten(restored), flatten(edited)), 'ZIP restores exact composite after resize')
  const graphic = await openSVG(await (await svgExport(edited)).text(), 'Reopened')
  check(
    graphic.layers.length === 5 && textStyle(graphic.layers[3])?.content === 'Summer',
    'SVG reopens with live text and independent elements',
  )
  check(Math.abs(graphic.layers[3].x - 135) <= 1, 'SVG preserves edited placement')
  const bg = surface(512, 512),
    fg = surface(512, 512)
  bg.fillStyle = '#9b7a3d'
  bg.fillRect(0, 0, 512, 512)
  fg.fillStyle = '#0c176d'
  fg.fillRect(90, 120, 70, 100)
  fg.clearRect(90, 120, 20, 20)
  const background = await photo(bg.canvas),
    object = await photo(fg.canvas)
  const mask = surface(edited.width, edited.height)
  mask.fillRect(10, 20, 45, 50)
  await recoveryChecks({
    document: edited, generated: false, edited: true, blank: false,
    history: { original: doc, past: [doc], future: [edited], selected: title.id, camera: { ...initialCamera(), zoom: 2 } },
    draft: { prompt: 'A new poster', refs: [object] },
    mark: { kind: 'strict', canvas: mask.canvas }, brush: { radius: 27, erase: true },
  })
  const requests: RequestData[] = []
  function references(request: RequestData, fixed: number) {
    const projection = request.task === 'reframe' && request.prompt.includes('Image 3 is a partial projection')
    const crops = Number(request.prompt.match(/The last (\d+) inputs are appearance crops only/)?.[1])
    return crops >= 1 && crops <= 4 && request.images.length === fixed + Number(projection) + crops &&
      request.images.slice(-crops).every(crop => crop.mimeType === 'image/png')
  }
  const fixtures: Result[] = []
  const original = window.fetch
  window.fetch = async (url, init) => {
    if (url !== '/api/canvas') throw new Error('Unexpected request')
    if (new Headers(init?.headers).get('X-Canvas-Status')) return Response.json({ configured: true })
    requests.push(JSON.parse(String(init?.body)))
    const response = fixtures.shift()
    if (!response) throw new Error('No matching fixture')
    if (requests.at(-1)?.task === 'layers') {
      const form = new FormData()
      form.set('text', response.text)
      for (const asset of response.assets)
        form.append('layer', new Blob([bytes(asset.data)], { type: asset.mimeType }), 'layer')
      return new Response(form)
    }
    return Response.json(response)
  }
  try {
    await configured()
    const job: Job = {
      options: { prompt: 'Create a square print', references: [object] },
      configured: true,
      status: () => {},
      signal: new AbortController().signal,
    }
    fixtures.push({ assets: [], text: '{"action":"image","ratio":"1:1"}' }, { assets: [background], text: '' })
    const initial = (await makeEdit(job)).doc
    check(
      requests[0].images.length === 1 && requests[1].ratio === '1:1' && initial.layers.length === 1,
      'new document from reference and image response',
    )
    const flat = surface(512, 512)
    flat.drawImage(bg.canvas, 0, 0)
    flat.drawImage(fg.canvas, 0, 0)
    const source = { ...initial, layers: [{ ...initial.layers[0], image: await createImageBitmap(flat.canvas) }] }
    const calls = requests.length
    const offers: [string, Partial<Job>][] = [
      ['generate an image', {}],
      ['edit this image', { doc: source }],
      ['edit this layer', { doc: source, layer: source.layers[0] }],
      ['reframe the photo', { doc: source, options: { prompt: 'Reframe the photo from the left edge.', references: [] } }],
      ['edit the painted area', { doc: source, options: { ...job.options, mark: { kind: 'strict', canvas: fg.canvas } } }],
      ['layers', { doc: source, options: { prompt: 'separate into layers', references: [] } }],
      ['layers', { doc: source, options: { ...job.options, mark: { kind: 'isolate', canvas: fg.canvas } } }],
    ]
    for (const [expected, changes] of offers) {
      const declined = new Error('Declined')
      let offer = ''
      try {
        await makeEdit({
          ...job, ...changes, configured: false,
          confirmPrompt: async (action, detail) => { if (detail.includes('$')) offer = action; throw declined },
          confirmLayers: async (size, count) => { if (size && count > 0) offer = 'layers'; throw declined },
        })
      } catch (error) {
        if (error !== declined) throw error
      }
      check(offer === expected && requests.length === calls,
        'disconnected prompt waits for the correct price before any request — ' + (changes.options?.mark?.kind ?? expected))
    }
    fixtures.push({ text:JSON.stringify(fixture),assets:[] })
    const scene = await analyze(source,flat.canvas,job.signal)
    const cached = await analyze(source,flat.canvas,job.signal)
    check(scene === cached && requests.length===calls+1 && requests.at(-1)?.task==='scene',
      'flat picture builds a 3D scene once per unchanged document')
    check(scene.depthSource === 'layout' && scene.objects.every((o, i) => o.origin.z === -fixture.objects[i].depthCm / 100),
      'missing depth image preserves the supplied layout')
    const positions = scene.objects.map(s=>s.origin)
    let unchanged = false
    try { await renderSpatial(source,flat.canvas,scene,positions,{after:bg.canvas},job.signal) }
    catch { unchanged=true }
    check(unchanged && requests.length===calls+1,'unchanged placement never submits an image request')
    {
      const orb = { name:'Orb', kind:'sphere', box:[200,200,800,800], depthCm:600, thickness:100 }
      const shield = { ...orb, name:'Foreground', box:[350,350,650,650], depthCm:250 }
      const layout = (objects: typeof orb[]) =>
        fitScene(reconstruct(JSON.stringify({ horizon:500, focal:1000, objects }), source))
      const overlapping = layout([orb, shield])
      const marks = editRegion(source, overlapping, [null, overlapping.objects[1].origin])
      const alpha = (x:number,y:number) => marks.getContext('2d')!.getImageData(x,y,1,1).data[3]
      check(alpha(256,256) === 0 && alpha(256,130) === 255 && !alpha(115,115),
        'silhouette mask leaves a stationary foreground subject and unrelated box corners untouched')
      const hidden = layout([orb, {...shield,box:[100,100,900,900]}])
      let blocked = false
      try {
        await renderSpatial(source,flat.canvas,hidden,[null,hidden.objects[1].origin],{after:bg.canvas},job.signal)
      } catch (e) { blocked = e instanceof Error && e.message.includes('hidden') }
      check(blocked && requests.length===calls+1,'a fully hidden removal is caught before any paid request')
      const plate = surface(512,512)
      plate.beginPath()
      plate.arc(265,256,154,0,Math.PI*2)
      plate.fill()
      const image = await createImageBitmap(plate.canvas)
      const layers = [...source.layers,{...source.layers[0],id:'object',image}]
      const single = layout([orb])
      const matched = matchLayers({...source,layers},single)
      check(matched.silhouettes && matched.objects[0].origin.x > single.objects[0].origin.x &&
        matched.objects[0].box === single.objects[0].box && !matchLayers({...source,layers},hidden).silhouettes,
        'isolated layer alpha refines a matching silhouette and rejects an ambiguous occluded match')
      image.close()
    }
    const changed = surface(512,512)
    changed.fillStyle='#ff0000'
    changed.fillRect(0,0,512,512)
    positions[0]={ ...positions[0],x:0 }
    const walker = { id:1, action:'move', subject:'the man in white', destination:'to the center of the courtyard' }
    const seated = { id:2, action:'remove', subject:'the seated visitor', destination:'' }
    const camera = 'Retake the photo looking toward the entrance, showing the right wall.'
    const plan = (camera:string,edits:typeof walker[]) => ({text:JSON.stringify({camera,edits}), assets:[]})
    fixtures.push(plan('',[walker]),{text:'', assets:[await photo(changed.canvas)]})
    const rendered = await renderSpatial(source,flat.canvas,scene,positions,{before:fg.canvas,after:bg.canvas},job.signal)
    const change = requests.at(-1)!
    check(requests.length===calls+3 && requests.at(-2)?.task==='spatialPlan' && change.task==='mask' && references(change,3) &&
      change.images[1].mimeType==='image/png' && change.prompt.includes(walker.subject) && change.prompt.includes(walker.destination) &&
      change.prompt.includes('positions, scale, depth and occlusion'),
      'one masked image request includes the locked camera guide and moved subject')
    const composite=flatten(rendered.doc).getContext('2d')!
    const pixel=(x:number,y:number)=>composite.getImageData(x,y,1,1).data[0]
    check(rendered.doc.layers.length===1 && rendered.doc.layers[0].id===source.layers[0].id &&
      same(flatten(source),flat.canvas) && pixel(340,350)===255 && pixel(256,350)===255 &&
      pixel(20,20)===0x9b && pixel(118,151)===0x0c,'both footprints update while the original and unrelated pixels survive')
    dispose(rendered.doc)
    fixtures.push({ text: '', assets: [await photo(changed.canvas)] })
    const deletion = await renderSpatial(source, flat.canvas, scene,
      scene.objects.map((s,i) => i === 0 ? null : s.origin), {after:bg.canvas}, job.signal)
    const repaired = flatten(deletion.doc).getContext('2d')!
    check(deletion.doc.layers.length === 1 && deletion.doc.layers[0].id === source.layers[0].id &&
      repaired.getImageData(340,350,1,1).data[0] === 255 && repaired.getImageData(20,20,1,1).data[0] === 0x9b &&
      same(flatten(source),flat.canvas), 'spatial removal keeps one layer and preserves the original for Undo')
    dispose(deletion.doc)
    const frame = { eye: { x: 1, y: 0, z: 0 }, target: { x: 0, y: 0, z: -5 }, horizon: 0.5, focal: 1.2 }
    fixtures.push(plan(camera,[]),{ text: '', assets: [await photo(changed.canvas)] })
    const reframed = await renderSpatial(source, flat.canvas, scene, scene.objects.map(s => s.origin),
      {before:fg.canvas,after:bg.canvas}, job.signal, frame)
    const shot = requests.at(-1)!
    check(
      references(shot, 2) && shot.images[0].data === (await photo(flat.canvas)).data &&
        shot.images[1].data === (await photo(bg.canvas, 1280, true)).data &&
        shot.prompt.includes('Match the camera angle') && shot.prompt.includes('image 2') &&
        shot.size === '2K' && !shot.prompt.includes('{'),
      'a spatial reframe sends the original first and the saved framing guide second',
    )
    check(
      shot.task === 'reframe' &&
        shot.prompt.includes("photographer's right") && shot.prompt.includes(camera) &&
        shot.ratio === '1:1' &&
        reframed.doc.layers.length === 1 &&
        reframed.doc.width === source.width &&
        flatten(reframed.doc).getContext('2d')!.getImageData(20, 20, 1, 1).data[0] === 255,
      'a camera-only change sends the new viewpoint and renders the whole photo at the document aspect',
    )
    dispose(reframed.doc)
    const other = { ...source }
    const analysisCount = requests.length
    const depth = surface(1024, 1024)
    paintDepth(depth)
    fixtures.push({ text: JSON.stringify(fixture),assets:[await photo(depth.canvas)] })
    const dense = await analyze(other, flat.canvas, job.signal)
    const again = await analyze(other, flat.canvas, job.signal)
    check(again === dense && requests.length===analysisCount+1 && dense.depthSource === 'map' &&
      dense.objects[0].origin.z > scene.objects[0].origin.z &&
      dense.objects.every((o, i) => frameBox(o.box).join() === fixture.objects[i].box.join() &&
        (o.kind === 'terrain' || frameBox(projectBox(dense,o,o.origin)).join() ===
         frameBox(projectBox(scene,scene.objects[i],scene.objects[i].origin)).join())),
      'cached depth refinement changes placement without shifting the original subject boxes')
    fixtures.push({ text: JSON.stringify(fixture),assets:[{mimeType:'image/png', data:'AAAA'}] })
    const damaged = await analyze({ ...source }, flat.canvas, job.signal)
    check(damaged.depthSource === 'layout' && damaged.objects.length === scene.objects.length,
      'undecodable depth image leaves the scene editable')
    const start = requests.length
    const origins = dense.objects.map(s => s.origin)
    const movedSubjects = origins.map((p, i) => i === 1 ? null : i ? p : { ...p, x: p.x+0.25, z: p.z*1.25 })
    const guides = {before:bg.canvas,after:fg.canvas}
    fixtures.push(plan(camera,[seated,walker]),{ text: '', assets: [await photo(changed.canvas)] })
    const movedView = await renderSpatial(other, flat.canvas, dense, movedSubjects, guides, job.signal, frame)
    const planningJob = requests.at(-2)!
    const movedJob = requests.at(-1)!
    check(planningJob.task === 'spatialPlan' && planningJob.images.length === 3 &&
      planningJob.images[0].data === (await photo(flat.canvas,1280,true)).data &&
      planningJob.images[1].data === (await photo(bg.canvas,1280,true)).data &&
      planningJob.images[2].data === movedJob.images[1].data,
      'planning compares the photo and both gray views and the renderer gets the identical saved view')
    check(requests.length === start+2 && movedJob.task === 'reframe' && references(movedJob, 2) &&
      movedJob.images[0].data === (await photo(flat.canvas)).data &&
      movedJob.images[1].data === (await photo(fg.canvas, 1280, true)).data,
      'a combined edit uses the guide with the latest placements and the full source')
    check(movedJob.prompt.includes('Move the man in white') && movedJob.prompt.includes(walker.destination) &&
      movedJob.prompt.includes('Remove the seated visitor') && movedJob.prompt.includes("photographer's right") &&
      movedJob.prompt.includes(camera) && !movedJob.prompt.includes('{'),
      'one reframe combines camera direction, movement and removal')
    check(same(flatten(movedView.doc), changed.canvas) && same(flatten(source), flat.canvas),
      'camera changes allow a completely new background and preserve the original for undo')
    dispose(movedView.doc)
    fixtures.push(plan(camera,[seated]))
    let incomplete = false
    try { await renderSpatial(other,flat.canvas,dense,movedSubjects,guides,job.signal,frame) }
    catch (e) { incomplete = e instanceof SpatialPlanMismatch && e.message.includes('Render from 3D') }
    check(incomplete && requests.length===start+3 && requests.at(-1)?.task==='spatialPlan',
      'a plan missing a move never sends an incomplete render')
    fixtures.push({ text: '', assets: [await photo(changed.canvas)] })
    const direct = await renderSpatial(other, flat.canvas, dense, movedSubjects, {after:guides.after},
      job.signal, frame, undefined, 'scene')
    const recovered = requests.at(-1)!
    check(requests.length === start+4 && recovered.task === 'reframe' && references(recovered,2) &&
      recovered.images[1].data === movedJob.images[1].data && recovered.prompt.includes('Move "Walker"') &&
      recovered.prompt.includes('Remove "Seated visitor"') && recovered.prompt.includes('field of view') &&
      recovered.prompt.includes('visible extent') && !recovered.prompt.includes(camera) &&
      same(flatten(source),flat.canvas),
      'confirmed recovery sends one render with the saved guide and every action, without the rejected plan')
    dispose(direct.doc)
    fixtures.push({ text: '', assets: [await photo(changed.canvas)] })
    const directMove = await renderSpatial(source,flat.canvas,scene,positions,{after:bg.canvas},
      job.signal, null, undefined, 'scene')
    const maskedRecovery = requests.at(-1)!
    check(requests.length === start+5 && maskedRecovery.task === 'mask' && references(maskedRecovery,3) &&
      maskedRecovery.prompt.includes('Move "Walker"') && maskedRecovery.prompt.includes('visible extent') &&
      maskedRecovery.images[1].data === change.images[1].data && same(flatten(source),flat.canvas),
      'recovery also preserves fixed-camera masks and appearance crops without replanning')
    dispose(directMove.doc)
    fixtures.push(plan('Match image 2',[]),{text:'', assets:[await photo(changed.canvas)]})
    const cameraOnly = await renderSpatial(other, flat.canvas, dense, origins, guides, job.signal, frame)
    const clean = requests.at(-1)!
    check(requests.length === start+7 && clean.task === 'reframe' && !clean.prompt.includes('Match image 2') &&
      clean.prompt.includes('field of view') && clean.images[1].data === movedJob.images[1].data,
      'a bad camera phrase falls back to measured framing with no extra request')
    dispose(cameraOnly.doc)
    const stopped = new AbortController()
    stopped.abort()
    const beforeStop = requests.length
    await analyze({ ...source }, flat.canvas, stopped.signal).catch(() => undefined)
    check(requests.length === beforeStop, 'cancelled scene analysis makes no request')
    landmarkTest()

    // Keep an object selected. A camera request must override that selection
    // and use the whole layered scene, without reusing the old framing brief.
    const layeredView = {
      ...source,
      layers: [...source.layers, { ...source.layers[0], id: 'disc', image: await createImageBitmap(fg.canvas) }],
    }
    const beforeReframe = requests.length
    fixtures.push({ text: '', assets: [background] })
    const prompt = 'Reframe the photo as if it was taken from the left edge.'
    const left = await makeEdit({
      ...job,
      doc: layeredView,
      layer: layeredView.layers[1],
      options: { prompt, references: [] },
    })
    const leftShot = requests.at(-1)!
    check(
      requests.length === beforeReframe + 1 &&
        leftShot.task === 'reframe' && leftShot.prompt === prompt &&
        leftShot.images.length === 1 && leftShot.images[0].data === (await photo(flatten(layeredView))).data &&
        left.doc.layers.length === 1 && layeredView.layers.length === 2,
      'camera prompt overrides selection and sends the full composite and exact words in one call',
    )
    fixtures.push(
      { text: '{"action":"reframe","target":"scene"}', assets: [] },
      { text: '', assets: [background] },
    )
    const right = await makeEdit({
      ...job,
      doc: layeredView,
      options: { prompt: 'Show the other facade', references: [] },
    })
    const rightShot = requests.at(-1)!
    check(
      requests.at(-2)?.task === 'plan' && rightShot.task === 'reframe' &&
        rightShot.prompt === 'Show the other facade' && rightShot.images.length === 1 &&
        rightShot.images[0].data === leftShot.images[0].data,
      'planned reframe uses the same direct photo edit without a second analysis',
    )
    fixtures.push({ text: '', assets: [background] })
    const stairs = 'can you reframe the photo? like the camera angle I want it in front of the stairs'
    const beforeSteps = requests.length
    const fromSteps = await makeEdit({ ...job, doc: layeredView, options: { prompt: stairs, references: [] } })
    const stepShot = requests.at(-1)!
    check(requests.length === beforeSteps + 1 && stepShot.task === 'reframe' && stepShot.prompt === stairs &&
      stepShot.images.length === 1 && stepShot.images[0].data === leftShot.images[0].data,
      'a typed request to face a landmark sends the exact prompt and original composite alone')
    dispose(fromSteps.doc)
    layeredView.layers[1].image.close()
    dispose(left.doc)
    dispose(right.doc)

    // A wide scene needs protected padding. Return a half-size version of
    // the frame and make its center line easy to locate after registration.
    const panorama = surface(2048, 256)
    panorama.fillStyle = '#303030'
    panorama.fillRect(0, 0, 2048, 256)
    const wideDoc = { ...source, width: 2048, height: 256 }
    const halfFrame = surface(1024, 256)
    halfFrame.fillRect(0, 0, 1024, 256)
    halfFrame.fillStyle = '#ff0000'
    halfFrame.fillRect(0, 150, 1024, 106)
    fixtures.push({ text: JSON.stringify(fixture), assets: [] }, { text: '', assets: [await photo(halfFrame.canvas)] })
    const panoramaModel = await analyze(wideDoc, panorama.canvas, job.signal)
    const cut = panoramaModel.objects.map((s, i) => i === 0 ? null : s.origin)
    const wideEdit = await renderSpatial(wideDoc, panorama.canvas, panoramaModel, cut, {after:panorama.canvas}, job.signal)
    const widePatch = wideEdit.doc.layers.at(-1)!.image
    const sample = surface(2048, 256)
    sample.drawImage(widePatch, 0, 0)
    check(widePatch.width === 2048 && widePatch.height === 256 &&
      sample.getImageData(1350, 168, 1, 1).data[0] === 0 && sample.getImageData(1350, 176, 1, 1).data[0] === 255 &&
      wideEdit.doc.layers.length === 1 && sample.getImageData(400, 180, 1, 1).data[0] === 0x30, 'a scaled render loses padding and preserves registration')
    widePatch.close()
    fixtures.push(
      { assets: [], text: '{"action":"layers","names":["Paper","Tile"]}' },
      { assets: [background, object], text: '' },
    )
    const split = await makeEdit({
      ...job,
      doc: source,
      options: { ...job.options, prompt: 'Separate elements' },
    })
    check(
      split.doc.layers[1].x === 90 && split.doc.layers[1].y === 120 && split.doc.layers[1].name === 'Tile',
      'decomposition preserves plate offsets and labels',
    )
    check(same(flatten(split.doc), flat.canvas), 'pixel-identical recomposite of aligned model fixtures')
    fixtures.push({ text: JSON.stringify(fixture), assets: [] })
    await analyze(split.doc, flatten(split.doc), job.signal)
    const layeredInput = requests.at(-1)!
    check(layeredInput.task === 'scene' && layeredInput.images.length === 1 &&
      JSON.stringify(layeredInput) === JSON.stringify(requests[calls]),
      'flat and separated copies of the same scene submit identical analysis requests')
    const beforeTransparent = requests.length
    let transparentError = ''
    try {
      await analyze({ ...split.doc, layers: [split.doc.layers[1]] }, fg.canvas, job.signal)
    } catch (e) {
      transparentError = (e as Error).message
    }
    check(transparentError.includes('opaque') && requests.length === beforeTransparent,
      'missing background is detected locally before analysis')
    const wide = surface(512, 288)
    wide.drawImage(flat.canvas, 0, 0, 512, 288)
    fixtures.push(
      { assets: [], text: '{"action":"variation","target":"scene","ratio":"16:9"}' },
      { assets: [await photo(wide.canvas)], text: '' },
    )
    const variation = await makeEdit({
      ...job,
      doc: split.doc,
      layer: split.doc.layers[1],
      options: { prompt: 'Make a 16:9 variation of the whole scene', references: [] },
    })
    check(
      requests.at(-1)?.ratio === '16:9' && variation.doc.layers.length === 1 &&
        variation.doc.height === 288 && split.doc.layers.length === 2,
      'prompt reframes a scene without changing the prior layered version',
    )
    dispose(variation.doc)
    const beforeMove = requests.length
    fixtures.push({ assets: [], text: '{"action":"position","x":210}' })
    const position = await makeEdit({
      ...job,
      doc: split.doc,
      layer: split.doc.layers[1],
      options: { prompt: 'Move this closer to the center', references: [] },
    })
    check(
      requests.length === beforeMove + 1 && position.moved === split.doc.layers[1].id &&
        position.doc.layers[1].x === 210,
      'planned moves identify the layer for a relight offer',
    )
    const moved = setLayerPosition(split.doc, split.doc.layers[1].id, { x: 210 })
    check(
      same(flatten({ ...moved, layers: moved.layers.slice(0, 1) }), bg.canvas),
      'reconstructed plate is independent',
    )
    const half = surface(256, 256)
    half.drawImage(fg.canvas, 0, 0, 256, 256)
    fixtures.push({ assets: [background, await photo(half.canvas)], text: '["Paper","Tile"]' })
    const mixed = await makeEdit({
      ...job,
      doc: source,
      options: { prompt: 'separate into layers', references: [] },
    })
    check(mixed.doc.layers[1].image.width === 35 && mixed.doc.layers[1].x === 90 &&
      mixed.doc.layers[1].width === 70 && mixed.doc.layers[1].height === 100,
      'differently sized plates keep their registered positions')
    dispose(mixed.doc)
    const beforeLocal = requests.length
    const lightBox = surface(512, 512)
    lightBox.fillStyle = '#242434'
    lightBox.fillRect(0, 0, 512, 512)
    lightBox.fillStyle = '#ffeecb'
    lightBox.fillRect(256, 0, 256, 512)
    const backdrop = { ...moved.layers[0], image: await createImageBitmap(lightBox.canvas) }
    const originalLayer = split.doc.layers[1]
    const litScene = { ...split.doc, layers: [backdrop, originalLayer] }
    const relocated = setLayerPosition(litScene, originalLayer.id, { x: 300, width: 130, height: 190 })
    const relocatedLayer = relocated.layers[1]
    check(!!prepareRelight(relocated, new Map([[originalLayer.id, litScene]])) &&
      requests.length === beforeLocal && !relocatedLayer.shadow && !relocatedLayer.light &&
      artwork(relocatedLayer) === originalLayer.image && relocated.layers[0] === backdrop,
      'preparing a relight offer after a transform leaves source colors and shadows alone and sends nothing')
    // Old ZIPs can still contain a saved local tint and shadow.
    const legacy = { ...relocatedLayer,
      light: readLighting({ reference: [10, 10, 10, 10, 10, 10], current: [96, 96, 96, 96, 96, 96] }),
      shadow: { lightX: .25, lightY: .3, strength: .2, automatic: true },
    }
    const relit = { ...relocated, layers: [backdrop, legacy] }
    const moving = createRenderer(document.createElement('div'), relit, prepare(relit))
    const dragged = setLayerPosition(relit, originalLayer.id, { x: 35, y: 62, width: 168 })
    check(moving.apply(dragged) && same(moving.composite, flatten(dragged)) &&
      moving.apply(relit) && same(moving.composite, flatten(relit)),
      'a local redraw of a resized, moved shadow leaves no trace at either placement')
    moving.destroy()
    const lightPanel = surface(90, 110)
    lightPanel.fillStyle = '#ffffff'
    lightPanel.fillRect(0, 0, 90, 110)
    const fill = {
      ...originalLayer,
      id: 'light',
      image: await createImageBitmap(lightPanel.canvas),
      width: 90,
      height: 110,
      y: 0,
    }
    const occluded = {
      ...litScene,
      layers: [backdrop, originalLayer, { ...fill, x: 192, y: 248, width: 144, height: 175 }],
    }
    const hidden = setLayerPosition(occluded, originalLayer.id, { x: 220, y: 280 })
    const visible = setLayerPosition(hidden, originalLayer.id, { z: 2 })
    check(!prepareRelight(hidden, new Map([[originalLayer.id, occluded]])) &&
      !!prepareRelight(visible, new Map([[originalLayer.id, hidden]])),
      'a reorder offers a relight only when the target is visible')
    const beforeLighting = requests.length
    await relight(hidden, new Map([[originalLayer.id, occluded]]), job.signal)
    await relight(visible, new Map([[originalLayer.id, hidden]]), AbortSignal.abort()).catch(() => {})
    check(requests.length === beforeLighting, 'fully hidden and cancelled placements never submit a lighting request')
    const blocker = { ...fill, id: 'blocker', x: 360, y: 120, width: 40, height: 190 }
    const buried = { ...fill, id: 'buried', x: 310, y: 180, width: 35, height: 45 }
    const invisible = { ...fill, id: 'invisible', visible: false }
    const batch = { ...relit, layers: [backdrop, buried, relit.layers[1], blocker, { ...fill, x: 28 }, invisible] }
    const response = surface(512, 512)
    response.drawImage(flatten(batch), 0, 0)
    response.fillStyle = '#aa5055'
    response.fillRect(310, 170, 110, 108)
    response.fillRect(45, 50, 36, 36)
    // A shadow falls on the floor, beyond the moved subject. A reflection
    // lands on a separate foreground object passing in front of it.
    response.fillStyle = '#454550'
    response.fillRect(310, 325, 128, 40)
    response.fillStyle = '#9fddee'
    response.fillRect(360, 120, 40, 190)
    fixtures.push({ text: '', assets: [await photo(response.canvas)] })
    const lit = await relight(batch, new Map([[originalLayer.id, litScene], [fill.id, visible]]), job.signal)
    const lighting = requests.at(-1)!
    check(requests.length === beforeLighting + 1 && lighting.task === 'image' && lighting.images.length === 2 &&
      lighting.images[1].mimeType === 'image/png' && lighting.size === '1K' && lighting.ratio === '1:1' &&
      lighting.prompt.includes('entire scene') && lighting.prompt.includes('outside the white areas') &&
      lighting.prompt.includes('176,234,137,195 depth 1 to 586,234,254,371 depth 2'),
      'multiple placements share one unrestricted scene render with before and after placement and depth')
    const [preview, coverage] = await Promise.all(lighting.images.map(async a => {
      const bitmap = await decode(new Blob([bytes(a.data)], { type: a.mimeType }))
      const ctx = surface(512, 512)
      ctx.drawImage(bitmap, 0, 0)
      bitmap.close()
      return (x: number, y: number) => ctx.getImageData(x, y, 1, 1).data[0]
    }))
    check(preview(20, 400) < 70 && preview(480, 400) > 225 && preview(380, 240) > 235 &&
      coverage(380, 240) === 0 && coverage(330, 240) === 255 && coverage(60, 60) === 255 &&
      coverage(305, 125) === 0 && coverage(120, 151) === 0,
      'the location guide highlights only final visible placements, preserving cutout holes')
    const [prior, after] = [batch, lit].map(doc => pixels(flatten({ ...doc, layers: [doc.layers[2]] })))
    check(lit.layers[1] === buried && lit.layers[5] === invisible &&
      lit.layers[2].image === originalLayer.image && lit.layers[2].light?.field && lit.layers[4].light?.field &&
      lit.layers[2].shadow === relit.layers[1].shadow && lit.layers[2].x === 300 && lit.layers[2].width === 130 &&
      after.every((v, i) => i % 4 !== 3 || v === prior[i]) &&
      after[4 * (240 * 512 + 330)] > prior[4 * (240 * 512 + 330)] + 10 &&
      after[4 * (240 * 512 + 380)] === prior[4 * (240 * 512 + 380)],
      'relighting keeps geometry, alpha, source pixels, local shadows and hidden artwork intact')
    const [beforeFloor, floor] = [batch, lit].map(doc => pixels(flatten({ ...doc, layers: [doc.layers[0]] })))
    const result = pixels(flatten(lit))
    check(lit.layers[0].light?.field && lit.layers[3].light?.field &&
      lit.layers.every((layer, i) => layer.image === batch.layers[i].image) &&
      floor[4 * (340 * 512 + 380)] < beforeFloor[4 * (340 * 512 + 380)] - 50 &&
      floor[4 * (240 * 512 + 330)] === beforeFloor[4 * (240 * 512 + 330)] &&
      floor[4 * (400 * 512 + 20)] === beforeFloor[4 * (400 * 512 + 20)] &&
      result[4 * (240 * 512 + 380)] < 215,
      'background shadows and foreground reflections reach other layers without leaking under subjects or into unaffected areas')
    const saved = await importFile(new File([await archive(lit)], 'lighting.zip'))
    check(same(flatten(lit), flatten(saved)), 'ZIP restores the model lighting exactly once')
    dispose(saved)
    fill.image.close()
    const mask = layerMask(litScene, [backdrop.id]).getContext('2d')!
    check(mask.getImageData(120, 151, 1, 1).data[3] === 0 && mask.getImageData(92, 123, 1, 1).data[3] === 255 &&
      promptAspect('Sunrise at 16:9') === 16/9 && promptAspect('Portrait') === .75,
      'render overlay matches the requested frame and respects occluding layers and transparent holes')
    const relitZip = await importFile(new File([await archive(relit)], 'matched.zip'))
    check(relitZip.layers[1].shadow?.automatic && relitZip.layers[1].light?.current && same(flatten(relit), flatten(relitZip)), 'older ZIPs retain their saved tint and shadows without applying them twice')
    dispose(relitZip)
    backdrop.image.close()
    fixtures.push({ assets: [], text: '{"action":"insert"}' }, { assets: [object], text: '' })
    const inserted = await makeEdit({ ...job, doc: initial, options: { ...job.options, prompt: 'Add a tile' } })
    check(
      inserted.doc.layers.length === 1 && same(flatten(inserted.doc),flat.canvas) && same(flatten(initial),bg.canvas),
      'adding an object to a flat image keeps it flat',
    )
    dispose(inserted.doc)
    fixtures.push({ assets: [], text: '{"action":"edit","target":"scene"}' }, { assets: [background], text: '' })
    const erased = await makeEdit({ ...job, doc: source, options: { prompt: 'Remove the tile', references: [] } })
    check(erased.doc.layers.length === 1 && erased.doc.layers[0].id === source.layers[0].id &&
      same(flatten(erased.doc),bg.canvas) && same(flatten(source),flat.canvas),
      'a text-only removal edits one photo without consuming the undo source')
    dispose(erased.doc)
    fixtures.push({ assets: [], text: '{"action":"insert"}' }, { assets: [object], text: '' })
    const separate = await makeEdit({ ...job, doc: initial, options: { prompt: 'Add a tile on its own layer', references: [] } })
    check(separate.doc.layers.length === 2 && separate.doc.layers[0] === initial.layers[0],
      'explicitly requesting a separate object layer keeps it editable')
    separate.doc.layers[1].image.close()
    const margin = surface(640, 512)
    margin.fillStyle = '#ff0000'
    margin.fillRect(0,0,640,512)
    fixtures.push({assets:[], text:'{"action":"extend","edge":"left"}'}, {assets:[await photo(margin.canvas)],text:''})
    const extended = await makeEdit({ ...job, doc: source, options: { prompt: 'Extend to the left', references: [] } })
    margin.drawImage(flat.canvas,128,0)
    check(extended.doc.layers.length === 1 && same(flatten(extended.doc),margin.canvas),
      'outpainting keeps a flat photo on one layer and preserves its original pixels')
    dispose(extended.doc)
    const marks = surface(512, 512)
    marks.fillRect(111, 22, 80, 40)
    const blue = surface(512, 512)
    blue.fillStyle = '#3366ff'
    blue.fillRect(0, 0, 512, 512)
    fixtures.push({ assets: [await photo(blue.canvas)], text: '' })
    const patch = await makeEdit({
      ...job,
      doc: source,
      options: { prompt: 'Remove this without creating a new layer', references: [], mark: { kind: 'strict', canvas: marks.canvas } },
    })
    const reference = surface(512, 512)
    reference.drawImage(flat.canvas, 0, 0)
    reference.fillStyle = '#3366ff'
    reference.fillRect(111, 22, 80, 40)
    check(
      patch.doc.layers.length === 1 && same(flatten(patch.doc), reference.canvas) && same(flatten(source),flat.canvas),
      'strict edit rejects every changed pixel beyond the original mask',
    )
    dispose(patch.doc)
    fixtures.push({ assets: [await photo(blue.canvas)], text: '' })
    const paintedStack = await makeEdit({
      ...job, doc: split.doc, options: { prompt: 'Remove it', references: [], mark: { kind: 'strict', canvas: marks.canvas } },
    })
    check(paintedStack.doc.layers.length === split.doc.layers.length + 1 &&
      split.doc.layers.every((layer,i)=>layer===paintedStack.doc.layers[i]),
      'painting on a layered image keeps the existing stack editable')
    paintedStack.doc.layers.at(-1)!.image.close()
    fixtures.push({ assets: [background, background], text: '' })
    let refused = false
    try {
      await makeEdit({ ...job, doc: source, options: { ...job.options, prompt: 'separate into layers' } })
    } catch {
      refused = true
    }
    check(refused && same(flatten(source), flat.canvas), 'opaque foreground refused with source untouched')
    if (new URLSearchParams(location.search).has('large')) {
      const noise = surface(1280, 1280)
      const texels = noise.createImageData(1280, 1280)
      for (let i = 0; i < texels.data.length; i += 65536)
        crypto.getRandomValues(texels.data.subarray(i, i + 65536))
      noise.putImageData(texels, 0, 0)
      const noisy = await photo(noise.canvas)
      const images = [noisy, noisy, noisy]
      const countBefore = requests.length
      fixtures.push({ assets: [background, object], text: '' })
      await generate({ task: 'layers', prompt: 'Split', images }, job.signal)
      check(noisy.data.length * 3 > 20_000_000 &&
        new Blob([JSON.stringify(requests.at(-1))]).size < 19_900_000 &&
        requests.length === countBefore + 1 && requests.at(-1)?.images.length === 3,
        'oversized layer input is compacted before the only request')
      noise.canvas.width = 0
      // Fill most of the document budget with hidden layers sharing a single
      // bitmap, so this test doesn't need to allocate 48 MP of extra pixels.
      const backing = surface(2400, 1998)
      const shared = await createImageBitmap(backing.canvas)
      backing.canvas.width = 0
      const hidden = Array.from({length: 10}, (_, i) => ({
        ...source.layers[0], id: 'hidden-' + i, visible: false, image: shared,
      }))
      fixtures.push({ assets: [background, object], text: '' })
      const fitted = await makeEdit({
        ...job, doc: { ...source, layers: [...hidden, ...source.layers] },
        options: { prompt: 'separate into layers', references: [] },
      })
      const fittedBg = fitted.doc.layers[10]
      check(fittedBg.image.width < 512 && fittedBg.width === 512 &&
        fitted.doc.layers[11].x === 90 && fitted.doc.layers.length === 12 &&
        fitted.doc.layers.reduce((n, l) => n + l.image.width * l.image.height, 0) <= 48_000_000,
        'large layer replies fit the remaining native pixel budget without changing placement')
      dispose(fitted.doc)
      // Three broad outputs on a phone-sized photo used to allocate 73 MP of
      // planes even though all three returned bitmaps together were under 1 MP.
      const width = 4284, height = 5712
      const opaque = surface(384, 512), cutout = surface(384, 512)
      opaque.fillStyle = '#4060ff'
      opaque.fillRect(0, 0, 384, 512)
      cutout.fillRect(0, 0, 384, 512)
      cutout.clearRect(120, 120, 140, 140)
      const layer = { ...source.layers[0], image: await createImageBitmap(opaque.canvas), width, height }
      const plate = await photo(cutout.canvas)
      const count = requests.length
      fixtures.push({ assets: [await photo(opaque.canvas), plate, plate], text: '' })
      const large = await makeEdit({
        ...job, doc: { ...source, width, height, layers: [layer] },
        options: { prompt: 'separate into layers', references: [] },
      })
      const request = requests.at(-1)
      check(requests.length === count + 1 && request?.task === 'layers' &&
        request.size === '2K' && request.ratio === '3:4',
        'plain separation submits one request with automatic size and framing')
      const assets = prepare(large.doc)
      check(assets.flat.width === width && assets.flat.height === height && assets.textures.length === 3 &&
        assets.textures.every(t => t.width === width && t.height === height && t.alpha.length === 384 * 512),
        '73 MP of placements render with source-sized textures on the original camera canvas')
      const host = document.createElement('div')
      host.style.cssText = 'position:fixed;left:-2000px;width:900px;height:650px'
      document.body.append(host)
      const renderer = createRenderer(host, large.doc, assets)
      renderer.draw({ ...initialCamera(), open: 1 }, null, null, null, null)
      const paths = host.querySelectorAll<SVGPathElement>('.plane-frames path')
      check(paths.length === 3 && Array.from(paths).every(p => p.getTotalLength() > 900 && +p.style.opacity > .5)
        && Array.from(host.querySelectorAll<HTMLElement>('.plane')).every(p => p.offsetHeight === 1024),
        'all large plates have bounded previews and projected outlines')
      fixtures.push({ text: JSON.stringify(fixture), assets: [] })
      const beforeAnalysis = requests.length
      const largeScene = await analyze(large.doc, renderer.composite, job.signal)
      const analysis = requests.at(-1)!
      const input = analysis.images[0]
      const preview = await createImageBitmap(new Blob([bytes(input.data)], { type: input.mimeType }))
      check(requests.length === beforeAnalysis + 1 && analysis.task === 'scene' && analysis.images.length === 1 &&
        preview.width === 1536 && preview.height === 2048 && renderer.composite.width === width &&
        renderer.composite.height === height, 'expanded 24 MP stack sends one compact preview with the original framing')
      preview.close()
      const top = large.doc.layers[2]
      const placement = setLayerPosition(large.doc, top.id, { x: 150 })
      const lightingImage = surface(768, 1024)
      lightingImage.fillStyle = '#475830'
      lightingImage.fillRect(0, 0, 768, 1024)
      fixtures.push({ text: '', assets: [await photo(lightingImage.canvas)] })
      const updated = await relight(placement, new Map([[top.id, large.doc]]), job.signal)
      const requestLight = requests.at(-1)!
      check(requestLight.task === 'image' && requestLight.size === '1K' && requestLight.ratio === '3:4' &&
        requestLight.images.every(image => {
          const frame = dimensions(bytes(image.data))
          return frame.width === 768 && frame.height === 1024
        }) && updated.width === width && updated.height === height &&
        updated.layers.every((layer, i) => layer.image === large.doc.layers[i].image && layer.light?.field) &&
        renderer.apply(updated) && renderer.apply(large.doc),
        '24 MP scene lighting updates visible surfaces from a single bounded frame and restores original layers')
      const removal = largeScene.objects.map((s, i) => i === 0 ? null : s.origin)
      const replacement = surface(1536, 2048)
      replacement.fillStyle = '#4060ff'
      replacement.fillRect(0, 0, 1536, 2048)
      fixtures.push({ text: '', assets: [await photo(replacement.canvas)] })
      const removed = await renderSpatial(large.doc, renderer.composite, largeScene, removal, {after:opaque.canvas}, job.signal)
      const removalRequest = requests.at(-1)!
      check(removalRequest.task === 'mask' && removalRequest.prompt.includes('Remove "Walker"') &&
        removalRequest.images.length === 3 && removalRequest.images.every(asset => {
          const size = dimensions(bytes(asset.data))
          return size.width === 1536 && size.height === 2048
        }) && removed.doc.width === width && removed.doc.height === height && removed.doc.layers.length === 4,
        '24 MP object removal sends a matching 2K image, mask and guide and retains full document dimensions')
      removed.doc.layers.at(-1)!.image.close()
      renderer.destroy()
      host.remove()
      const reopened = await importFile(new File([await archive(large.doc)], 'layers.zip'))
      check(reopened.layers.length === 3 && reopened.layers[1].width === width && reopened.layers[1].image.width === 384,
        'large layered scene reopens without another generation')
      assets.flat.width = 0
      assets.textures.forEach(t => { t.canvas.width = 0 })
      layer.image.close()
      dispose(large.doc)
      dispose(reopened)
    }
    const abort = new AbortController()
    abort.abort()
    const before = requests.length
    try {
      await makeEdit({ ...job, signal: abort.signal })
    } catch {
      /* expected */
    }
    check(requests.length === before, 'cancelled request never dispatched')
  } finally {
    window.fetch = original
  }
  log('All browser checks passed')
}
run().catch((error) => log('FAIL  ' + error.message + '\n' + error.stack))
