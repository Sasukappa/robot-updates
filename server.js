import { join } from 'node:path'
import { createApp } from './src/app.js'
import { answerSearches, BOARD_PORT, createBoardServer } from './src/boards.js'
import { startDemo } from './src/demo.js'
import { connect } from './src/oneclaw.js'
import { openStore } from './src/store.js'

const demo = process.argv.includes('--demo')
const port = Number(process.env.PORT ?? 4200)

const app = createApp(demo ? await startDemo() : start())
app.on('error', error => stop(error, port, 'Choose another one, like PORT=4300.'))
app.listen(port, '127.0.0.1', () => {
  console.log(`Robot Updates${demo ? ' (demo)' : ''} is running: http://localhost:${port}`)
  if (!demo && !process.env.ONECLAW_AGENT_KEY) console.log('No 1claw key yet. Copy .env.example to .env and add yours.')
})

// Ctrl+C has to go through exit(), so the demo can delete its files.
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit())

function start() {
  const store = openStore(join(import.meta.dirname, 'data'))
  store.removeUnusedFiles()

  // Boards know this port, so it can't be changed here alone.
  const help = 'Is Robot Updates already running?'
  createBoardServer({ store }).on('error', error => stop(error, BOARD_PORT, help)).listen(BOARD_PORT, '0.0.0.0')
  answerSearches(BOARD_PORT).on('error', error => stop(error, BOARD_PORT, help))

  const apiKey = process.env.ONECLAW_AGENT_KEY
  return { store, oneclaw: apiKey ? connect({ apiKey }) : null, approveUrl: 'https://1claw.co/approvals' }
}

function stop(error, port, help) {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is busy. ${help}` : error)
  process.exit(1)
}
