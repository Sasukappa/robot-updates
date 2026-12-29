import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { createApp } from '../src/app.js'
import { FAKE_AGENT_KEY, startFake } from '../src/fake-1claw.js'
import { makeFirmware } from '../src/fake-boards.js'
import { connect } from '../src/oneclaw.js'
import { findOffer } from '../src/releases.js'
import { openStore } from '../src/store.js'

const folder = mkdtempSync(join(tmpdir(), 'robot-updates-'))
const fake = await startFake()
const oneclaw = connect({ apiKey: FAKE_AGENT_KEY, url: fake.url })
after(() => { fake.close(); rmSync(folder, { recursive: true }) })

async function start({ store = openStore(mkdtempSync(join(folder, 'app-'))), ...options } = {}) {
  const app = createApp({ store, oneclaw, approveUrl: fake.url, patience: 0, ...options }).listen(0, '127.0.0.1')
  await once(app, 'listening')
  after(() => { app.closeAllConnections(); app.close() })
  return { store, home: `http://localhost:${app.address().port}` }
}

const { store, home } = await start()

async function call(method, path, body, base = home) {
  const bytes = Buffer.isBuffer(body)
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: body && { 'content-type': bytes ? 'application/octet-stream' : 'application/json' },
    body: bytes ? body : body && JSON.stringify(body),
  })
  return { status: response.status, ...await response.json() }
}

const { approvalId } = await call('GET', '/setup')
const sketch = options => makeFirmware({ robot: 'line-robot', approvalId, ...options })

async function ask(version, notes = 'Smoother turns') {
  const { file } = await call('POST', '/files', sketch({ version }))
  return call('POST', '/releases', { file, notes })
}

function answer({ id }, decision) {
  fake.decide(store.release(id).requestId, decision)
  return call('POST', `/releases/${id}/check`)
}

const ID = 'a4cf12f3c28d'
const board = { id: ID, robot: 'line-robot', version: 1, chip: 0, file: 'A'.repeat(43), note: '', seenAt: '2026-12-29T10:00:00.000Z' }

test('from the compiled file to a robot', async () => {
  store.saveBoard(board)
  const details = await call('POST', '/files', sketch({ version: 2, chip: 0 }))
  assert.equal(details.status, 200)
  assert.deepEqual([details.robot, details.version, details.chip, details.previous], ['line-robot', 2, 'ESP32', undefined])
  assert.match(details.code, /^[0-9A-F]{4}-[0-9A-F]{4}$/)

  const waiting = await call('POST', '/releases', { file: details.file, notes: ' Smoother turns ' })
  assert.equal(waiting.state, 'waiting')
  assert.equal(waiting.code, details.code)
  assert.equal((await call('GET', '/state')).approveUrl, fake.url)
  assert.equal((await call('POST', `/releases/${waiting.id}/check`)).state, 'waiting')

  const approved = await answer(waiting, 'approved')
  assert.equal(approved.state, 'approved')
  assert.equal(approved.approvedWith, 'session')

  const { robots } = await call('GET', '/state')
  assert.equal(robots.length, 1)
  const [{ robot, chip, releases, boards }] = robots
  assert.deepEqual([robot, chip, releases[0].version, releases[0].notes], ['line-robot', 'ESP32', 2, 'Smoother turns'])
  assert.deepEqual([boards[0].name, boards[0].approved, boards[0].next], ['Board C28D', false, 2])
})

test('a release can be stopped and offered again', async () => {
  const [{ id }] = store.releases()
  assert.equal(findOffer(board, store.releases()).version, 2)
  assert.equal((await call('PUT', `/releases/${id}`, { stopped: true })).stopped, true)
  assert.equal(findOffer(board, store.releases()), undefined)
  assert.equal((await call('PUT', `/releases/${id}`, { stopped: false })).stopped, false)
  assert.equal(findOffer(board, store.releases()).version, 2)

  const waiting = await ask(3)
  assert.equal((await call('PUT', `/releases/${waiting.id}`, { stopped: false })).status, 400, 'only after approval')
})

test('withdrawing asks 1claw what counts', async () => {
  const [waiting] = store.releases()
  fake.decide(waiting.requestId, 'approved') // a moment before the click
  assert.equal((await call('POST', `/releases/${waiting.id}/withdraw`)).state, 'approved')

  const next = await ask(4)
  assert.equal((await call('POST', `/releases/${next.id}/withdraw`)).state, 'cancelled')
})

test('a rejected version can be asked for again without the file', async () => {
  const { file, ...rejected } = await ask(5)
  assert.equal((await answer(rejected, 'rejected')).state, 'rejected')
  const again = await call('POST', '/releases', { file, notes: 'Now with an explanation' })
  assert.equal(again.state, 'waiting')
  assert.equal((await answer(again, 'approved')).state, 'approved')
})

test('an approval arrives even when the page is closed', async () => {
  const { store, home } = await start({ patience: 5 })
  const { file } = await call('POST', '/files', sketch({ version: 1 }), home)
  const { id } = await call('POST', '/releases', { file, notes: 'First version' }, home)
  fake.decide(store.release(id).requestId, 'approved')
  while (store.release(id).state === 'waiting') await setTimeout(50)
  assert.equal(store.release(id).state, 'approved')
})

test('requests from before a restart are looked after too', async () => {
  const { file } = await call('POST', '/files', sketch({ version: 6 }))
  const { id } = await call('POST', '/releases', { file, notes: 'Asked before the restart' })
  fake.decide(store.release(id).requestId, 'approved')
  await start({ store })
  while (store.release(id).state === 'waiting') await setTimeout(50)
  assert.equal(store.release(id).state, 'approved')
})

test('boards can be named and forgotten', async () => {
  assert.equal((await call('PUT', `/boards/${ID}`, { name: '  Red   robot ' })).name, 'Red robot')
  assert.equal(store.board(ID).name, 'Red robot')
  assert.equal((await call('PUT', `/boards/${ID}`, { name: '' })).name, 'Board C28D')
  assert.equal((await call('PUT', `/boards/${ID}`, { name: 'x'.repeat(41) })).status, 400)
  assert.equal((await call('PUT', '/boards/000000000000', { name: 'Ghost' })).status, 404)
  assert.equal((await call('DELETE', `/boards/${ID}`)).status, 200)
  assert.equal(store.board(ID), undefined)
})

test('mistakes get an explanation', async () => {
  const wrong = await call('POST', '/files', Buffer.from('hello'))
  assert.equal(wrong.status, 400)
  assert.match(wrong.error, /ends in \.ino\.bin/)
  assert.equal((await call('POST', '/files', Buffer.alloc(17 * 1024 * 1024))).status, 413)
  assert.equal((await call('POST', '/releases/aaaaaaaa/check')).status, 404)
  assert.equal((await call('GET', '/nothing')).status, 404)
  assert.equal((await call('POST', '/sample')).status, 404, 'only in the demo')

  const broken = await fetch(`${home}/api/releases`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' })
  assert.equal(broken.status, 400)
})

test('without a 1claw key, the page still opens and says what is missing', async () => {
  const { home } = await start({ oneclaw: null })
  assert.equal((await call('GET', '/state', undefined, home)).ready, false)
  assert.equal((await call('GET', '/setup', undefined, home)).approvalId, undefined)
  const { status, error } = await call('POST', '/files', sketch({ version: 2 }), home)
  assert.equal(status, 400)
  assert.match(error, /\.env/)
})

test('the setup page knows the laptop\'s addresses', async () => {
  const { approvalId, addresses } = await call('GET', '/setup')
  assert.match(approvalId, /^[0-9a-f-]{36}\.[\w-]{43}$/)
  for (const address of addresses) assert.match(address, /^\d+(\.\d+){3}$/)
  assert.equal(addresses.includes('127.0.0.1'), false)
})

// fetch() doesn't allow a different Host header.
function status(headers, path = '/api/state', method = 'GET') {
  return new Promise((resolve, reject) => {
    httpRequest(`${home}${path}`, { method, headers }, response => { response.resume(); resolve(response.statusCode) }).on('error', reject).end()
  })
}

test('other websites and other computers are turned away', async () => {
  const { host } = new URL(home)
  assert.equal(await status({ host }), 200)
  assert.equal(await status({ host: 'evil.example' }), 403)
  assert.equal(await status({ host, origin: 'https://evil.example' }), 403)
  assert.equal(await status({ host, origin: 'null' }), 403)
  assert.equal(await status({ host, origin: `http://${host}` }), 200)
})

test('only the page itself is served', async () => {
  const page = await fetch(`${home}/`)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type'), /html/)
  for (const path of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/data/setup.json', '/app.js.map']) {
    assert.equal(await status({ host: new URL(home).host }, path), 404, path)
  }
})
