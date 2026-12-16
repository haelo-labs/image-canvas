import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dimensions } from '../src/document/raster.ts'
import { Failure } from './google.ts'
import { closestAspect, generatePrediction, type Stage } from './photo360Gemini.ts'

export interface WalkConfig {
  root: string
  python: string
  cache: string
  key?: string
  predict?: typeof generatePrediction
}

// Test the segmentation and multi-view result before spending on the background.
const order: Stage[] = ['instances', 'views', 'normals', 'world']
const messages = {
  instances: 'Separating visible objects',
  views: 'Generating four views of each subject',
  normals: 'Estimating surface directions',
  world: 'Generating the surrounding panorama',
}

export function remaining(folder: string) {
  return order.filter(stage => !existsSync(join(folder, stage + '.png')))
}

export function complete(folder: string) {
  return ['scene.glb', 'scene.json', 'input-preview.png'].every(file => existsSync(join(folder, 'scene', file)))
}

async function save(file: string, bytes: Buffer) {
  await writeFile(file + '.part', bytes, { mode: 0o600 })
  await rename(file + '.part', file)
}

function diagnostic(log: string) {
  if (log.includes('ModuleNotFoundError') || log.includes('ImportError'))
    return 'Install the Python dependencies in scripts/photo360/requirements.txt and restart the local app.'
  if (log.includes('Cannot identify any freestanding foreground'))
    return 'No distinct foreground subject was detected. Try a photo with a clear outline and visible ground.'
  if (/chroma|orthographic view|sheet margin|volume aspect/.test(log))
    return 'The generated angles could not be separated into usable views. Try a clearer subject or a different crop.'
  if (/align|framing|dimensions|prediction aspect|frame would contain/.test(log))
    return 'The maps could not be aligned with this photo. Try a less extreme crop.'
  if (/No valid grounded|Insufficient mask/.test(log))
    return 'A subject could not be placed reliably on the ground. Try a wider crop.'
  return 'Couldn’t reconstruct this scene. Try a clearer foreground and a level view.'
}

function worker(config: WalkConfig, script: string, args: string[], signal: AbortSignal,
                report: (text: string) => void) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const child = spawn(config.python, ['-B', '-u', join(config.root, 'scripts/photo360', script), ...args], {
      stdio: ['ignore', 'pipe', 'pipe'], signal,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, PYTHONNOUSERSITE: '1' },
    })
    let err = '', pending = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { err = (err + chunk).slice(-2000) })
    child.stdout.setEncoding('utf8').on('data', chunk => {
      const lines = (pending + chunk).split('\n')
      pending = lines.pop()!
      for (const line of lines) {
        const match = /^(\d+) .* (\d+) triangles /.exec(line)
        if (match) report('Fitted subject ' + (Number(match[1]) + 1) + ' · ' + Number(match[2]).toLocaleString('en-US') + ' triangles')
      }
    })
    let failed = false
    child.on('error', () => { failed = true })
    child.on('close', code => {
      if (signal.aborted) reject(signal.reason)
      else if (failed) reject(new Failure(503, 'Python is unavailable. Check PHOTO360_PYTHON and restart the local app.'))
      else if (code !== 0) reject(new Failure(422, diagnostic(err)))
      else resolve()
    })
  })
}

export async function buildWalk(config: WalkConfig, folder: string, jpeg: Buffer, stages: Stage[],
                                signal: AbortSignal, report: (text: string) => void) {
  const { width, height } = dimensions(jpeg)
  const aspect = closestAspect(width, height)
  const file = (name: string) => join(folder, name)
  const run = (script: string, ...args: string[]) => worker(config, script, args, signal, report)
  const prepare = (stage: string) => run('prepare.py', '--output', folder, '--aspect', aspect, '--stage', stage)
  const base = ['--photo', file('photo.jpg'), '--instances', file('instances.png')]
  report('Preparing the photograph locally')
  await mkdir(folder, { recursive: true, mode: 0o700 })
  if (!existsSync(file('photo.jpg')) || (stages.length && !existsSync(file('source.jpg')))) {
    await save(file('input.jpg'), jpeg)
    try { await prepare('source') } finally { await rm(file('input.jpg'), { force: true }) }
  }
  if (stages.length) {
    // Import all native dependencies before issuing even the first paid request.
    await run('build.py', '--help')
    const source = await readFile(file('source.jpg'))
    for (const [i, stage] of stages.entries()) {
      signal.throwIfAborted()
      let guide: Buffer | undefined
      let ratio = stage === 'world' ? '16:9' : aspect
      let promptFile = join(config.root, 'scripts/photo360', stage + '.txt')
      if (stage === 'views') {
        report('Grouping subjects locally')
        await run('build.py', ...base, '--output', folder, '--guide-only')
        guide = await readFile(file('references.png'))
        const strip = dimensions(guide)
        ratio = closestAspect(4, strip.height / strip.width)
        promptFile = file('views-prompt.txt')
      }
      const prompt = await readFile(promptFile, 'utf8')
      signal.throwIfAborted()
      report('Gemini ' + (i + 1) + ' of ' + stages.length + ' · ' + messages[stage])
      const data = await (config.predict ?? generatePrediction)({ stage, prompt, source, guide, aspect: ratio }, config.key!, signal)
      if (stage === 'instances' || stage === 'normals') {
        const raw = file(stage + '.raw.png')
        await save(raw, data)
        await prepare(stage)
        await rm(raw, { force: true })
      } else if (stage === 'views') {
        report('Checking the generated angles locally')
        await save(file('views.raw.png'), data)
        await run('build.py', ...base, '--output', folder, '--views', file('views.raw.png'), '--check-views')
        await rename(file('views.raw.png'), file('views.png'))
      } else {
        await save(file(stage + '.png'), data)
      }
    }
  }
  signal.throwIfAborted()
  report('Fitting closed meshes and building the surroundings locally')
  const temp = await mkdtemp(file('build-'))
  try {
    await run('build.py', ...base, '--views', file('views.png'), '--world', file('world.png'),
      '--normals', file('normals.png'), '--output', temp)
    signal.throwIfAborted()
    const previous = file('scene')
    const backup = temp + '-old'
    const replace = existsSync(previous)
    if (replace) await rename(previous, backup)
    try { await rename(temp, previous) } catch (error) {
      if (replace) await rename(backup, previous)
      throw error
    }
    if (replace) await rm(backup, { recursive: true, force: true })
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
