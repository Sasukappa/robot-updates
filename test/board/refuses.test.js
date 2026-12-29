import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { text } from 'node:stream/consumers'
import { after, test } from 'node:test'
import { makeKey } from '../../src/fake-1claw.js'
import { readReport, reply, startLaptop, until } from './laptop.js'

const laptop = await startLaptop()
after(() => laptop.close('refuses'))
const { first, second } = await laptop.compile({ first: { VERSION: 1 }, second: { VERSION: 2 } })
const board = laptop.switchOn(first)

// Offers one receipt and one file, and returns what the board says about it.
async function offer(receipt, sendFile) {
  let given = false
  let report
  let askedForFile = false
  laptop.answer = async (request, response) => {
    if (request.method === 'GET') {
      askedForFile = true
      return sendFile ? sendFile(request, response) : response.writeHead(404).end()
    }
    const said = await readReport(request)
    if (given && said.note) report = said
    // Let the board forget its last complaint first, so the next one is about this offer.
    if (!said.note) given = true
    if (given && !report) reply(receipt)(request, response)
    else response.writeHead(204).end()
  }
  await until(() => report, 'the board to say something')
  return { ...report, askedForFile }
}

const { bytes } = second
const genuine = laptop.receipt(bytes, 'test-robot@2')
const [header, payload, signature] = genuine.split('.')
const edited = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url')), target_id: 'test-robot@9' })).toString('base64url')

const changed = Buffer.from(bytes)
changed[5000] ^= 1
const otherEnding = Buffer.from(bytes)
otherEnding[otherEnding.length - 1] ^= 1
const otherChip = Buffer.from(bytes)
otherChip.writeUInt16LE(9, 12)
createHash('sha256').update(otherChip.subarray(0, -32)).digest().copy(otherChip, otherChip.length - 32)

function cutOff(request, response) {
  response.writeHead(200, { 'content-length': bytes.length }).write(bytes.subarray(0, 100_000), () => setTimeout(() => response.destroy(), 200))
}

// These are refused before the board asks for the file.
const refused = [
  ['an edited receipt', `${header}.${edited}.${signature}`, /1claw didn't sign/],
  ["someone else's signature", laptop.receipt(bytes, 'test-robot@2', {}, makeKey()), /1claw didn't sign/],
  ['a receipt that makes no sense', 'hello', /1claw didn't sign/],
  ['a receipt without a signature', `${header}.${payload}.`, /1claw didn't sign/],
  ['a rejected request', laptop.receipt(bytes, 'test-robot@2', { decision: 'rejected' }), /wasn't approved/],
  ['an approval for something else', laptop.receipt(bytes, 'test-robot@2', { action: 'certificates.issue' }), /wasn't approved/],
  ['an approval from another account', laptop.receipt(bytes, 'test-robot@2', { org_id: '00000000-0000-4000-8000-000000000000' }), /another 1claw account/],
  ['a version for another robot', laptop.receipt(bytes, 'other-robot@2'), /another robot/],
  ['the version it already has', laptop.receipt(first.bytes, 'test-robot@1'), /isn't newer/],
  ['an older version', laptop.receipt(bytes, 'test-robot@0'), /isn't newer/],
]
for (const [name, receipt, reason] of refused) {
  test(`refuses ${name}`, async () => {
    const { note, version, askedForFile } = await offer(receipt)
    assert.match(note, reason)
    assert.equal(version, '1')
    assert.equal(askedForFile, false)
  })
}

// These have a genuine approval, but the file that arrives isn't right.
const wrongFiles = [
  ['a changed file', genuine, reply(changed), /isn't the one that was approved/],
  ['a file with a different ending', genuine, reply(otherEnding), /couldn't be installed/],
  ['a file for another chip', laptop.receipt(otherChip, 'test-robot@2'), reply(otherChip), /couldn't be installed/],
  ['a file that is too big', genuine, reply(Buffer.alloc(2_000_000)), /doesn't fit/],
  ['half a file', genuine, cutOff, /stopped halfway/],
  ['a missing file', genuine, undefined, /couldn't be downloaded/],
]
for (const [name, receipt, sendFile, reason] of wrongFiles) {
  test(`refuses ${name}`, async () => {
    const { note, version } = await offer(receipt, sendFile)
    assert.match(note, reason)
    assert.equal(version, '1')
  })
}

test('survives a reply that is far too long', async () => {
  let checks = 0
  laptop.answer = async (request, response) => {
    await text(request)
    checks++
    reply('x'.repeat(300_000))(request, response)
  }
  await until(() => checks > 2, 'the board to keep asking')
})

test('does not wait for an answer that comes one byte at a time', async () => {
  let checks = 0
  laptop.answer = async (request, response) => {
    await text(request)
    checks++
    response.writeHead(200, { 'content-length': 4000 })
    const trickle = setInterval(() => response.write('x'), 500)
    response.on('close', () => clearInterval(trickle))
  }
  await until(() => checks > 1, 'the board to give up and ask again')
})

test('never restarted or lost memory through all of that', () => {
  assert.equal(board.log.match(/Version 1 starts/g).length, 1)
  const free = Array.from(board.log.matchAll(/(\d+) bytes free/g), match => Number(match[1]))
  assert.ok(free[2] - free.at(-1) < 4000, `${free[2]} bytes free at first, ${free.at(-1)} at the end`)
})
