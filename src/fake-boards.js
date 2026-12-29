// Pretend boards and files, so the demo and the tests work without hardware.
import { createHash, randomBytes } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { ACTION, readReceipt } from './receipt.js'

// A file in the real format, but with random bytes where the program would be.
export function makeFirmware({ robot, version, approvalId = '', chip = 0, size = 4096, label = `robot-updates:${robot}@${version};` }) {
  const description = Buffer.alloc(256)
  description.writeUInt32LE(0xabcd5432)
  const program = Buffer.concat([description, Buffer.from(`${label}\0${approvalId}\0`), randomBytes(size)])

  const header = Buffer.alloc(32)
  header.set([0xe9, 1])
  header.writeUInt16LE(chip, 12)
  header[23] = 1
  header.writeUInt32LE(0x3f400020, 24)
  header.writeUInt32LE(program.length, 28)

  // A checksum fills the last row of 16 bytes, then comes the SHA-256.
  const filler = Buffer.alloc(16 - (header.length + program.length) % 16)
  filler[filler.length - 1] = program.reduce((sum, byte) => sum ^ byte, 0xef)
  const image = Buffer.concat([header, program, filler])
  return Buffer.concat([image, createHash('sha256').update(image).digest()])
}

// Makes the same checks as RobotUpdates.cpp, but only pretends to restart.
export function startBoard(board, { app, keys, account, seconds = 3 }) {
  async function checkIn() {
    const { id, robot, version, chip, file } = board
    const report = Object.entries({ board: id, robot, version, chip, file, note: '' }).map(([name, value]) => `${name}=${value}`)
    const reply = await fetch(`${app}/check`, { method: 'POST', body: report.join('\n') })
    if (reply.status !== 200) return

    const approval = readReceipt(await reply.text(), keys)
    const [target, next] = approval.target_id.split('@')
    const newer = Number(next) > version || (Number(next) === version && approval.challenge !== file)
    if (approval.action !== ACTION || approval.decision !== 'approved' || approval.org_id !== account || target !== robot || !newer) return

    const download = await fetch(`${app}/files/${approval.challenge}?board=${id}`)
    const content = Buffer.from(await download.arrayBuffer()).subarray(0, -32)
    if (createHash('sha256').update(content).digest('base64url') !== approval.challenge) return
    await setTimeout(4000)
    Object.assign(board, { version: Number(next), file: approval.challenge })
  }

  async function run() {
    for (;;) {
      await checkIn().catch(() => {}) // the app may be closing
      await setTimeout(seconds * 1000 * (0.7 + Math.random() * 0.6), undefined, { ref: false })
    }
  }
  run()
}
