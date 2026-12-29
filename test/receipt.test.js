import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeKey, signReceipt } from '../src/fake-1claw.js'
import { readReceipt } from '../src/receipt.js'

const [ours, theirs] = [makeKey(), makeKey()]
const payload = { v: 1, decision: 'approved', target_id: 'line-robot@14' }
const receipt = signReceipt(ours, payload)
const keys = [theirs.public, ours.public]

test('a genuine receipt can be read', () => {
  assert.deepEqual(readReceipt(receipt, keys), payload)
})

test('anything else is refused', () => {
  const [header, , signature] = receipt.split('.')
  const edited = Buffer.from(JSON.stringify({ ...payload, target_id: 'line-robot@99' })).toString('base64url')
  const mislabelled = signReceipt({ ...ours, public: { ...ours.public, kid: theirs.public.kid } }, payload)
  const bad = [
    [`${header}.${edited}.${signature}`, keys],
    [receipt, [theirs.public]],
    [receipt, []],
    [mislabelled, keys],
    [receipt.slice(0, -4), keys],
    ['', keys],
    ['a.b.c', keys],
    [undefined, keys],
  ]
  for (const [text, trusted] of bad) assert.throws(() => readReceipt(text, trusted))
})

test('a key with a borrowed id is refused', () => {
  assert.throws(() => readReceipt(signReceipt(ours, payload), [{ ...theirs.public, kid: ours.public.kid }]))
})
