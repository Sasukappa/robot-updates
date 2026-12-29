import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { startLaptop, until } from './laptop.js'

const laptop = await startLaptop()
after(() => laptop.close('installs'))
const { first, second, otherSecond } = await laptop.compile({
  first: { VERSION: 1 }, second: { VERSION: 2 }, otherSecond: { VERSION: 2, GREETING: '"Hello"' },
})
const board = () => laptop.store.boards()[0]

test('installs an approved version by itself', async () => {
  const { log } = laptop.switchOn(first)
  await until(() => board()?.version === 1, 'the board to check in')
  assert.equal(log.includes('Version 2'), false)

  const { file } = await laptop.release(second)
  await until(() => board().version === 2, 'version 2', 60)
  assert.equal(board().file, file)
  assert.equal(board().note, '')
})

test('replaces a different file with the same number', async () => {
  const approved = laptop.store.releases()[0].file
  laptop.switchOn(otherSecond)
  await until(() => board().file !== approved, 'the board to check in')
  assert.equal(board().version, 2)
  await until(() => board().file === approved, 'the approved file', 60)
})
