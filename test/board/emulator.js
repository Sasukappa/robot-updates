// Builds sketches and runs them on an emulated ESP32.
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

const ARDUINO = process.env.ARDUINO_CLI ?? 'arduino-cli'
const QEMU = process.env.QEMU ?? 'qemu-system-xtensa'
const LIBRARY = join(import.meta.dirname, '../../arduino/RobotUpdates')

// Builds one version after another in the same folder, because then only the
// first one takes long. `config` becomes #define lines for the sketch.
export async function build(folder, versions) {
  const sketch = join(folder, 'Emulated')
  mkdirSync(folder)
  cpSync(join(import.meta.dirname, 'Emulated'), sketch, { recursive: true })
  const built = {}
  for (const [name, config] of Object.entries(versions)) {
    writeFileSync(join(sketch, 'config.h'), Object.entries(config).map(([name, value]) => `#define ${name} ${value}\n`).join(''))
    await promisify(execFile)(ARDUINO, [
      'compile', '--fqbn', 'esp32:esp32:esp32:FlashMode=dio,DebugLevel=info',
      '--library', LIBRARY, '--build-path', join(folder, 'build'), sketch,
    ])
    const flash = join(folder, `${name}.flash`)
    copyFileSync(join(folder, 'build', 'Emulated.ino.merged.bin'), flash)
    built[name] = { bytes: readFileSync(join(folder, 'build', 'Emulated.ino.bin')), flash }
  }
  return built
}

// A board's memory is a file, so it keeps its content when the board is off.
export function newBoard(sketch, memory) {
  copyFileSync(sketch.flash, memory)
  const board = { log: '', switchOn, switchOff }

  function switchOn() {
    board.qemu = spawn(QEMU, [
      '-machine', 'esp32', '-display', 'none', '-monitor', 'none', '-serial', 'stdio',
      '-drive', `file=${memory},if=mtd,format=raw`, '-nic', 'user,model=open_eth',
    ])
    for (const stream of [board.qemu.stdout, board.qemu.stderr]) stream.on('data', data => { board.log += data })
  }
  async function switchOff() {
    if (board.qemu.exitCode === null && board.qemu.kill('SIGKILL')) await once(board.qemu, 'exit')
  }
  switchOn()
  return board
}
