import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeFirmware } from '../src/fake-boards.js'
import { readFirmware, shortCode } from '../src/firmware.js'

const approvalId = `00000000-0000-4000-8000-000000000000.${'k'.repeat(43)}`
const good = makeFirmware({ robot: 'line-robot', version: 14, chip: 9, approvalId })

test('a compiled sketch says which robot, version and chip it is for', () => {
  const { file, ...details } = readFirmware(good)
  assert.deepEqual(details, { robot: 'line-robot', version: 14, chip: 9, size: good.length, approvalId })
  assert.equal(file, good.subarray(-32).toString('base64url'))
})

test('robot names can have spaces and letters like ț', () => {
  const { robot, version } = readFirmware(makeFirmware({ robot: 'Roboțel 2', version: 3 }))
  assert.deepEqual({ robot, version }, { robot: 'Roboțel 2', version: 3 })
})

test('other files are refused', () => {
  const merged = Buffer.concat([Buffer.alloc(0x1000, 0xff), good])
  const bootloader = Buffer.from(good)
  bootloader.writeUInt32LE(0x50, 32)
  for (const bytes of [Buffer.from('not firmware'), Buffer.alloc(0), merged, bootloader]) {
    assert.throws(() => readFirmware(bytes), /ends in \.ino\.bin/)
  }
})

test('a damaged or cut off file is refused', () => {
  const changed = Buffer.from(good)
  changed[400] ^= 1
  for (const bytes of [changed, good.subarray(0, -1), good.subarray(0, 2000), Buffer.concat([good, good])]) {
    assert.throws(() => readFirmware(bytes), /damaged or incomplete/)
  }
})

test('a sketch that could never update again is refused', () => {
  assert.throws(() => readFirmware(makeFirmware({ label: '' })), /without RobotUpdates/)
  assert.throws(() => readFirmware(makeFirmware({ label: 'robot-updates:line-robot@;' })), /without RobotUpdates/)
  assert.throws(() => readFirmware(makeFirmware({ label: 'robot-updates:a@1; robot-updates:b@1;' })), /more than one ROBOT/)
})

test('a missing approval ID is noticed, several keys are fine', () => {
  const read = approvalId => readFirmware(makeFirmware({ robot: 'a', version: 1, approvalId })).approvalId
  assert.equal(read(undefined), undefined)
  assert.equal(read('paste your approval ID here'), undefined)
  assert.equal(read(`${approvalId}.${'m'.repeat(43)}`), `${approvalId}.${'m'.repeat(43)}`)
})

test('the short code is the start of the fingerprint', () => {
  assert.equal(shortCode(Buffer.from('d7e6bfa261ba', 'hex').toString('base64url')), 'D7E6-BFA2')
})
