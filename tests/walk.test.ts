import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildWalk, checkWalk, sceneAsset } from '../src/spatial/walk.ts'

const input = { id: 'a'.repeat(64), photo: new Blob(['photo'], { type: 'image/jpeg' }) }
const path = '/api/photo360/view/5da3d268-d38e-4825-995c-d0714d1f1081/scene.json'
const signal = new AbortController().signal

test('checking a walk sends only a digest, never the photo or an approval', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    configured: true, missing: ['world'],
  }))
  const plan = await checkWalk(input, signal)
  assert.deepEqual(plan.missing, ['world'])
  assert.equal(mock.mock.callCount(), 1)
  const [url, options] = mock.mock.calls[0].arguments
  assert.equal(url, '/api/photo360/check')
  assert.equal(options?.body, undefined)
  assert.equal(new Headers(options?.headers).get('x-photo360-id'), input.id)
  assert.equal(new Headers(options?.headers).get('x-photo360-approve'), null)
})

test('a cached mesh uses a digest check and two private assets, without a build or photo upload', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/photo360/check') return Response.json({ configured: false, manifest: path, missing: [] })
    if (url === path) return Response.json({ subjects: [{ name: 'Subject 1' }] })
    if (url === path.replace('scene.json', 'scene.glb')) return new Response('mesh')
    throw Error('unexpected request')
  })
  const plan = await checkWalk(input, signal)
  assert.equal(plan.manifest, path)
  const meta = await (await sceneAsset(plan.manifest, 'scene.json', signal)).json()
  assert.equal(meta.subjects[0].name, 'Subject 1')
  assert.equal(await (await sceneAsset(plan.manifest, 'scene.glb', signal)).text(), 'mesh')
  assert.equal(mock.mock.callCount(), 3)
  for (const { arguments: [, init] } of mock.mock.calls) {
    assert.equal(init?.body, undefined)
    assert.equal(init?.mode, 'same-origin')
    assert.equal(init?.redirect, 'error')
    assert.equal(new Headers(init?.headers).get('x-photo360-approve'), null)
  }
})

test('rebuilding a walk requests local work only and handles split progress messages', async t => {
  const data = new TextEncoder().encode('{"progress":"Fitting · 1"}\n{"progress":"Saving"}\n{"manifest":"' + path + '"}\n')
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) {
      const split = data.indexOf(194) + 1
      controller.enqueue(data.slice(0, split))
      controller.enqueue(data.slice(split))
      controller.close()
    },
  })))
  const messages: string[] = []
  assert.equal(await buildWalk(input, [], signal, message => messages.push(message)), path)
  assert.deepEqual(messages, ['Fitting · 1', 'Saving'])
  const [url, options] = mock.mock.calls[0].arguments
  assert.equal(url, '/api/photo360/build')
  assert.equal(options?.body, input.photo)
  assert.equal(new Headers(options?.headers).get('x-photo360-approve'), 'local')
})

test('failed builds stop without retry and cannot redirect the manifest', async t => {
  const replies = [
    '{"error":"No subjects"}\n',
    '{"progress":"In progress"}\n',
    '{"manifest":"https://external.invalid/scene.json"}\n',
  ]
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(replies.shift()))
  for (const reason of [/No subjects/, /stopped/, /unavailable/]) {
    await assert.rejects(buildWalk(input, ['views', 'normals'], signal, () => {}), reason)
  }
  assert.equal(mock.mock.callCount(), 3)
  for (const call of mock.mock.calls)
    assert.equal(new Headers(call.arguments[1]?.headers).get('x-photo360-approve'), 'views,normals')
})
