// The only part of the app that other devices on the Wi-Fi can reach. Boards
// check in here and download approved files. They can't change anything else.
import { createSocket } from 'node:dgram'
import { createReadStream } from 'node:fs'
import { createServer } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { shortCode } from './firmware.js'
import { findOffer } from './releases.js'

export const BOARD_PORT = 4201 // also in RobotUpdates.cpp

const MOST_BOARDS = 200
const LONGEST_REPORT = 1000

export function createBoardServer({ store }) {
  async function checkIn(request, response) {
    const report = readReport(await readText(request))
    if (!report) return response.writeHead(400).end()

    const known = store.board(report.id)
    if (known || store.boards().length < MOST_BOARDS) {
      store.saveBoard({ ...report, name: known?.name, seenAt: new Date().toISOString() })
    }
    const offer = findOffer(report, store.releases())
    if (offer) response.writeHead(200, { 'content-type': 'text/plain', 'content-length': offer.receipt.length }).end(offer.receipt)
    else response.writeHead(204).end()
  }

  async function download(release, boardId, response) {
    const board = store.board(boardId)
    if (board) store.saveBoard({ ...board, installing: release.version, seenAt: new Date().toISOString() })
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': release.size })
    await pipeline(createReadStream(store.file(release.file)), response)
  }

  async function answer(request, response) {
    const [path, query] = request.url.split('?')
    if (request.method === 'POST' && path === '/check') return checkIn(request, response)

    const release = request.method === 'GET' && store.releases()
      .find(({ state, stopped, file }) => state === 'approved' && !stopped && path === `/files/${file}`)
    if (release) return download(release, new URLSearchParams(query).get('board'), response)
    response.writeHead(404).end()
  }

  const server = createServer((request, response) => {
    answer(request, response).catch(() => {
      // Either the report was too long or the board went away.
      if (response.headersSent) response.destroy()
      else response.writeHead(400, { connection: 'close' }).end()
    })
  })
  server.requestTimeout = 10_000
  server.maxConnections = MOST_BOARDS
  return server
}

async function readText(request) {
  let text = ''
  for await (const chunk of request.setEncoding('utf8')) {
    text += chunk
    if (text.length > LONGEST_REPORT) throw new Error('report too long')
  }
  return text
}

// One "name=value" per line, because that is easy to write on a small board.
function readReport(text) {
  const { board: id, robot, version, chip, file, note = '' } = Object.fromEntries(text.split('\n').map(line => line.split(/=(.*)/, 2)))
  const valid = /^[0-9a-f]{12}$/.test(id)
    && robot && robot.length <= 64
    && /^[1-9]\d{0,8}$/.test(version)
    && /^\d{1,5}$/.test(chip)
    && /^([\w-]{43})?$/.test(file)
  return valid && { id, robot, version: Number(version), chip: Number(chip), file, note }
}

// Boards don't need to know the laptop's address: they ask the whole network.
export function answerSearches(port) {
  const socket = createSocket('udp4')
  socket.on('message', (message, board) => {
    if (String(message) === 'robot-updates?') socket.send('robot-updates!', board.port, board.address, () => {})
  })
  return socket.bind(port)
}

export function describeBoard(board, releases) {
  const { id, name, version, file, installing, note, seenAt } = board
  const running = releases.find(release => release.state === 'approved' && release.file === file)
  const next = findOffer(board, releases)?.version
  return {
    id,
    name: name ?? `Board ${id.slice(-4).toUpperCase()}`,
    version,
    code: file && shortCode(file),
    approved: Boolean(running),
    release: running?.id,
    next,
    installing,
    note: next ? note : '', // it is about the version on offer
    seenAt,
  }
}
