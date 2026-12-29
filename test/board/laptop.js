// The laptop's side of the emulator tests: a real or a dishonest app, and boards.
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { createBoardServer } from '../../src/boards.js'
import { FAKE_AGENT_KEY, signReceipt, startFake } from '../../src/fake-1claw.js'
import { readFirmware } from '../../src/firmware.js'
import { connect } from '../../src/oneclaw.js'
import { approvalId, requestRelease, updateRelease, upload } from '../../src/releases.js'
import { openStore } from '../../src/store.js'
import { build, newBoard } from './emulator.js'

export async function startLaptop() {
  const folder = mkdtempSync(join(tmpdir(), 'robot-updates-board-'))
  const fake = await startFake()
  const oneclaw = connect({ apiKey: FAKE_AGENT_KEY, url: fake.url })
  const store = openStore(join(folder, 'data'))
  const app = createBoardServer({ store })
  const boards = []

  // Tests swap `answer` to play an app that lies.
  const laptop = {
    store,
    honest: (request, response) => app.emit('request', request, response),
    answer: (request, response) => laptop.honest(request, response),
  }
  const server = createServer((request, response) => laptop.answer(request, response)).listen(0)
  await once(server, 'listening')
  const { port } = server.address()
  const { org_id } = await oneclaw.profile()

  return Object.assign(laptop, {
    async compile(versions) {
      const config = {
        APPROVAL_ID: JSON.stringify(await approvalId({ store, oneclaw })),
        SERVER: JSON.stringify(`10.0.2.2:${port}`),
        CRASHES: false,
        GREETING: '"Hi"',
      }
      return build(join(folder, 'sketch'), Object.fromEntries(
        Object.entries(versions).map(([name, changes]) => [name, { ...config, ...changes }])))
    },

    switchOn(sketch) {
      const board = newBoard(sketch, join(folder, `board-${boards.length}.flash`))
      boards.push(board)
      return board
    },

    async release({ bytes }) {
      const { file } = await upload(bytes, { store, oneclaw })
      const waiting = await requestRelease({ file, notes: 'Test' }, { store, oneclaw })
      fake.decide(waiting.requestId, 'approved')
      return updateRelease(waiting, { store, oneclaw, wait: 0 })
    },

    // A receipt like the ones 1claw signs, with any detail changed.
    receipt(bytes, target, changes = {}, key) {
      const payload = {
        v: 1, action: 'firmware.release', decision: 'approved', org_id,
        target_type: 'firmware', target_id: target, challenge: readFirmware(bytes).file, ...changes,
      }
      return key ? signReceipt(key, payload) : fake.sign(payload)
    },

    async goOffline() {
      server.closeAllConnections()
      server.close()
      await once(server, 'close')
    },
    goOnline: () => server.listen(port),

    async close(test) {
      if (process.env.SHOW_LOGS) boards.forEach(board => console.log(`${test}\n${board.log}`))
      await Promise.all(boards.map(board => board.switchOff()))
      server.closeAllConnections()
      server.close()
      fake.close()
      rmSync(folder, { recursive: true })
    },
  })
}

export const reply = content => (request, response) => response.writeHead(200, { 'content-length': Buffer.byteLength(content) }).end(content)

export async function readReport(request) {
  return Object.fromEntries((await text(request)).split('\n').map(line => line.split(/=(.*)/, 2)))
}

export async function until(condition, what, seconds = 30) {
  const end = Date.now() + seconds * 1000
  while (Date.now() < end) {
    const result = condition()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`Waited ${seconds} seconds for ${what}`)
}
