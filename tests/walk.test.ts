import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildWalk, checkWalk } from '../src/spatial/walk.ts'

const input = { id: 'a'.repeat(64), photo: new Blob(['photo'], { type: 'image/jpeg' }) }
const path = '/api/photo360/view/5da3d268-d38e-4825-995c-d0714d1f1081/index.html'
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

test('rebuilding a walk requests local work only and handles split progress messages', async t => {
  const data = new TextEncoder().encode('{"progress":"Fitting · 1"}\n{"progress":"Saving"}\n{"viewer":"' + path + '"}\n')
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

test('failed builds stop without retry and cannot redirect the viewer', async t => {
  const replies = [
    '{"error":"No subjects"}\n',
    '{"progress":"In progress"}\n',
    '{"viewer":"https://external.invalid/index.html"}\n',
  ]
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(replies.shift()))
  for (const reason of [/No subjects/, /stopped/, /unavailable/]) {
    await assert.rejects(buildWalk(input, ['views', 'normals'], signal, () => {}), reason)
  }
  assert.equal(mock.mock.callCount(), 3)
  for (const call of mock.mock.calls)
    assert.equal(new Headers(call.arguments[1]?.headers).get('x-photo360-approve'), 'views,normals')
})
