import test from 'node:test'
import assert from 'node:assert/strict'
import { createConnection } from '../src/ai/connection.ts'
import { imageModel, planner, type RequestData } from '../src/ai/protocol.ts'
import { checkImages } from '../server/images.ts'
import { failureCategory } from '../src/metrics.ts'

const key = 'example-key-value-for-tests-only'
const otherKey = 'another-test-key-for-isolation'
const models = 'https://generativelanguage.googleapis.com/v1beta/models/'
const png = {mimeType:'image/png' as const, data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}
const scene: RequestData = { task: 'scene', images: [png], prompt: 'test' }
const edit: RequestData = { ...scene, task: 'image' }
const signal = new AbortController().signal
const metadata = (url: string) => Response.json({
  name:'models/' + url.slice(models.length), supportedGenerationMethods: ['generateContent'],
})
const reply = (parts: object[]) => Response.json({candidates:[{finishReason:'STOP', content:{parts}}]})
const hold = (signal: AbortSignal) => new Promise<never>((_, reject) => {
  signal.addEventListener('abort', () => reject(signal.reason), {once:true})
})

test('metadata checks both models and per-page keys never appear in URLs or payloads', async t => {
  const calls: [string, string][] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const credential = new Headers(init.headers).get('x-goog-api-key')!
    assert([key, otherKey].includes(credential))
    assert(!url.includes(credential))
    assert(!String(init.body).includes(credential))
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.referrerPolicy, 'no-referrer')
    assert.equal(init.cache, 'no-store')
    calls.push([url, credential])
    if (init.method === 'GET') return metadata(url)
    return reply([{inlineData:png}])
  })
  const a = createConnection(), b = createConnection()
  await a.connect(key)
  assert.equal(a.redact('Draft ' + key + ' ' + key), 'Draft [redacted] [redacted]')
  assert.equal(a.redact('A winter landscape'), 'A winter landscape')
  assert.deepEqual(calls, [[models + planner,key],[models + imageModel,key]])
  assert(!b.connected())
  await b.connect(otherKey)
  await Promise.all([a.run(edit,signal),b.run(edit,signal)])
  assert.deepEqual(calls.slice(-2), [
    [models+imageModel+':generateContent', key], [models+imageModel+':generateContent',otherKey],
  ])
  a.disconnect()
  assert.equal(a.redact('AIza' + 'x'.repeat(35)), '[redacted]')
  assert(!a.connected())
  assert(b.connected())
  await assert.rejects(a.run(edit, signal), /API key/)
  assert.equal(calls.length, 6)
  assert(!createConnection().connected())
})

test('bad input, rejected provider details, billing and unsupported models cannot leak credentials', async t => {
  const a = createConnection()
  let status = 400, message = 'API_KEY_INVALID'
  const fetch = t.mock.method(globalThis,'fetch',async () =>
    status === 200 ? Response.json({name: 'models/unrelated'}) :
    Response.json({error: { message: message + ' ' + key }}, {status}))
  await assert.rejects(a.connect('malformed'), /API key/)
  assert.equal(fetch.mock.callCount(),0)
  for (const [code, detail, expected] of [[400,'API_KEY_INVALID','credential'],[403,'BILLING_DISABLED','billing'],
    [403,'no','permission'], [429,'too many','quota'],[404,'not found','model'],[200,'','model'],
    [503,'unavailable','provider']] as const) {
    status = code
    message = detail
    await assert.rejects(a.connect(key), error => {
      assert(!String(error).includes(key))
      assert.equal(failureCategory(error), expected)
      return true
    })
    assert(!a.connected())
  }
})

test('disconnect, explicit cancellation and timeout abort the request, without retry or cross-job reuse', async t => {
  const a = createConnection()
  let sent = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'GET') return metadata(url)
    sent++
    return hold(init.signal!)
  })
  await a.connect(key)
  const pending = a.run(edit,signal)
  await assert.rejects(a.run(edit,signal), /in progress/)
  a.disconnect()
  await assert.rejects(pending,{name:'AbortError'})
  await a.connect(otherKey)
  const controller = new AbortController()
  const operation = a.run(scene,controller.signal)
  controller.abort()
  await assert.rejects(operation,{name:'AbortError'})
  const deadline = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => deadline.signal)
  const slow = a.run(edit,signal)
  deadline.abort(new DOMException('timeout', 'TimeoutError'))
  await assert.rejects(slow,/timed out/)
  assert.equal(sent,4)
})

test('late metadata is discarded after disconnect or key replacement', async t => {
  const a = createConnection()
  const responses: (() => void)[] = []
  t.mock.method(globalThis,'fetch',(url: string) =>
    new Promise<Response>(resolve => responses.push(() => resolve(metadata(url)))))
  const pending = a.connect(key)
  a.disconnect()
  responses.forEach(resolve => resolve())
  await assert.rejects(pending, {name:'AbortError'})
  assert(!a.connected())
})

test('image, layers, mask, scene, planning, reframe, SVG and upscale share the fixed Google adapter', async t => {
  const a = createConnection()
  let task: RequestData['task'] = 'image'
  t.mock.method(globalThis,'fetch',async (url:string, init:RequestInit) => {
    if (init.method === 'GET') return metadata(url)
    const plan = url === models + planner + ':generateContent'
    assert(plan || url === models + imageModel + ':generateContent')
    if (plan) return reply([{text:'{"ok":true}'}])
    if (task === 'svg') return reply([{inlineData: {mimeType:'image/svg+xml',data:btoa('<svg/>')}}])
    return reply(Array(task === 'layers' ? 3 : 1).fill({inlineData:png}))
  })
  await a.connect(key)
  for (const input of [
    edit, scene, {...edit, task:'layers'}, {...edit,task:'plan'}, {...edit,task:'spatialPlan',images:[png,png,png]},
    {...edit,task:'mask',images:[png,png]}, {...edit,task:'transparent'}, {...edit,task:'reframe'},
    {...edit,task:'svg'}, {...edit,task:'upscale',prompt:'',size:'4K'},
  ] as RequestData[]) {
    task = input.task
    const result = await a.run(input,signal)
    assert.equal(result.assets.length, task === 'layers' ? 3 : task === 'plan' || task === 'spatialPlan' ? 0 : 1)
    if (task === 'scene') assert.equal(result.text,'{"ok":true}')
  }
})

test('malformed images, oversized dimensions, unknown tasks and over-budget payloads never dispatch', async t => {
  const a = createConnection()
  const stub = t.mock.method(globalThis,'fetch', async (url:string) => metadata(url))
  await a.connect(key)
  const large = Buffer.from(png.data, 'base64')
  large.writeUInt32BE(10000, 16)
  for (const image of [{...png, data:'AA=='}, {...png, data:large.toString('base64')},
    {...png, mimeType:'image/webp' as const}, {...png, data:'not-base64!!!'}])
    assert.throws(() => checkImages({...scene,images:[image]}))
  await assert.rejects(a.run({...edit,task:'anything'} as unknown as RequestData, signal))
  await assert.rejects(a.run({...edit,images:Array(2).fill({...png,data:png.data.replace(/=+$/,'').padEnd(10_000_004,'A')})},signal))
  assert.equal(stub.mock.callCount(),2)
})
