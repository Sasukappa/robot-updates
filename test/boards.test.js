import assert from 'node:assert/strict'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { answerSearches, createBoardServer, describeBoard } from '../src/boards.js'
import { FAKE_AGENT_KEY, startFake } from '../src/fake-1claw.js'
import { makeFirmware } from '../src/fake-boards.js'
import { connect } from '../src/oneclaw.js'
import { approvalId, requestRelease, updateRelease, upload } from '../src/releases.js'
import { openStore } from '../src/store.js'

const fake = await startFake()
const oneclaw = connect({ apiKey: FAKE_AGENT_KEY, url: fake.url })
const folder = mkdtempSync(join(tmpdir(), 'robot-updates-'))
let store, server, home

beforeEach(async () => {
  server?.closeAllConnections()
  server?.close()
  store = openStore(mkdtempSync(join(folder, 'test-')))
  server = createBoardServer({ store }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  home = `http://127.0.0.1:${server.address().port}`
})
after(() => { server.closeAllConnections(); server.close(); fake.close(); rmSync(folder, { recursive: true }) })

async function release(version, decision = 'approved') {
  const bytes = makeFirmware({ robot: 'line-robot', version, approvalId: await approvalId({ store, oneclaw }) })
  const { file } = await upload(bytes, { store, oneclaw })
  const waiting = await requestRelease({ file, notes: 'Smoother turns' }, { store, oneclaw })
  if (decision) fake.decide(waiting.requestId, decision)
  return { bytes, ...await updateRelease(waiting, { store, oneclaw, wait: 0 }) }
}

const ID = 'a4cf12f3c28d'
const report = { board: ID, robot: 'line-robot', version: 1, chip: 0, file: 'A'.repeat(43), note: '' }

function check(changes) {
  const lines = Object.entries({ ...report, ...changes }).map(([name, value]) => `${name}=${value}`)
  return fetch(`${home}/check`, { method: 'POST', body: lines.join('\n') })
}

test('a board that checks in shows up, and hears nothing when it is up to date', async () => {
  const reply = await check()
  assert.equal(reply.status, 204)
  const { seenAt, ...board } = store.board(ID)
  assert.deepEqual(board, { id: ID, robot: 'line-robot', version: 1, chip: 0, file: report.file, note: '' })
  assert.ok(Date.now() - new Date(seenAt) < 5000)
})

test('a board gets the receipt first, then the file', async () => {
  const { bytes, receipt, file } = await release(2)
  const reply = await check()
  assert.equal(reply.status, 200)
  assert.equal(await reply.text(), receipt)

  const download = await fetch(`${home}/files/${file}?board=${ID}`)
  assert.equal(download.headers.get('content-length'), String(bytes.length))
  assert.ok(Buffer.from(await download.arrayBuffer()).equals(bytes))
  assert.equal(store.board(ID).installing, 2)

  assert.equal((await check({ version: 2, file })).status, 204)
  assert.equal(store.board(ID).installing, undefined)
})

test('files that nobody approved stay private', async () => {
  const waiting = await release(2, null)
  const rejected = await release(3, 'rejected')
  const stopped = await release(4)
  store.saveRelease({ ...stopped, stopped: true })
  for (const file of [waiting.file, rejected.file, stopped.file, 'A'.repeat(43), '..%2f..%2fsetup', '']) {
    assert.equal((await fetch(`${home}/files/${file}`)).status, 404, file)
  }
  assert.equal((await check()).status, 204)
})

test('boards can do nothing else', async () => {
  for (const path of ['/', '/api/state', '/check', '/files', '/data/setup.json', '//', '/files/%']) {
    assert.equal((await fetch(home + path)).status, 404, path)
  }
  assert.equal((await fetch(`${home}/files/x`, { method: 'DELETE' })).status, 404)
})

test('nonsense is refused and not remembered', async () => {
  const nonsense = [
    { board: '../../x' }, { board: '' }, { board: '__proto__' }, { robot: '' }, { robot: 'x'.repeat(65) }, { version: 'two' },
    { version: -1 }, { version: 1.5 }, { chip: 'big' }, { file: '<script>' },
  ]
  for (const changes of nonsense) assert.equal((await check(changes)).status, 400, JSON.stringify(changes))
  assert.equal((await fetch(`${home}/check`, { method: 'POST', body: 'hello' })).status, 400)
  assert.equal((await check({ note: 'x'.repeat(5000) })).status, 400)
  assert.deepEqual(store.boards(), [])
})

test('made-up board names do not reach the saved boards', async () => {
  const { file } = await release(2)
  for (const board of ['constructor', '__proto__', '', ID]) {
    assert.equal((await fetch(`${home}/files/${file}?board=${board}`)).status, 200)
  }
  assert.deepEqual(store.boards(), [])
})

test('a name given on the page survives the next check', async () => {
  await check()
  store.saveBoard({ ...store.board(ID), name: 'Red robot' })
  await check({ note: 'No room for updates' })
  const { name, note } = store.board(ID)
  assert.deepEqual({ name, note }, { name: 'Red robot', note: 'No room for updates' })
})

test('a flood of pretend boards is cut off', async () => {
  for (let i = 0; i < 230; i += 10) {
    await Promise.all(Array.from({ length: 10 }, (_, n) => check({ board: (i + n).toString(16).padStart(12, '0') })))
  }
  assert.equal(store.boards().length, 200)
})

test('the page can tell approved files from others', async () => {
  const { file, id } = await release(2)
  const describe = changes => {
    const { approved, next, release } = describeBoard({ ...report, id: ID, ...changes }, store.releases())
    return { approved, next, release }
  }
  assert.deepEqual(describe({ version: 1 }), { approved: false, next: 2, release: undefined })
  assert.deepEqual(describe({ version: 2, file }), { approved: true, next: undefined, release: id })
  assert.deepEqual(describe({ version: 3 }), { approved: false, next: undefined, release: undefined })
})

test('a complaint is over once the version it is about was stopped', async () => {
  const { id, ...approved } = await release(2)
  const board = { ...report, id: ID, note: "Version 2 couldn't be downloaded." }
  assert.equal(describeBoard(board, store.releases()).note, board.note)
  store.saveRelease({ ...store.release(id), stopped: true })
  assert.equal(describeBoard(board, store.releases()).note, '')
})

test('a board that looks for the laptop gets an answer', async () => {
  const socket = answerSearches(0)
  const board = createSocket('udp4')
  after(() => { socket.close(); board.close() })
  await once(socket, 'listening')

  board.send('something else', socket.address().port, '127.0.0.1')
  board.send('robot-updates?', socket.address().port, '127.0.0.1')
  const [message] = await once(board, 'message')
  assert.equal(String(message), 'robot-updates!')
})
