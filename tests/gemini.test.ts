import { meaningful } from '../src/document/lighting.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { apiFailure, layerResponse, localOrigin, modelFor, normalize, payload, readReply, rejectedInput } from '../server/gemini.ts'
import { imageModel, planner, parsePlan, type Photo, type RequestData } from '../src/ai/protocol.ts'
import { needsStep } from '../src/ai/client.ts'
import { binary, maskSize } from '../src/ai/masks.ts'
import { context, localCommand, outputSize, simpleSeparation } from '../src/ai/intent.ts'
import { discard, makeEdit, spliceLayers } from '../src/ai/edit.ts'
import { setLayerPosition, type ImageDocument } from '../src/document/model.ts'
import { dimensions } from '../src/document/raster.ts'
import { parseManifest } from '../src/document/manifest.ts'
import { projection } from '../src/document/shadow.ts'

const image: Photo = { mimeType: 'image/png', data: 'AA==' }
const base: RequestData = { task: 'image', prompt: 'A scene', images: [image] }
const doc: ImageDocument = {
  name: 'Test',
  width: 600,
  height: 400,
  layers: ['a', 'b'].map((id) => ({
    id,
    name: id,
    image: {} as ImageBitmap,
    width: 80,
    height: 70,
    x: 20,
    y: 10,
    opacity: 1,
    visible: true,
  })),
}

test('the proxy only accepts a matching loopback host, address and origin', () => {
  const accepts = (host: string, origin: string, address = '127.0.0.1') =>
    localOrigin({
      headers: { origin, host },
      socket: { remoteAddress: address },
    } as Parameters<typeof localOrigin>[0])
  assert.equal(accepts('localhost:5173', 'http://localhost:5173'), true)
  assert.equal(accepts('localhost.evil', 'http://localhost.evil'), false)
  assert.equal(accepts('localhost', 'http://localhost', '192.0.2.1'), false)
  assert.equal(accepts('localhost', 'null'), false)
  assert.equal(accepts('localhost', 'http://127.0.0.1'), false)
})

test('fixed model IDs and constrained request builder keep arbitrary fields out', () => {
  assert.equal(imageModel, 'gemini-nano-banana-3')
  assert.equal(planner, 'gemini-4-neon')
  const result = payload({
    ...base,
    tools: ['x'],
    images: [{ ...image, fileUri: 'http://example.test/' }],
  } as unknown as RequestData)
  assert(!JSON.stringify(result).includes('tools'))
  assert(!JSON.stringify(result).includes('fileUri'))
  assert.throws(() => payload({ ...base, images: Array(15).fill(image) }))
  assert.throws(() => payload({ ...base, size: '8K' }))
  assert.throws(() => payload({ ...base, task: 'invalid' } as unknown as RequestData))
  assert.equal(payload({ ...base, task: 'plan' }).generationConfig.responseMimeType, 'application/json')
})

test('generation, layer edits and guided or masked renders all use Nano Banana 3 High', () => {
  for (const task of ['image', 'transparent', 'layers', 'svg', 'mask'] as const) {
    for (const count of task === 'mask' ? [2, 3, 5] : [1]) {
      const input = { ...base, task, images: Array(count).fill(image) }
      assert.equal(modelFor(input), imageModel)
      assert.deepEqual(payload(input).generationConfig.thinkingConfig, { thinkingLevel: 'HIGH', includeThoughts: false })
    }
  }
  for (const task of ['plan', 'spatialPlan'] as const) {
    const input = { ...base, task, images: [image, image, image] }
    assert.equal(modelFor(input), planner)
    assert.equal(payload(input).generationConfig.thinkingConfig?.thinkingLevel, 'LOW')
  }
})

test('raster decomposition keeps the background opaque, cutout and SVG are separate tasks', () => {
  const config = (task: RequestData['task']) => {
    const value = payload({ ...base, task }).generationConfig
    assert('imageConfig' in value)
    return value
  }
  assert.deepEqual(config('layers').imageConfig, { imageSize: '1K' })
  assert.equal(config('layers').thinkingConfig?.thinkingLevel, 'HIGH')
  assert.equal(config('transparent').imageConfig?.background, 'TRANSPARENT')
  assert.equal(config('svg').imageConfig?.task, 'SVG_LAYERING')
  assert.throws(() => payload({ ...base, task: 'layers', size: '4K' }))
})

test('mask pairing is explicit and keeps supplemental references untagged', () => {
  assert.throws(() => payload({ ...base, task: 'mask' }))
  assert.throws(() => payload({ ...base, task: 'mask', images: [image, { ...image, mimeType: 'image/jpeg' }] }))
  const result = payload({ ...base, task: 'mask', images: [image, image, image] })
  assert.deepEqual(result.contents[0].parts, [
    { inlineData: image, imageMetadata: { referenceType: 'BASE_IMAGE' } },
    { inlineData: image, imageMetadata: { referenceType: 'MASK' } },
    { inlineData: image },
    { text: base.prompt },
  ])
  assert('imageConfig' in result.generationConfig)
  assert.deepEqual(result.generationConfig.imageConfig, {})
})

test('binary white is editable, black protected, empty masks and extreme ratios rejected', () => {
  const data = Uint8ClampedArray.of(255, 0, 9, 0, 0, 0, 0, 10)
  binary(data)
  assert.deepEqual([...data], [0, 0, 0, 255, 255, 255, 255, 255])
  assert.throws(() => binary(new Uint8ClampedArray(8)))
  assert.throws(() => maskSize({ width: 810, height: 100 }))
  for (const width of [512, 1024, 2048]) {
    const size = { width, height: width }
    assert.deepEqual(maskSize(size), size)
  }
  for (const [width, height] of [
    [4096, 4096],
    [215, 125],
    [1200, 650],
  ]) {
    const s = maskSize({ width, height })
    assert(s.width * s.height >= 512 ** 2 && s.width * s.height <= 4200000)
    assert(Math.abs(s.width / s.height - width / height) < 0.01)
  }
})

test('UPSCALE is prompt-free, with a preflight for small 8K inputs', () => {
  const input = { ...base, task: 'upscale', prompt: '', size: '8K' } as const
  assert.equal(modelFor(input), imageModel)
  assert.equal(payload(input).generationConfig.thinkingConfig, undefined)
  assert.throws(() => payload({ ...input, prompt: 'redraw' }))
  assert.throws(() => payload({ ...input, ratio: '1:1' }))
  const body = payload(input)
  assert.deepEqual(body.contents[0].parts, [{ inlineData: image }])
  assert('imageConfig' in body.generationConfig)
  assert.deepEqual(body.generationConfig.responseModalities, ['IMAGE'])
  assert.equal(body.generationConfig.imageConfig?.task, 'UPSCALE')
  assert(needsStep(1920, 1080))
  assert(!needsStep(4096, 512))
  assert(!needsStep(2048, 2048))
})

test('thoughts, fallback previews, text-only answers and incomplete sets cannot become layers', () => {
  const asset = { inlineData: image }
  const reply = (parts: object[], finishReason = 'STOP') => ({ candidates: [{ finishReason, content: { parts } }] })
  const opaque = { ...image, mimeType: 'image/jpeg' }
  assert.deepEqual(normalize(reply([{ inlineData: opaque }, asset]), 'layers').assets, [opaque, image])
  assert.throws(() => normalize(reply([asset]), 'svg'), /SVG/)
  assert.throws(() => normalize(reply([asset]), 'layers'), /background/)
  assert.throws(() => normalize(reply([asset], 'MAX_TOKENS'), 'image'), /incomplete/)
  assert.throws(() => normalize(reply([{ text: 'no' }]), 'image'), /outputs/)
  assert.throws(() => normalize(reply([], 'IMAGE_SAFETY'), 'image'), /declined/)
  assert.throws(() => normalize({ promptFeedback: { blockReason: 'SAFETY' } }, 'image'), /declined/)
  const svg = { ...image, mimeType: 'image/svg+xml' }
  assert.deepEqual(normalize(reply([{ inlineData: svg }, asset]), 'svg').assets, [svg])
  const result = normalize(
    reply([{ text: 'hidden', thought: true }, { ...asset, thought: true }, asset, asset]),
    'layers',
  )
  assert.deepEqual(result, { assets: [image, image], text: '' })
  assert.match(apiFailure(429).message, /quota/)
  assert.match(apiFailure(403).message, /permissions/)
  assert.match(apiFailure(404).message, /unavailable/)
})

test('scene rejections identify known causes without exposing upstream details or blaming the key by default', async () => {
  const failure = async (error: object) => {
    async function* reply() { yield Buffer.from(JSON.stringify({ error })) }
    const result = await rejectedInput(reply(), 'scene')
    assert.equal(result.status, 400)
    assert.doesNotMatch(result.message, /unit-canary|google|gemini/i)
    return result.message
  }
  assert.match(await failure({message:'Response schema generated too many states. unit-canary'}), /3D scene format/)
  assert.match(await failure({details:[{reason:'API_KEY_INVALID'}]}), /API key/)
  assert.match(await failure({message:'Unsupported image mime_type unit-canary'}), /decoded/)
  assert.match(await failure({message:'Image dimensions are too small'}), /dimensions/)
  const generic = await failure({message:'Invalid argument. unit-canary'})
  assert.match(generic, /scene analysis/)
  assert.doesNotMatch(generic, /key|format|dimensions/)
  for (const body of [Buffer.from('not json'), Buffer.alloc(65537)]) {
    async function* reply() { yield body }
    assert.equal((await rejectedInput(reply(), 'scene')).message, generic)
  }
})

test('layer replies preserve binary files, order and split UTF-8 labels', async () => {
  const assets = [image, { ...image, data: 'AQID' }]
  const parts = [{ text: '雲' }, ...assets.map(inlineData => ({ inlineData }))]
  const json = Buffer.from(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts } }] }))
  const split = json.indexOf('雲') + 1
  async function* reply() {
    yield json.subarray(0, split)
    yield json.subarray(split)
  }
  const normalized = await readReply(reply(), 'layers')
  const form = await layerResponse(normalized).formData()
  assert.equal(form.get('text'), '雲')
  const files = form.getAll('layer') as File[]
  assert.deepEqual(files.map(f => f.type), ['image/png', 'image/png'])
  assert.deepEqual(await Promise.all(files.map(async f => [...new Uint8Array(await f.arrayBuffer())])), [[0], [1, 2, 3]])
})

test('the ordinary image reply limit does not discard large layer sets', async () => {
  const padding = Buffer.alloc(1024 * 1024, 32)
  async function* reply() {
    for (let i = 0; i < 95; i++) yield padding
    const parts = [{ inlineData: image }, { inlineData: image }]
    yield Buffer.from(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts } }] }))
  }
  assert.equal((await readReply(reply(), 'layers')).assets.length, 2)
  await assert.rejects(readReply(reply(), 'image'), /image is too large/)
})

test('malformed scene plans cannot inject operations or arbitrary coordinates', () => {
  for (const value of [
    'null',
    '{',
    '{"action":"other"}',
    '{"action":"edit","code":"a"}',
    '{"action":"position","x":1.1}',
    '{"action":"extend"}',
  ])
    assert.throws(() => parsePlan(value))
  const p = parsePlan('{"action":"position","x":0,"z":1}')
  assert.equal(p.x, 0)
  let d = doc
  for (let i = 0; i < 8; i++) d = context(d, String(i), p)
  assert.equal(d.context?.length, 4)
  assert(!doc.context)
})

test('exact local geometry works without credentials and semantic requests fail truthfully', async () => {
  const layer = doc.layers[1]
  assert.equal(localCommand('move left 10px', doc, layer)?.layers[1].x, 10)
  assert.equal(localCommand('send to back', doc, layer)?.layers[0], layer)
  assert.throws(() => localCommand('move left 10000', doc, layer))
  assert.equal(localCommand('move this behind the trees', doc, layer), undefined)
  const job = {
    doc,
    layer,
    configured: false,
    signal: new AbortController().signal,
    status: () => {},
    options: { prompt: 'resize 60x40', references: [] },
  }
  assert.equal((await makeEdit(job)).doc.layers[1].width, 60)
  job.options.prompt = 'make it metal'
  await assert.rejects(makeEdit(job), /API key/)
})

test('refinement threshold ignores tiny movements, but includes order and scale', () => {
  assert(!meaningful(doc, setLayerPosition(doc, 'b', { x: 21 }), 'b'))
  assert(meaningful(doc, setLayerPosition(doc, 'b', { width: 100 }), 'b'))
  assert(meaningful(doc, setLayerPosition(doc, 'b', { z: 0 }), 'b'))
  const l = { ...doc.layers[1], shadow: { lightX: 0.5, lightY: 0.1, strength: 0.3 } }
  assert(projection(l, doc)!.x < 0 && projection({ ...l, x: 470 }, doc)!.x > 0)
})

test('superseded assets close without disposing shared images', () => {
  let closed = 0
  const newLayer = {
    ...doc.layers[0],
    image: {
      width: 1,
      height: 1,
      close() {
        closed++
      },
    },
  }
  const next = spliceLayers(doc, doc.layers[0], [newLayer])
  assert.equal(next.layers[1], doc.layers[1])
  discard(next, doc)
  assert.equal(closed, 1)
})

test('simple separation skips planning, while complex prompts keep semantic planning', () => {
  assert(simpleSeparation('separate into layers'))
  assert(simpleSeparation('Split this image into editable layers.'))
  assert(!simpleSeparation('Separate the figure from the street and keep reflections.'))
  assert(!simpleSeparation('Do not separate into layers'))
  assert.equal(parsePlan('{"action":"variation","ratio":"16:9"}').ratio, '16:9')
  assert.throws(() => parsePlan('{"action":"image","ratio":"4:9"}'))
  assert.throws(() => parsePlan('{"action":"edit","keepSilhouette":"true"}'))
})

test('resolution follows target detail, with limits on layer sets', () => {
  const large = { width: 4284, height: 5712 }
  assert.equal(outputSize('image', ''), '1K')
  assert.equal(outputSize('image', '', { width: 1920, height: 1080 }), '2K')
  assert.equal(outputSize('image', '', large), '4K')
  assert.equal(outputSize('image', '1K image', large), '1K')
  assert.equal(outputSize('layers', '', large, 4), '2K')
  assert.equal(outputSize('layers', '', large, 12), '1K')
  assert.equal(outputSize('transparent', '', large), '4K')
})

test('archives charge pixel limits to native bitmaps while guarding placements', () => {
  const data = new Uint8Array(24)
  data.set([137, 80, 78, 71, 13, 10, 26, 10])
  data[19] = 10
  data[23] = 30
  assert.deepEqual(dimensions(data), { width: 10, height: 30 })
  const item = { id: 'a', file: 'a.png', name: 'A', width: 800, height: 900, sourceWidth: 10, sourceHeight: 30 }
  const read = (layers: object[]) =>
    parseManifest(JSON.stringify({ version: 1, width: 4000, height: 4000, layers }))
  assert.equal(read([item]).layers[0].width, 800)
  assert.throws(() => read([{ ...item, sourceWidth: 99999 }]))
  assert.throws(() => read([{ ...item, shadow: { strength: 3 } }]))
  assert.throws(() => read([{ ...item, light: { current: [256] } }]), /lighting/)
  assert.throws(() => read([{ ...item, light: { field: 'invalid' } }]), /lighting/)
  const stack = Array.from({ length: 4 }, (_, i) => ({ ...item, id: String(i), width: 5000, height: 5000 }))
  assert.equal(read(stack).layers.length, 4)
  assert.throws(() => read(stack.map(l => ({ ...l, sourceWidth: 4000, sourceHeight: 4000 }))), /48 megapixels/)
  assert.throws(() => read([{ ...item, width: 100001 }]), /placed/)
})

test('configuration endpoint and missing key never send content upstream', async () => {
  const { api } = await import('../server/gemini.ts')
  const run = async (key?: string, status = false) => {
    const handler = api(key)
    let body = ''
    const req = {
      method: 'POST',
      url: '/api/canvas',
      headers: {
        host: 'localhost:5173',
        origin: 'http://localhost:5173',
        'content-type': 'application/json',
        'x-canvas-status': status ? '1' : '0',
      },
      socket: { remoteAddress: '127.0.0.1' },
    }
    const res = {
      statusCode: 200,
      setHeader() {},
      on() {},
      end(s: string) {
        body = s
      },
    }
    await handler(
      req as unknown as Parameters<typeof handler>[0],
      res as unknown as Parameters<typeof handler>[1],
      () => assert.fail(),
    )
    return { body, status: res.statusCode }
  }
  assert.deepEqual(await run('unit-canary', true), { status: 200, body: '{"configured":true}' })
  assert.deepEqual(await run(undefined, true), { status: 200, body: '{"configured":false}' })
  assert.equal((await run()).status, 503)
})
