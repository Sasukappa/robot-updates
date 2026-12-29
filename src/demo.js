// The demo: a pretend 1claw, pretend boards and a few versions to look at.
import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBoardServer } from './boards.js'
import { FAKE_AGENT_KEY, startFake } from './fake-1claw.js'
import { makeFirmware, startBoard } from './fake-boards.js'
import { connect } from './oneclaw.js'
import { approvalId, requestRelease, updateRelease, upload } from './releases.js'
import { openStore } from './store.js'

const [ESP32, ESP32_S3] = [0, 9]

const VERSIONS = [
  { robot: 'line-robot', chip: ESP32, version: 11, days: 41, notes: 'First version for the autumn contest.' },
  { robot: 'line-robot', chip: ESP32, version: 12, days: 23, notes: 'Finds the line again after a gap.' },
  { robot: 'line-robot', chip: ESP32, version: 13, days: 9, notes: 'Shows the battery level on the screen.' },
  { robot: 'line-robot', chip: ESP32, version: 14, days: 1, notes: 'Slows down in tight curves, so it stays on the line.' },
  { robot: 'maze-robot', chip: ESP32_S3, version: 3, days: 4, notes: 'Remembers dead ends.' },
]

// `days` is when an unused board was last seen. The others are switched on.
const BOARDS = [
  { id: 'a4cf12f3c28d', name: 'Red', robot: 'line-robot', version: 14 },
  { id: 'a4cf12f3b104', name: 'Blue', robot: 'line-robot', version: 14 },
  { id: '30aea41c77a0', name: 'Green', robot: 'line-robot', version: 14 },
  { id: '30aea41c52e9', name: 'Spare', robot: 'line-robot', version: 12, days: 16 },
  { id: '7cdfa1e204b6', name: 'Mapper', robot: 'maze-robot', version: 3 },
  { id: '7cdfa1e20f18', robot: 'maze-robot', version: 4, untested: true },
]

const daysAgo = days => new Date(Date.now() - days * 24 * 3600_000).toISOString()

export async function startDemo() {
  const fake = await startFake()
  const oneclaw = connect({ apiKey: FAKE_AGENT_KEY, url: fake.url })
  const folder = mkdtempSync(join(tmpdir(), 'robot-updates-demo-'))
  process.on('exit', () => rmSync(folder, { recursive: true }))
  const store = openStore(folder)
  const id = await approvalId({ store, oneclaw })
  const sketch = options => makeFirmware({ approvalId: id, size: randomInt(700_000, 900_000), ...options })

  for (const { days, notes, ...options } of VERSIONS) {
    const { file } = await upload(sketch(options), { store, oneclaw })
    const waiting = await requestRelease({ file, notes }, { store, oneclaw })
    fake.decide(waiting.requestId, 'approved')
    const approved = await updateRelease(waiting, { store, oneclaw, wait: 0 })
    store.saveRelease({ ...approved, createdAt: daysAgo(days), approvedAt: daysAgo(days), approvedWith: 'passkey' })
  }
  fake.approvals.clear()

  const server = createBoardServer({ store }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const options = { app: `http://127.0.0.1:${server.address().port}`, keys: await oneclaw.receiptKeys(), account: id.split('.')[0] }
  for (const { id, name, robot, version, days, untested } of BOARDS) {
    const { chip } = VERSIONS.find(release => release.robot === robot)
    const file = untested
      ? sketch({ robot, version, chip }).subarray(-32).toString('base64url')
      : store.releases().find(release => release.robot === robot && release.version === version).file
    const board = { id, robot, version, chip, file }
    store.saveBoard({ ...board, name, note: '', seenAt: daysAgo(days ?? 0) })
    if (!days) startBoard(board, options)
  }

  // The next version of the line robot, for people without a compiled file.
  function makeSample() {
    const last = store.releases().find(({ robot, state }) => robot === 'line-robot' && ['approved', 'waiting'].includes(state))
    return sketch({ robot: 'line-robot', version: last.version + 1 })
  }
  return { store, oneclaw, approveUrl: fake.url, makeSample }
}
