// The page's own server. Only the computer it runs on can use it.
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { extname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describeBoard } from './boards.js'
import { shortCode } from './firmware.js'
import { Problem } from './problem.js'
import { approvalId, chipName, requestRelease, sameRobot, upload } from './releases.js'
import { createWatcher } from './watch.js'

const PAGE = fileURLToPath(new URL('../app', import.meta.url))
const LARGEST_FILE = 16 * 1024 * 1024 // the most flash memory an ESP32 board has

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
}

// `makeSample` only exists in the demo.
export function createApp({ store, oneclaw, approveUrl, makeSample, patience = 25 }) {
  const watcher = oneclaw && createWatcher({ store, oneclaw, patience })

  function view({ requestId, receipt, approvalId, chip, stopped = false, ...release }) {
    return { ...release, stopped, chip: chipName(chip), code: shortCode(release.file) }
  }

  function find(id) {
    const release = store.release(id)
    if (!release) throw new Problem('There is no such version.', 404)
    return release
  }

  function needKey() {
    if (!oneclaw) throw new Problem('Add your 1claw agent key to .env first, then restart the app.')
  }

  function listRobots() {
    const [releases, boards] = [store.releases(), store.boards()]
    const robots = new Map([...releases, ...boards].map(({ robot, chip }) => [`${robot}@${chip}`, { robot, chip }]))
    return Array.from(robots.values(), robot => ({
      robot: robot.robot,
      chip: chipName(robot.chip),
      releases: releases.filter(release => sameRobot(release, robot)).map(view),
      boards: boards.filter(board => sameRobot(board, robot))
        .map(board => describeBoard(board, releases))
        .sort((a, b) => a.name.localeCompare(b.name)),
    })).sort((a, b) => a.robot.localeCompare(b.robot) || a.chip.localeCompare(b.chip))
  }

  async function receive(bytes) {
    needKey()
    const { chip, approvalId, ...details } = await upload(bytes, { store, oneclaw })
    return { ...details, chip: chipName(chip), code: shortCode(details.file) }
  }

  const actions = {
    'GET /state': () => ({ demo: Boolean(makeSample), ready: Boolean(oneclaw), approveUrl, robots: listRobots() }),

    'GET /setup': async () => ({
      approvalId: oneclaw ? await approvalId({ store, oneclaw }) : undefined,
      addresses: Object.values(networkInterfaces()).flat()
        .filter(({ family, internal }) => family === 'IPv4' && !internal)
        .map(({ address }) => address),
    }),

    'POST /files': (_, bytes) => receive(bytes),

    'POST /releases': async (_, { file, notes }) => {
      needKey()
      const release = await requestRelease({ file, notes }, { store, oneclaw })
      watcher.watch(release.id)
      return view(release)
    },

    'POST /releases/:id/check': async id => {
      needKey()
      return view(await watcher.check(find(id).id))
    },

    // The person may have decided a moment earlier, so ask 1claw what counts.
    'POST /releases/:id/withdraw': async id => {
      needKey()
      await oneclaw.withdraw(find(id).requestId)
      return view(await watcher.check(id))
    },

    'PUT /releases/:id': (id, { stopped }) => {
      const release = find(id)
      if (release.state !== 'approved') throw new Problem('Only an approved version can be stopped.')
      const changed = { ...release, stopped: Boolean(stopped) }
      store.saveRelease(changed)
      return view(changed)
    },

    'PUT /boards/:id': (id, { name }) => {
      const board = store.board(id)
      if (!board) throw new Problem('There is no such board.', 404)
      const text = String(name ?? '').replace(/\s+/g, ' ').trim()
      if (text.length > 40) throw new Problem('Keep the name under 40 characters.')
      const changed = { ...board, name: text || undefined }
      store.saveBoard(changed)
      return describeBoard(changed, store.releases())
    },

    'DELETE /boards/:id': id => {
      store.removeBoard(id)
      return {}
    },
  }
  if (makeSample) actions['POST /sample'] = async () => receive(await makeSample())

  async function answer(request, response) {
    const { pathname } = new URL(request.url, 'http://localhost')
    if (!isLocal(request)) throw new Problem('This page only answers to the computer it runs on.', 403)
    if (!pathname.startsWith('/api/')) return sendFile(response, pathname)

    const [, kind, id, step] = /^\/api\/(releases|boards)\/([a-z0-9]+)(?:\/(\w+))?$/.exec(pathname) ?? []
    const route = kind ? `/${kind}/:id${step ? `/${step}` : ''}` : pathname.slice('/api'.length)
    const action = actions[`${request.method} ${route}`]
    if (!action) throw new Problem('Not found.', 404)
    const result = JSON.stringify(await action(id, await readBody(request)))
    response.writeHead(200, { 'content-type': TYPES['.json'] }).end(result)
  }

  return createServer(async (request, response) => {
    response.setHeader('x-frame-options', 'DENY')
    response.setHeader('cache-control', 'no-store')
    try {
      await answer(request, response)
    } catch (error) {
      if (!(error instanceof Problem)) console.error(error)
      const [status, message] = error instanceof Problem ? [error.status, error.message] : [500, 'Something went wrong. The terminal has the details.']
      response.writeHead(status, { 'content-type': TYPES['.json'] }).end(JSON.stringify({ error: message }))
    }
  })
}

// Pages from other sites run in the same browser, so check who is asking.
function isLocal({ headers, socket }) {
  const own = [`localhost:${socket.localPort}`, `127.0.0.1:${socket.localPort}`]
  return own.includes(headers.host) && (!headers.origin || own.some(host => headers.origin === `http://${host}`))
}

async function readBody(request) {
  if (request.headers['content-length'] > LARGEST_FILE) throw new Problem('This file is larger than any ESP32 can hold.', 413)
  const bytes = Buffer.concat(await request.toArray())
  if (request.headers['content-type'] !== 'application/json') return bytes
  try {
    return JSON.parse(bytes)
  } catch {
    throw new Problem('The page sent something the app could not read. Reload it and try again.')
  }
}

async function sendFile(response, path) {
  const file = join(PAGE, path === '/' ? 'index.html' : path)
  const type = TYPES[extname(file)]
  const content = type && file.startsWith(PAGE + sep) && await readFile(file).catch(() => null)
  if (!content) throw new Problem('Not found.', 404)
  response.writeHead(200, { 'content-type': type }).end(content)
}
