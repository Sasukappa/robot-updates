import { createSocket } from 'node:dgram'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { after, test } from 'node:test'
import { BOARD_PORT } from '../../src/boards.js'
import { reply, startLaptop, until } from './laptop.js'

const laptop = await startLaptop()
after(() => laptop.close('trouble'))
const { first, second, searching } = await laptop.compile({
  first: { VERSION: 1 }, second: { VERSION: 2 }, searching: { VERSION: 1, SERVER: '""' },
})

test('a power cut in the middle of an update does no harm', async () => {
  const receipt = laptop.receipt(second.bytes, 'test-robot@2')
  let halfway = false
  laptop.answer = (request, response) => {
    if (request.method === 'POST') return reply(receipt)(request, response)
    response.writeHead(200, { 'content-length': second.bytes.length }).write(second.bytes.subarray(0, second.bytes.length / 2), () => { halfway = true })
  }
  const board = laptop.switchOn(first)
  await until(() => halfway, 'half of the file')
  await new Promise(resolve => setTimeout(resolve, 1500))
  await board.switchOff()

  board.log = ''
  laptop.answer = (request, response) => reply(request.method === 'POST' ? receipt : second.bytes)(request, response)
  board.switchOn()
  await until(() => board.log.includes('Version 1 starts'), 'the old version')
  await until(() => board.log.includes('Version 2 keeps running'), 'version 2', 60)
  await board.switchOff()
})

test('the robot keeps running while the laptop is off, and finds it again later', async () => {
  await laptop.goOffline()
  const board = laptop.switchOn(first)
  await until(() => board.log.match(/Version 1 keeps running/g)?.length > 5, 'the loop to run')
  let seen = false
  laptop.answer = (request, response) => { seen = true; response.writeHead(204).end() }
  laptop.goOnline()
  await until(() => seen, 'the board to check in')
  await board.switchOff()
})

// The emulator delivers what a board sends to the whole network from
// 127.0.0.1, so the answer has to come from the laptop's own address.
const address = Object.values(networkInterfaces()).flat().find(({ family, internal }) => family === 'IPv4' && !internal)?.address
test('finds the laptop without knowing its address', { skip: !address && 'needs a network' }, async () => {
  const [hears, answers] = [createSocket('udp4'), createSocket('udp4')]
  let seen = false
  const app = createServer((request, response) => { seen = true; response.writeHead(204).end() }).listen(BOARD_PORT, address)
  hears.on('message', (message, board) => {
    if (String(message) === 'robot-updates?') answers.send('robot-updates!', board.port, board.address)
  })
  hears.bind(BOARD_PORT, '127.0.0.1')
  answers.bind(BOARD_PORT, address)
  const board = laptop.switchOn(searching)
  try {
    await until(() => seen, 'the board to check in')
  } finally {
    await board.switchOff()
    app.closeAllConnections()
    app.close()
    hears.close()
    answers.close()
  }
})
