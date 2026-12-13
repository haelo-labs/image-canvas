// Generate a self-contained Sites Worker in a separate, disposable checkout.
// Keep dist/ usable by ordinary static hosts and never copy repo / env files.
import { build } from 'vite'
import { readFile, readdir, mkdir, writeFile, copyFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { resolve, extname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const checkout = process.argv[2]
if (!checkout || resolve(checkout) === process.cwd()) throw Error('Supply the separate Sites checkout directory.')
const manifestPath = join(checkout, '.openai', 'hosting.json')
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
if (!manifest.project_id || manifest.static || (manifest.d1 && manifest.d1 !== 'DB')) throw Error('Check the Sites manifest.')
manifest.d1 = 'DB'

const types = {
  '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.zip': 'application/zip', '.jpg': 'image/jpeg',
}
const files = {}
for (const path of ['preview.jpg', ...(await readdir('dist/assets')).map(file => 'assets/' + file)]) {
  const type = types[extname(path)]
  if (!type || !/^[\w.\/-]+$/.test(path)) throw Error('Unexpected public asset')
  const original = await readFile('dist/' + path)
  const compressed = type.startsWith('text/')
  const data = compressed ? gzipSync(original, {level: 9}) : original
  files['/' + path] = [type, data.toString('base64'), compressed]
}

const html = await readFile('dist/index.html', 'utf8')
const result = await build({
  configFile: false, publicDir: false, envFile: false,
  build: { write: false, target: 'es2022', minify: true,
    lib: { entry: 'server/site.ts', formats: ['es'], fileName: 'index' } },
})
const [{output}] = Array.isArray(result) ? result : [result]
if (output.length !== 1 || output[0].imports.length) throw Error('Expected a standalone Worker.')
const worker = 'const EDITOR_HTML=' + JSON.stringify(html) + ',EDITOR_FILES=' + JSON.stringify(files) + ';\n' + output[0].code
// Check both the compressed package and the uncompressed editor resources below.
const unsafe = /GEMINI_API_KEY|AIza[0-9A-Za-z_-]{35}|-----BEGIN [\w ]*PRIVATE KEY-----/
if (unsafe.test(worker)) throw Error('Possible private configuration in the Worker.')
const metadata = JSON.stringify(manifest, null, 2) + '\n'
for (const path of ['dist/server', 'dist/.openai/drizzle', 'drizzle'])
  await mkdir(join(checkout, path), {recursive: true})
for (const file of await readdir('drizzle')) {
  if (!/^\d+_\w+\.sql$/.test(file)) throw Error('Unexpected migration filename.')
  for (const dir of ['drizzle', 'dist/.openai/drizzle']) await copyFile(join('drizzle',file), join(checkout,dir,file))
}
await writeFile(manifestPath, metadata)
await writeFile(join(checkout, 'dist/.openai/hosting.json'), metadata)
await writeFile(join(checkout, 'dist/server/index.js'), worker)
await copyFile('LICENSE', join(checkout, 'LICENSE'))

// Exercise the actual production handler with no credentials or hosted database.
const {default: site} = await import(pathToFileURL(join(checkout, 'dist/server/index.js')).href)
const get = (path, method = 'GET') => site.fetch(new Request('https://imagecanvas.app' + path, { method }), {})
for (const path of ['/', ...Object.keys(files)]) {
  const res = await get(path)
  assert.equal(res.status, 200, path)
  const bytes = Buffer.from(await res.arrayBuffer())
  const original = await readFile(path === '/' ? 'dist/index.html' : 'dist' + path)
  assert(bytes.equals(original), 'Unexpected output for ' + path)
  if (unsafe.test(bytes.toString('latin1')) || bytes.includes('DASHBOARD_OWNER_EMAIL'))
    throw Error('Possible private configuration in ' + path)
  if (path === '/') {
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/)
    assert.match(res.headers.get('cache-control'), /no-store/)
    assert(!bytes.includes('name="canvas-metrics"'))
  }
}
for (const path of ['/admin', '/api/metrics', '/api/metrics/start'])
  assert.equal((await get(path, path === '/admin' ? 'GET' : 'POST')).status, 403, path)
for (const path of ['/api/canvas', '/tests/browser.html', '/.env.local', '/.openai/hosting.json', '/server/index.js'])
  assert.equal((await get(path)).status, 404, path)
console.log('Packaged', Object.keys(files).length, 'assets. Worker gzip bytes:', gzipSync(worker).length)
