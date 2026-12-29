import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { findOffer, requestRelease, updateRelease, upload } from '../src/releases.js'
import { startDemo } from '../src/demo.js'

test('in the demo, boards take over a version once it is approved', { timeout: 30_000 }, async t => {
  const { store, oneclaw, approveUrl, makeSample } = await startDemo()
  t.after(() => setImmediate(() => process.exit())) // the pretend boards never stop by themselves
  const red = () => store.boards().find(({ name }) => name === 'Red')
  assert.equal(findOffer(red(), store.releases()), undefined)

  const { file, version } = await upload(makeSample(), { store, oneclaw })
  const waiting = await requestRelease({ file, notes: 'Try me' }, { store, oneclaw })
  await setTimeout(1000)
  assert.equal(red().version, version - 1)

  await fetch(`${approveUrl}/decide`, { method: 'POST', body: `id=${waiting.requestId}&decision=approved`, redirect: 'manual' })
  await updateRelease(waiting, { store, oneclaw, wait: 0 })
  while (red().version !== version) await setTimeout(200)
  assert.equal(red().file, file)
  assert.equal(store.boards().find(({ name }) => name === 'Spare').version, 12, 'it is switched off')
})
