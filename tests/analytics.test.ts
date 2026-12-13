import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { source, validMetric, count, startMetrics, stopMetrics, measure } from '../src/metrics.ts'
import { collect, enabled, report, type Database, type Env, type Statement } from '../server/metrics.ts'
import worker from '../server/site.ts'
import type { Row } from '../server/report.ts'

const origin = 'https://imagecanvas.app'
const viewer = {'oai-authenticated-user-id':'visitor','oai-authenticated-user-email':'other@example.test'}
const owner = {'oai-authenticated-user-id':'owner','oai-authenticated-user-email':'owner@example.test'}
const sql = readFileSync(new URL('../drizzle/0000_metrics.sql',import.meta.url), 'utf8')

// Exercise real SQLite statements, including the two writes in one transaction.
// D1 production storage is never addressed by these tests.
class Local implements Database {
  db: DatabaseSync
  constructor(path = ':memory:') { this.db = new DatabaseSync(path) }
  prepare(sql: string) {
    const statement = this.db.prepare(sql)
    let params: (number|string)[] = []
    return {
      bind(...args: (number|string)[]) { params = args; return this },
      async all() { return {results: statement.all(...params) as unknown as Row[]} },
    }
  }
  async batch(statements: Statement[]) {
    this.db.exec('BEGIN')
    try {
      const results = await Promise.all(statements.map(s => s.all()))
      this.db.exec('COMMIT')
      return results
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
}
function env(db: Local): Env { return { DB: db, METRICS: 'on', DASHBOARD_OWNER_EMAIL: owner['oai-authenticated-user-email'] } }
const submit = (body: object, page?: string, headers = {}) => new Request(origin + '/api/metrics' + (page ? '' : '/start'), {
  method:'POST', headers: {origin, 'content-type':'application/json', 'cf-connecting-ip':'192.0.2.23',
    ...(page && {'x-canvas-page':page}), ...headers}, body: JSON.stringify(body),
})
const admin = (headers = {}, range = '7') => new Request(origin+'/admin?range='+range, {headers})

test('analytics limits acquisition to named sources and accepts no arbitrary content or counters', () => {
  assert.equal(source('https://github.com/x?private=123',''), 'source.github')
  assert.equal(source('https://t.co/opaque',''), 'source.x')
  assert.equal(source('https://x.com.evil.example','?code=secret'), 'source.other')
  assert.equal(source('','?utm_source=twitter&email=unknown'), 'source.x')
  assert.equal(source('','?utm_source=person'), 'source.direct')
  for (const bad of [null,{name:'prompt'}, {name:'import', total:100}, {name:'settings', ip:'a'},
    {name:'request.plan', result:'secret', bucket:2}, {name:'scene',result:'quota',bucket:10000},
    {name:'scene', result:'quota', bucket:1.5}, {name:'generate',result:'success',bucket:1,key:'no'}])
    assert(!validMetric(bad))
  assert(validMetric({name:'validation',result:'credential',bucket:0}))
})

test('owner verification is server-side, fails closed, and returns no shared-cacheable dashboard', async () => {
  const db = new Local()
  const config = env(db)
  for (const headers of [{},viewer,{'oai-authenticated-user-email':owner['oai-authenticated-user-email']},
    {authorization:'Bearer made-up'}, {'oai-authenticated-user-id':'owner'}]) {
    const res = await report(admin(headers),config)
    assert.equal(res.status,403)
    assert.match(res.headers.get('cache-control')!,/no-store/)
    assert.doesNotMatch(await res.text(), /Connected|Analytics|Sample opened/)
  }
  assert.equal((await report(admin(owner),{DB:db})).status,403)
  assert.equal((await report(admin(owner,'2'),config)).status,400)
  assert.equal((await worker.fetch(admin(owner),config)).status,503)
  assert.equal((await worker.fetch(new Request(origin+'/api/canvas',{method:'POST'}), config)).status,405)
  db.db.close()
})

test('analytics collection excludes private preview, localhost, owner and cross-site or malformed submissions', async () => {
  const db = new Local()
  const config = env(db)
  assert(!enabled(new URL('https://preview.chatgpt.site'),config))
  assert(!enabled(new URL('http://127.0.0.1:5187'),config))
  assert(!enabled(new URL(origin),{DB:db}))
  assert.equal((await collect(submit({}),{DB:db})).status,403)
  for (const h of [owner, {origin:'https://example.test'}, {'sec-fetch-site':'cross-site'}, {'content-type':'text/plain'},
    {'dnt':'1'}, {'sec-gpc':'1'}]) assert.equal((await collect(submit({},undefined,h),config)).status,403)
  assert.equal((await collect(submit({name:'sensitive'.repeat(65)}),config)).status,400)
  assert.equal((await collect(submit({seq:1,metric:{name:'import',key:'test'}},crypto.randomUUID()),config)).status,400)
  db.db.close()
})

test('atomic daily aggregation rejects replays, survives reopen and matches dashboard ranges and percentiles', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'canvas-test-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  const filename = join(dir,'test.sqlite')
  let db = new Local(filename)
  db.db.exec(sql)
  const ticket = await (await collect(submit({}),env(db))).text()
  const send = async (seq: number, metric: object, token = ticket) =>
    assert.equal((await collect(submit({seq, metric}, token),env(db))).status,204)
  await send(1,{name:'sample'})
  await send(1,{name:'sample'})
  await send(2,{name:'layers',result:'success',bucket:3})
  await send(2,{name:'layers',result:'success',bucket:3})
  await send(3,{name:'scene',result:'quota',bucket:2})
  await send(4,{name:'request.layers',result:'success',bucket:2})
  await send(5,{name:'validation',result:'credential',bucket:2})
  await send(6,{name:'sample'},crypto.randomUUID())
  db.db.exec("INSERT INTO daily_metrics VALUES ('2020-01-01','import','',-1,4)")
  db.db.close()
  db = new Local(filename)
  t.after(() => db.db.close())
  await send(5,{name:'layers',result:'success',bucket:3})
  const daily = db.db.prepare('SELECT * FROM daily_metrics').all()
  assert.equal(daily.length,6)
  assert.equal(daily.find(row => row.name === 'sample')?.total,1)
  assert.equal(daily.find(row => row.name === 'layers')?.total,1)
  const saved = JSON.stringify([daily,db.db.prepare('SELECT * FROM write_guards').all()])
  for (const value of [ticket, '192.0.2.23', 'example.test', 'prompt','email','imageData']) assert(!saved.includes(value))
  for (const range of ['1','7','30','all']) {
    const res = await report(admin(owner,range),env(db))
    assert.equal(res.status,200)
    assert.match(res.headers.get('cache-control')!,/private, no-store/)
    const html = await res.text()
    assert(html.includes('AI completed<strong>1'))
    assert(html.includes('AI failed<strong>1'))
    assert(html.includes('Imported<strong>' + (range === 'all' ? 4 : 0)))
    assert(html.includes('50.0%'))
    assert(html.includes('≤10s'))
    assert(html.includes('quota<strong>1'))
    assert(html.includes('Validation failures<strong>1'))
  }
  db.db.exec('UPDATE write_guards SET expires = 1')
  await send(7,{name:'sample'})
  assert.equal(db.db.prepare("SELECT total FROM daily_metrics WHERE name='sample'").get()?.total,1)
  await collect(submit({}),env(db))
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM write_guards').get()?.n,1)
})

test('heavy anonymous bursts are rejected before writes and private report routes are unaffected', async t => {
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const db = new Local()
  db.db.exec(sql)
  let limited = 0
  for (let i=0;i<15;i++) {
    const res = await collect(submit({},undefined,{'cf-connecting-ip':'192.0.2.98'}),env(db))
    if (res.status===429) limited++
  }
  assert.equal(limited,3)
  assert.equal((await report(admin(owner),env(db))).status,200)
  db.db.close()
})

function mockBrowser(t: import('node:test').TestContext, referrer = '') {
  const before = Object.getOwnPropertyDescriptors(globalThis)
  for (const [k,v] of Object.entries({document:{querySelector:()=>({}),referrer},location:{origin,search:''},navigator:{}})) {
    Object.defineProperty(globalThis,k,{value:v,configurable:true})
    t.after(() => {
      if (before[k]) Object.defineProperty(globalThis,k,before[k])
      else Reflect.deleteProperty(globalThis,k)
    })
  }
  t.after(stopMetrics)
}

test('lost analytics requests never block editing or trigger retries', async t => {
  mockBrowser(t)
  let calls = 0
  t.mock.method(globalThis,'fetch',async () => {
    if (++calls === 1) return new Response(crypto.randomUUID())
    throw new Error('dropped')
  })
  startMetrics()
  count('sample')
  const result = await measure('edit',new AbortController().signal,async () => 'edited')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(result,'edited')
  assert.equal(calls,5)
})

test('client events flow through the collector to the owner report without recording private inputs', async t => {
  mockBrowser(t, 'https://github.com/private/path?detail=secret')
  // An independent editor page gets its own sequence and first-success flag.
  const page = await import('../src/metrics.ts?integration' as string) as typeof import('../src/metrics.ts')
  t.after(page.stopMetrics)
  const db = new Local()
  db.db.exec(sql)
  t.after(() => db.db.close())
  const config = env(db)
  const writes: string[] = []
  let finish!: () => void
  let fail!: (error: unknown) => void
  const completed = new Promise<void>((resolve, reject) => { finish = resolve; fail = reject })
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    try {
      const request = new Request(origin + path, init)
      request.headers.set('origin', origin)
      const response = await worker.fetch(request, config)
      assert(response.ok)
      const body = String(init.body)
      writes.push(body)
      if (JSON.parse(body).metric?.name === 'export') finish()
      return response
    } catch (e) {
      fail(e)
      throw e
    }
  })
  page.startMetrics()
  page.count('import')
  page.count('settings')
  page.count('connect')
  const signal = new AbortController().signal
  await page.measure('validation', signal, async () => 'secret')
  await page.measure('scene', signal, async () => {
    await page.measure('request.scene', signal, async () => 'secret')
    await page.measure('request.image', signal, async () => 'secret')
  })
  await page.measure('edit', signal, async () => 'secret')
  await assert.rejects(page.measure('edit', signal, async () => { throw new Error('quota secret') }))
  page.count('export')
  await completed
  assert.doesNotMatch(writes.join(''), /private|secret|github\.com/)
  const html = await (await worker.fetch(admin(owner), config)).text()
  for (const pair of ['GitHub<strong>1','Connected<strong>1','First AI per page<strong>1',
    'AI completed<strong>2', 'AI failed<strong>1','Exported<strong>1','quota<strong>1',
    'Google requests</th><td>2</td><td>2</td>']) assert(html.includes(pair), pair)
})
