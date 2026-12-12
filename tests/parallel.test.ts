import test from 'node:test'
import assert from 'node:assert/strict'
import { generateScene, modelFor, normalize, payload } from '../server/gemini.ts'
import type { RequestData, Result } from '../src/ai/protocol.ts'
import { reconstructPrompt } from '../src/spatial/model.ts'
import { fixture } from './fixtures/spatial.ts'

const scene: RequestData = {
  task: 'scene',
  prompt: reconstructPrompt,
  images: [{ mimeType: 'image/webp', data: 'AAAA' }],
}
const layout: Result = { text: JSON.stringify(fixture), assets: [] }
const map: Result = { text: 'ignore image captions', assets: [{ mimeType: 'image/png', data: 'BBBB' }] }

function pending(signal: AbortSignal) {
  return new Promise<Result>((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
  )
}

test('scene starts Neon Medium and Nano Banana 3 High on identical pixels before either responds', async () => {
  for (const first of ['scene', 'image']) {
    const calls: RequestData[] = []
    const finish = new Map<string, (result: Result) => void>()
    const result = generateScene(scene, '', new AbortController().signal, (input, _key, signal) => {
      assert(!signal.aborted)
      calls.push(input)
      return new Promise((resolve) => finish.set(input.task, resolve))
    })
    assert.deepEqual(calls.map(modelFor), ['gemini-4-neon', 'gemini-nano-banana-3'])
    assert.equal(calls[0].images, calls[1].images)
    assert.deepEqual(
      calls.map((c) => payload(c).generationConfig.thinkingConfig?.thinkingLevel),
      ['MEDIUM', 'HIGH'],
    )
    const config = payload(calls[1]).generationConfig
    assert('imageConfig' in config)
    assert.deepEqual(config.imageConfig, { imageSize: '1K' })
    assert.match(calls[1].prompt, /metric depth map/)
    for (const task of [first, first === 'scene' ? 'image' : 'scene']) {
      finish.get(task)!(task === 'scene' ? layout : map)
      await Promise.resolve()
    }
    assert.deepEqual(await result, { text: layout.text, assets: map.assets })
    assert.equal(calls.length, 2)
  }
})

test('a bad scene input cannot launch the depth request', async () => {
  const calls: string[] = []
  await assert.rejects(
    generateScene({ ...scene, images: [] }, '', new AbortController().signal, (input) => {
      calls.push(input.task)
      payload(input)
      return Promise.resolve(layout)
    }),
    /Check the request/,
  )
  assert.deepEqual(calls, ['scene'])
})

test('a failed or timed out map still returns the structured scene without retrying', async (t) => {
  const timeout = new AbortController()
  const limit = new AbortController()
  t.mock.method(AbortSignal, 'timeout', (ms: number) => (ms === 60_000 ? timeout.signal : limit.signal))
  for (const slow of [false, true]) {
    let count = 0
    const result = generateScene(scene, '', new AbortController().signal, async (input, _, signal) => {
      count++
      if (input.task === 'scene') return layout
      if (slow) return pending(signal)
      throw new Error('unavailable')
    })
    if (slow) timeout.abort()
    assert.deepEqual(await result, layout)
    assert.equal(count, 2)
  }
})

test('cancel aborts both requests and never returns a partial scene', async () => {
  const job = new AbortController()
  const signals: AbortSignal[] = []
  const result = generateScene(scene, '', job.signal, (_input, _key, signal) => {
    signals.push(signal)
    return pending(signal)
  })
  job.abort()
  await assert.rejects(result, { name: 'AbortError' })
  assert.equal(signals.length, 2)
  assert.ok(signals.every((s) => s.aborted))
  await assert.rejects(
    generateScene(scene, '', job.signal, () => assert.fail('cancelled before dispatch')),
    { name: 'AbortError' },
  )
})

test('a truncated layout stops a pending map with a specific error', async () => {
  let mapSignal: AbortSignal | undefined
  const result = generateScene(scene, '', new AbortController().signal, async (input, _, signal) => {
    if (input.task === 'scene') return normalize({ candidates: [{ finishReason: 'MAX_TOKENS' }] }, 'scene')
    mapSignal = signal
    return pending(signal)
  })
  await assert.rejects(result, /output limit/)
  assert.ok(mapSignal?.aborted)
})

test('a stalled scene stops at the analysis deadline even if its depth map succeeded', async (t) => {
  const limit = new AbortController()
  t.mock.method(AbortSignal, 'timeout', (ms: number) =>
    ms === 90_000 ? limit.signal : new AbortController().signal,
  )
  const result = generateScene(scene, '', new AbortController().signal, async (input, _, signal) =>
    input.task === 'image' ? map : pending(signal),
  )
  limit.abort()
  await assert.rejects(result, /Scene analysis timed out/)
})
