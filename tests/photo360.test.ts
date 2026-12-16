import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import test, { type TestContext } from 'node:test'
import { photo360Api } from '../server/photo360.ts'

// A 64 × 64 solid-color JPEG. The tests never read user photos or credentials.
const jpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCABAAEADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAQF/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AmYDYWAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP/9k=',
  'base64',
)
const id = createHash('sha256').update(jpeg).digest('hex')
const stages = ['instances', 'views', 'normals', 'world']
const host = '127.0.0.1:5173'
const check = '/api/photo360/check'
const build = '/api/photo360/build'
const approval = { 'x-photo360-approve': stages.join(',') }
type Headers = Record<string, string | undefined>

// Exercise the real middleware and stream responses entirely in memory.
async function fixture(t: TestContext, configured = true) {
  const cache = await mkdtemp(join(tmpdir(), 'canvas-photo360-'))
  const predict = t.mock.fn(async () => { throw Error('Unexpected prediction') })
  const handler = photo360Api({
    root: process.cwd(), python: join(cache, 'no-worker'), cache,
    key: configured ? 'test-only' : undefined, predict,
  })
  t.after(async () => {
    await rm(cache, { force: true, recursive: true })
    assert.equal(predict.mock.callCount(), 0)
  })
  async function send(url: string, extra: Headers = {}, address = '127.0.0.1') {
    const body = url === build ? jpeg : Buffer.alloc(0)
    const post = url === check || url === build
    const request = Object.assign(Readable.from(body.length ? [body] : []), {
      method: post ? 'POST' : 'GET', url, socket: { remoteAddress: address },
      headers: {
        host, 'sec-fetch-site': 'same-origin',
        ...(post && { origin: 'http://' + host, 'x-photo360-id': id, 'content-length': String(body.length) }),
        ...(body.length && { 'content-type': 'image/jpeg' }),
        ...extra,
      },
    })
    const chunks: Buffer[] = []
    const headers = new Map<string, string>()
    const response = Object.assign(new Writable({
      write(chunk, _, cb) { chunks.push(Buffer.from(chunk)); cb() },
    }), {
      statusCode: 200,
      setHeader(name: string, value: string) { headers.set(name.toLowerCase(), String(value)) },
    })
    await handler(request as unknown as IncomingMessage, response as unknown as ServerResponse, () => {
      response.statusCode = 404
      response.end()
    })
    await finished(response)
    const data = Buffer.concat(chunks)
    assert(!data.includes('test-only'))
    return { status: response.statusCode, data, json: () => JSON.parse(data.toString()), headers }
  }
  return { send, cache, folder: join(cache, id) }
}

test('360° cache checks are read-only and restricted to a matching loopback origin', async t => {
  const { send, cache } = await fixture(t)
  const result = await send(check)
  assert.equal(result.status, 200)
  assert.deepEqual(result.json().missing, stages)
  assert.equal(result.json().configured, true)
  assert.equal(result.json().manifest, undefined)
  for (const extra of [
    { origin: undefined }, { origin: 'http://localhost:5173' },
    { host: '127.0.0.1.invalid', origin: 'http://127.0.0.1.invalid' },
    { 'x-photo360-id': '../' + id }, { 'x-photo360-id': id.substring(1) },
  ]) assert((await send(check, extra)).status >= 400)
  assert((await send(check, {}, '192.0.2.1')).status >= 400)
  assert.deepEqual(await readdir(cache), [])
})

test('360° build requires the exact photo and approval for all missing predictions', async t => {
  const { send, cache } = await fixture(t)
  for (const [extra, expected] of [
    [{}, 409],
    [{ 'x-photo360-approve': 'local' }, 409],
    [{ 'x-photo360-approve': 'instances,world' }, 409],
    [{ ...approval, 'x-photo360-id': '0'.repeat(64) }, 409],
    [{ ...approval, 'content-type': 'image/png' }, 415],
    [{ ...approval, origin: 'https://other.invalid' }, 403],
  ] as const) {
    const result = await send(build, extra)
    assert.equal(result.status, expected)
    assert(result.json().error)
  }
  assert.deepEqual(await readdir(cache), [])
})

test('360° preflight counts completed predictions only for the current photo', async t => {
  const { send, folder } = await fixture(t)
  await mkdir(folder)
  await writeFile(join(folder, 'instances.png'), 'complete')
  await writeFile(join(folder, 'world.png'), 'complete')
  await writeFile(join(folder, 'views.png.part'), 'interrupted')
  assert.deepEqual((await send(check)).json().missing, ['views', 'normals'])
  assert.deepEqual((await send(check, { 'x-photo360-id': '1'.repeat(64) })).json().missing, stages)
  // Neither an underspecified nor a stale full quote can issue a request.
  for (const stale of [{ 'x-photo360-approve': 'views' }, approval]) {
    const denied = await send(build, stale)
    assert.equal(denied.status, 409)
    assert(denied.json().error)
  }
})

test('360° missing credentials block new calls but allow private cached viewing', async t => {
  const { send, folder } = await fixture(t, false)
  assert.equal((await send(check)).json().configured, false)
  const denied = await send(build, approval)
  assert.equal(denied.status, 503)
  assert(denied.json().error)

  const scene = join(folder, 'scene')
  await mkdir(scene, { recursive: true })
  await writeFile(join(scene, 'scene.json'), '{}')
  assert.equal((await send(check)).json().manifest, undefined)
  await writeFile(join(scene, 'scene.glb'), 'cached mesh')
  await writeFile(join(folder, 'photo.jpg'), 'private photo')
  const { manifest } = (await send(check)).json()
  assert.equal(typeof manifest, 'string')
  assert(!manifest.includes(id))
  const metadata = await send(manifest)
  assert.equal(metadata.status, 200)
  assert.equal(metadata.headers.get('content-type'), 'application/json')
  assert.deepEqual(metadata.json(), {})
  await writeFile(join(scene, 'input-preview.png'), 'preview')
  const base = manifest.slice(0, manifest.lastIndexOf('/') + 1)
  const mesh = base + 'scene.glb'
  const result = await send(mesh)
  assert.equal(result.status, 200)
  assert.equal(result.data.toString(), 'cached mesh')
  assert.equal(result.headers.get('content-type'), 'model/gltf-binary')
  assert.match(result.headers.get('cache-control') ?? '', /no-store/)
  assert((await send(mesh, { origin: 'https://other.invalid' })).status >= 400)
  assert((await send(mesh, { 'sec-fetch-site': 'cross-site' })).status >= 400)
  assert((await send(mesh, {}, '192.0.2.1')).status >= 400)
  assert((await send('/api/photo360/view/01234567-89ab-4def-b012-3456789abcde/scene.glb')).status >= 400)
  for (const path of ['index.html', 'input-preview.png', 'photo.jpg', '../photo.jpg', '%2e%2e/photo.jpg', 'unlisted.glb']) {
    const denied = await send(base + path)
    assert(denied.status >= 400)
    assert(!denied.data.includes('private photo'))
  }
})
