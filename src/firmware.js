// Reads what a compiled ESP32 file says about itself.
// Format: https://docs.espressif.com/projects/esptool/en/latest/esp32/advanced-topics/firmware-image-format.html
import { createHash } from 'node:crypto'
import { Problem } from './problem.js'

export const CHIPS = {
  0: 'ESP32', 2: 'ESP32-S2', 5: 'ESP32-C3', 9: 'ESP32-S3', 12: 'ESP32-C2',
  13: 'ESP32-C6', 16: 'ESP32-H2', 18: 'ESP32-P4', 20: 'ESP32-C61', 23: 'ESP32-C5',
}

// ROBOT("line-robot", 14) and the approval ID end up in the file as plain text.
const LABEL = /robot-updates:([^@;\0-\x1f]{1,64})@(\d{1,9});/g
const APPROVAL_ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\.[\w-]{43})+(?![\w-])/

export function readFirmware(bytes) {
  // Only the sketch itself has this mark at byte 32. The bootloader and the merged file don't.
  if (bytes.length < 320 || bytes[0] !== 0xe9 || bytes.readUInt32LE(32) !== 0xabcd5432) {
    throw new Problem('This isn\'t a compiled sketch. Choose the file that ends in .ino.bin, not the one with “merged”, “bootloader” or “partitions” in its name.')
  }
  // The last 32 bytes are the SHA-256 of everything before them. A board can
  // read them back from its own memory, so they name the file everywhere.
  const digest = bytes.subarray(-32)
  if (!createHash('sha256').update(bytes.subarray(0, -32)).digest().equals(digest)) {
    throw new Problem('This file is damaged or incomplete. Export it again from the Arduino IDE.')
  }

  const text = bytes.toString('latin1')
  const labels = new Map(Array.from(text.matchAll(LABEL), match => [match[0], match]))
  if (!labels.size) {
    throw new Problem('This sketch was compiled without RobotUpdates, so a board that installed it could never update again. The Set up page shows what to add.')
  }
  if (labels.size > 1) throw new Problem('This sketch has more than one ROBOT(…). Keep only one, then export it again.')
  const [[, robot, version]] = labels.values()

  return {
    robot: Buffer.from(robot, 'latin1').toString(),
    version: Number(version),
    chip: bytes.readUInt16LE(12),
    size: bytes.length,
    file: digest.toString('base64url'),
    approvalId: APPROVAL_ID.exec(text)?.[0],
  }
}

// The start of a fingerprint, short enough to compare by eye: D7E6-BFA2.
export function shortCode(file) {
  const hex = Buffer.from(file, 'base64url').toString('hex').toUpperCase()
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}`
}
