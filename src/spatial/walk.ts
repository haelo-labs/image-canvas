const endpoint = '/api/photo360/'
const stages = ['instances', 'views', 'normals', 'world'] as const
type Prediction = typeof stages[number]
export type WalkPlan = { missing: Prediction[]; viewer?: string; configured: boolean }
export type WalkInput = { photo: Blob; id: string }

export async function captureWalk(canvas: HTMLCanvasElement): Promise<WalkInput> {
  const photo = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
    blob => blob ? resolve(blob) : reject(new Error('Couldn’t read this photo. Try a smaller image.')),
    'image/jpeg', 0.96))
  const digest = await crypto.subtle.digest('SHA-256', await photo.arrayBuffer())
  const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  return { photo, id }
}

async function request(action: 'check' | 'build', input: WalkInput, signal: AbortSignal, approval?: string) {
  const headers = new Headers({ 'X-Photo360-Id': input.id })
  if (approval) headers.set('X-Photo360-Approve', approval)
  const response = await fetch(endpoint + action, {
    method: 'POST', headers, signal, cache: 'no-store', mode: 'same-origin', redirect: 'error',
    body: approval ? input.photo : undefined,
  })
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}))
    throw new Error(error || 'The local walkthrough server is unavailable.')
  }
  return response
}

function viewer(path: unknown) {
  if (typeof path !== 'string' || !/^\/api\/photo360\/view\/[\da-f-]{36}\/index\.html$/.test(path))
    throw new Error('The saved walkthrough is unavailable.')
  return path
}

export async function checkWalk(input: WalkInput, signal: AbortSignal): Promise<WalkPlan> {
  const plan = await (await request('check', input, signal)).json()
  if (!Array.isArray(plan.missing) || !plan.missing.every((task: Prediction) => stages.includes(task)))
    throw new Error('Couldn’t check the saved steps.')
  if (plan.viewer) viewer(plan.viewer)
  return plan
}

export async function buildWalk(input: WalkInput, missing: WalkPlan['missing'], signal: AbortSignal,
                                progress: (message: string) => void) {
  const response = await request('build', input, signal, missing.join(',') || 'local')
  if (!response.body) throw new Error('Couldn’t start the local build.')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) throw new Error('The local build stopped before saving the mesh.')
      const lines = (buffer + value).split('\n')
      buffer = lines.pop()!
      for (const line of lines) {
        const event = JSON.parse(line)
        if (event.error) throw new Error(event.error)
        if (event.viewer) return viewer(event.viewer)
        if (event.progress) progress(event.progress)
      }
    }
  } finally { await reader.cancel().catch(() => {}) }
}
