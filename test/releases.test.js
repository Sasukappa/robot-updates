import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { FAKE_AGENT_KEY, startFake } from '../src/fake-1claw.js'
import { makeFirmware } from '../src/fake-boards.js'
import { connect } from '../src/oneclaw.js'
import { approvalId, findOffer, requestRelease, updateRelease, upload } from '../src/releases.js'
import { openStore } from '../src/store.js'

const fake = await startFake()
const oneclaw = connect({ apiKey: FAKE_AGENT_KEY, url: fake.url })
const folders = []
const id = await approvalId({ store: newStore(), oneclaw })
const sketch = options => makeFirmware({ robot: 'line-robot', approvalId: id, ...options })
after(() => { fake.close(); folders.forEach(folder => rmSync(folder, { recursive: true })) })

function newStore() {
  folders.push(mkdtempSync(join(tmpdir(), 'robot-updates-')))
  return openStore(folders.at(-1))
}

// Uploads a file and asks for approval. `decision` answers right away.
async function release(store, options, decision) {
  const { file } = await upload(sketch(options), { store, oneclaw })
  const waiting = await requestRelease({ file, notes: options.notes ?? 'Smoother turns' }, { store, oneclaw })
  if (decision) fake.decide(waiting.requestId, decision)
  return updateRelease(waiting, { store, oneclaw, wait: 0 })
}

test('1claw is told exactly which file it is about', async () => {
  const store = newStore()
  const { state, file, requestId } = await release(store, { version: 14, chip: 9 })
  const { request } = fake.approvals.get(requestId)
  assert.equal(state, 'waiting')
  assert.equal(request.action, 'firmware.release')
  assert.equal(request.target_id, 'line-robot@14')
  assert.equal(request.challenge, file)
  assert.equal(request.summary.title, 'Update line-robot to version 14')
  assert.match(request.summary.body, /Smoother turns/)
  assert.deepEqual(request.summary.fields.find(({ label }) => label === 'Chip'), { label: 'Chip', value: 'ESP32-S3' })
})

test('boards only get what was approved', async () => {
  const store = newStore()
  const board = { robot: 'line-robot', chip: 0, version: 1, file: 'x' }
  const offer = () => findOffer(board, store.releases())?.version

  await release(store, { version: 2 })
  assert.equal(offer(), undefined)
  await release(store, { version: 3 }, 'rejected')
  assert.equal(offer(), undefined)
  const approved = await release(store, { version: 4 }, 'approved')
  assert.equal(approved.state, 'approved')
  assert.ok(approved.approvedAt)
  assert.equal(offer(), 4)
})

test('a board gets the newest version made for its robot and chip', async () => {
  const store = newStore()
  const first = await release(store, { version: 4 }, 'approved')
  const second = await release(store, { version: 5 }, 'approved')
  await release(store, { version: 9, chip: 9 }, 'approved')
  await release(store, { version: 8, robot: 'maze-robot' }, 'approved')
  const offer = board => findOffer({ robot: 'line-robot', chip: 0, ...board }, store.releases())?.version

  assert.equal(offer({ version: 4, file: first.file }), 5)
  assert.equal(offer({ version: 5, file: second.file }), undefined)
  assert.equal(offer({ version: 5, file: 'something else' }), 5, 'same number, different file')
  assert.equal(offer({ version: 5, file: '' }), undefined, 'the board could not read its own file')
  assert.equal(offer({ version: 6, file: 'being tested' }), undefined, 'newer versions flashed over USB stay')
  assert.equal(offer({ version: 1, chip: 5 }), undefined, 'nothing for this chip')

  store.saveRelease({ ...second, stopped: true })
  assert.equal(offer({ version: 1 }), 4)
})

test('nothing is released if the receipt is for something else', async () => {
  const store = newStore()
  const { file } = await upload(sketch({ version: 2 }), { store, oneclaw })
  const waiting = await requestRelease({ file, notes: 'Hello' }, { store, oneclaw })
  fake.approvals.get(waiting.requestId).request.challenge = 'A'.repeat(43)
  fake.decide(waiting.requestId, 'approved')
  await assert.rejects(updateRelease(waiting, { store, oneclaw, wait: 0 }), /receipt doesn't match/)
  assert.equal(store.release(waiting.id).state, 'waiting')
})

test('a late answer does not undo what happened in the meantime', async () => {
  const store = newStore()
  const waiting = await release(store, { version: 14 })
  const late = updateRelease(waiting, { store, oneclaw, wait: 5 })
  store.saveRelease({ ...waiting, state: 'approved', stopped: true })
  fake.decide(waiting.requestId, 'approved')
  assert.equal((await late).stopped, true)
  assert.equal(store.release(waiting.id).stopped, true)
})

test('a version number is used once', async () => {
  const store = newStore()
  const again = version => upload(sketch({ version }), { store, oneclaw })

  await release(store, { version: 14 }, 'rejected')
  await release(store, { version: 14 })
  await assert.rejects(again(14), /already waiting/)
  await release(store, { version: 15 }, 'approved')
  await assert.rejects(again(15), /already approved/)
  await assert.rejects(again(13), /Version 15 .* already approved/)
  assert.equal((await again(16)).previous, 15)
})

test('a request needs an uploaded file and a note', async () => {
  const store = newStore()
  const { file } = await upload(sketch({ version: 2 }), { store, oneclaw })
  await assert.rejects(requestRelease({ file, notes: '  ' }, { store, oneclaw }), /what changed/)
  await assert.rejects(requestRelease({ file, notes: 'x'.repeat(501) }, { store, oneclaw }), /too long/)
  await assert.rejects(requestRelease({ file: 'A'.repeat(43), notes: 'x' }, { store, oneclaw }), /Choose the file again/)
  await assert.rejects(requestRelease({ file: '../../etc/passwd', notes: 'x' }, { store, oneclaw }), /Choose the file again/)
})

test('a sketch that would lock its boards out is refused', async () => {
  const store = newStore()
  const [account, key] = id.split('.')
  const send = (approvalId, claw = oneclaw) => upload(sketch({ version: 2, approvalId }), { store, oneclaw: claw })

  await assert.rejects(send(undefined), /no approval ID/)
  await assert.rejects(send(`00000000-0000-4000-8000-000000000000.${key}`), /another 1claw account/)
  await assert.rejects(send(`${account}.${'k'.repeat(43)}`), /new signing key/)

  const newKey = { x: 'n'.repeat(43), retired_at: null }
  const rotating = { ...oneclaw, receiptKeys: async () => [...await oneclaw.receiptKeys(), newKey] }
  await assert.rejects(send(id, rotating), /new signing key/)
  assert.equal((await send(`${id}.${newKey.x}`, rotating)).version, 2)
  assert.equal(await approvalId({ store, oneclaw: rotating }), `${id}.${newKey.x}`, 'Set up shows the new ID')

  const offline = { ...oneclaw, receiptKeys: async () => { throw new Error('offline') } }
  assert.equal((await send(`${id}.${newKey.x}`, offline)).version, 2, 'works without internet, from memory')
})

test('the approval ID names the account and the keys in use', async () => {
  const store = newStore()
  const calls = []
  const counted = { ...oneclaw, profile: () => { calls.push(1); return oneclaw.profile() } }
  const id = await approvalId({ store, oneclaw: counted })
  const [account, key, ...others] = id.split('.')
  assert.match(account, /^[0-9a-f-]{36}$/)
  assert.equal(key, (await oneclaw.receiptKeys())[0].x)
  assert.equal(others.length, 0)

  assert.equal(await approvalId({ store, oneclaw: counted }), id)
  assert.equal(calls.length, 1, 'asked once, then remembered')
  await approvalId({ store, oneclaw: { ...counted, agent: 'another key' } })
  assert.equal(calls.length, 2, 'asked again for a different key')
})
