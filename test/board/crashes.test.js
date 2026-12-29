import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { startLaptop, until } from './laptop.js'

const laptop = await startLaptop()
after(() => laptop.close('crashes'))
const { first, crashing, third } = await laptop.compile({
  first: { VERSION: 1 }, crashing: { VERSION: 2, CRASHES: true }, third: { VERSION: 3 },
})
const board = laptop.switchOn(first)
const reported = () => laptop.store.boards()[0]

test('goes back when a new version crashes, and leaves it after three tries', async () => {
  await until(() => reported()?.version === 1, 'the board to check in')
  await laptop.release(crashing)
  await until(() => /3 times/.test(reported().note), 'the board to give up', 90)
  assert.equal(reported().version, 1)
  assert.equal(reported().note, 'Version 2 failed to start 3 times, so this board stays on version 1 until there is a newer one.')
  assert.equal(board.log.match(/Version 2 starts/g).length, 3)
})

test('still takes the version that fixes it', async () => {
  await laptop.release(third)
  await until(() => reported().version === 3, 'version 3', 60)
  assert.equal(reported().note, '')
})
