import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const here = import.meta.dirname
const repo = resolve(here, '../../..')
if (!process.argv[2]) throw Error('Provide the directory containing the exported scene.')
const folder = resolve(process.argv[2])
const meta = await readFile(resolve(folder, 'scene.json'))
const metadata = JSON.parse(meta.toString('utf8'))
const glb = await readFile(resolve(folder, 'scene.glb'))
if (glb.readUInt32LE(0) !== 0x46546c67 || glb.readUInt32LE(4) !== 2 ||
  glb.readUInt32LE(8) !== glb.length || glb.readUInt32LE(16) !== 0x4e4f534a) {
  throw Error('Expected a complete binary glTF 2.0 document.')
}
const doc = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)))
for (const item of [...doc.buffers ?? [], ...doc.images ?? []]) {
  if (item.uri && !item.uri.startsWith('data:')) throw Error('Use an embedded asset for each glTF resource.')
}
if (!metadata.subjects || !metadata.eye || !metadata.target || !(metadata.aspect > 0) || !(metadata.fov > 0 && metadata.fov < 180)) {
  throw Error('Missing camera or subject metadata.')
}
const app = await build({
  absWorkingDir: here,
  entryPoints: ['viewer.js'],
  nodePaths: [resolve(repo, 'node_modules')],
  bundle: true,
  write: false,
  platform: 'browser',
  target: 'es2022',
  format: 'iife',
  minify: true,
  legalComments: 'inline',
  supported: { 'inline-script': true },
  metafile: true,
})
const blocked = Object.keys(app.metafile.inputs).filter(path =>
  path !== 'viewer.js' && !path.includes('/node_modules/three/'))
if (blocked.length) throw Error('Unexpected viewer dependencies ' + blocked.join(', '))

const photo = await readFile(resolve(folder, 'input-preview.png'), 'base64')
const template = await readFile(resolve(here, 'template.html'), 'utf8')
const license = await readFile(resolve(repo, 'node_modules/three/LICENSE'), 'utf8')
const sha = data => createHash('sha256').update(data).digest('hex')
const hashes = { glb: sha(glb), metadata: sha(meta), photo: sha(Buffer.from(photo, 'base64')) }
const html = [
  template,
  '<script type="application/json" id="hashes">' + JSON.stringify(hashes) + '</script>',
  '<script type="application/json" id="meta">' + JSON.stringify(metadata).replaceAll('<', '\\u003c') + '</script>',
  '<script type="application/octet-stream" id="scene">' + glb.toString('base64') + '</script>',
  '<script type="application/octet-stream" id="photo">' + photo + '</script>',
  '<!-- Three.js',
  license, '-->',
  '<script>' + app.outputFiles[0].text + '</script>',
  '</body></html>',
].join('\n')
const out = resolve(folder, 'inspect.html')
await writeFile(out, html)
console.log(out, (Buffer.byteLength(html) / (1024 ** 2)).toFixed(2), 'MiB')
