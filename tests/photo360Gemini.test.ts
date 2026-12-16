import assert from 'node:assert/strict'
import test from 'node:test'
import { Failure } from '../server/google.ts'
import { closestAspect, generatePrediction, type Prediction } from '../server/photo360Gemini.ts'

const source = Buffer.from('ffd8ffc0000b080003000201011100ffd9', 'hex')
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
const image = { type: 'image', mime_type: 'image/png', data: png.toString('base64') }
const completed = {
  status: 'completed',
  steps: [
    { type: 'processing_result', content: [{ ...image, data: 'ignored' }] },
    { type: 'model_output', content: [image] },
  ],
}
const input: Prediction = { stage: 'instances', source, aspect: '2:3', prompt: 'Estimate instance colors' }
const signal = new AbortController().signal

test('360° ratios follow the photo or the four-column guide in either orientation', () => {
  assert.equal(closestAspect(3264, 4896), '2:3')
  assert.equal(closestAspect(4, 6), '2:3')
  assert.equal(closestAspect(4, 1), '4:1')
  assert.equal(closestAspect(4, 3), '4:3')
  assert.equal(closestAspect(401, 502), '4:5')
  assert.throws(() => closestAspect(1, 0), Failure)
})

test('360° stages make one high-reasoning interaction each and only send the guide for views', async t => {
  const calls = t.mock.method(globalThis, 'fetch', async () => Response.json(completed))
  for (const stage of ['instances', 'normals', 'world', 'views'] as const) {
    const aspect = stage === 'world' ? '16:9' : '2:3'
    const guide = stage === 'views' ? png : undefined
    const result = await generatePrediction({ ...input, stage, guide, aspect }, 'test-only', signal)
    assert.deepEqual(result, png)
    const [url, options] = calls.mock.calls.at(-1)!.arguments
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/interactions')
    assert.equal(options?.method, 'POST')
    assert.equal(options?.redirect, 'error')
    const headers = new Headers(options?.headers)
    assert.equal(headers.get('api-revision'), '2026-05-20')
    assert.equal(headers.get('x-goog-api-key'), 'test-only')
    assert.deepEqual(JSON.parse(String(options?.body)), {
      model: 'gemini-nano-banana-3', store: false,
      input: [
        { type: 'image', mime_type: 'image/jpeg', data: source.toString('base64') },
        ...(guide ? [image] : []),
        { type: 'text', text: input.prompt },
      ],
      generation_config: { thinking_level: 'high' },
      response_format: {
        type: 'image', mime_type: 'image/png', aspect_ratio: aspect,
        image_size: stage === 'instances' || stage === 'normals' ? '2K' : '4K',
      },
    })
  }
  assert.equal(calls.mock.callCount(), 4)
})

test('360° invalid inputs and pre-canceled stages never leave the server', async t => {
  const calls = t.mock.method(globalThis, 'fetch', async () => Response.json(completed))
  for (const change of [
    { stage: 'views' as const }, { guide: png }, { source: png }, { aspect: '13:37' }, { prompt: '' },
  ]) await assert.rejects(generatePrediction({ ...input, ...change }, 'test-only', signal), Failure)
  await assert.rejects(generatePrediction(input, '', signal), Failure)
  await assert.rejects(generatePrediction(input, 'test-only', AbortSignal.abort()), Failure)
  assert.equal(calls.mock.callCount(), 0)
})

test('360° transport rejects broken or excessive replies without leaking upstream data or retrying', async t => {
  const attempts = [
    () => new Response('private upstream detail', { status: 429 }),
    () => new Response('private upstream detail'),
    () => new Response('{}', { headers: { 'content-length': '999999999' } }),
    () => Response.json({ ...completed, status: 'failed' }),
    () => Response.json({ status: 'completed', steps: [completed.steps[0]] }),
    () => Response.json({ status: 'completed', steps: [
      { type: 'model_output', content: [{ ...image, data: png.subarray(0, -1).toString('base64') }] },
    ] }),
    () => { throw new Error('private upstream detail') },
  ]
  let index = 0
  const calls = t.mock.method(globalThis, 'fetch', async () => attempts[index]())
  for (; index < attempts.length; index++) {
    await assert.rejects(generatePrediction(input, 'test-only', signal), error => {
      assert(error instanceof Failure)
      assert.equal(error.status, index === 0 ? 429 : 502)
      assert.doesNotMatch(error.message, /test-only|private upstream detail/)
      return true
    })
    assert.equal(calls.mock.callCount(), index + 1)
  }
})
