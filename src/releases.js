// A release is one compiled sketch. It goes to boards after a person approved it in 1claw.
import { randomInt } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { CHIPS, readFirmware, shortCode } from './firmware.js'
import { Problem } from './problem.js'
import { ACTION, readReceipt } from './receipt.js'

const LONGEST_NOTE = 500

export const sameRobot = (a, b) => a.robot === b.robot && a.chip === b.chip

export const chipName = chip => CHIPS[chip] ?? `chip ${chip}`

// Returns the version it follows, or explains why this one can't be released.
function checkVersion(firmware, store) {
  const { robot, version } = firmware
  const others = store.releases().filter(release => sameRobot(release, firmware))
  const last = others.find(release => release.state === 'approved')?.version
  if (last >= version) {
    throw new Problem(`Version ${last} of ${robot} is already approved, so the next one needs a higher number. Change ${version} in ROBOT("${robot}", ${version}), export the sketch again and choose the new file.`)
  }
  if (others.some(release => release.state === 'waiting' && release.version === version)) {
    throw new Problem(`Version ${version} of ${robot} is already waiting for approval. Withdraw that request first.`)
  }
  return last
}

// Once a board runs this sketch, it only accepts versions approved under the
// approval ID inside it. A wrong one would lock the board out of every update.
async function checkApprovalId(firmware, options) {
  const [account, ...keys] = (await approvalId(options)).split('.')
  const [foundAccount, ...foundKeys] = firmware.approvalId?.split('.') ?? []
  if (!foundAccount) throw new Problem('This sketch has no approval ID, so boards could never update again. Copy it from the Set up page.')
  if (foundAccount !== account) {
    throw new Problem('The approval ID in this sketch belongs to another 1claw account, so boards could never update again. Copy yours from the Set up page.')
  }
  if (!keys.every(key => foundKeys.includes(key))) {
    throw new Problem('1claw has a new signing key. Copy the new approval ID from the Set up page into your sketch, so boards keep accepting updates.')
  }
}

export async function upload(bytes, { store, oneclaw }) {
  const firmware = readFirmware(bytes)
  const previous = checkVersion(firmware, store)
  await checkApprovalId(firmware, { store, oneclaw })
  store.saveFile(firmware.file, bytes)
  return { ...firmware, previous }
}

export async function requestRelease({ file, notes }, { store, oneclaw }) {
  const path = store.file(file)
  if (!path) throw new Problem('Choose the file again.')
  const text = String(notes ?? '').trim()
  if (!text) throw new Problem('Write what changed, so you know what you are approving.')
  if (text.length > LONGEST_NOTE) throw new Problem(`The note is too long. Keep it under ${LONGEST_NOTE} characters.`)

  const firmware = readFirmware(readFileSync(path))
  checkVersion(firmware, store)
  const { robot, version, chip, size } = firmware
  const code = shortCode(file)

  const request = await oneclaw.requestApproval({
    action: ACTION,
    target_type: 'firmware',
    target_id: `${robot}@${version}`,
    summary: {
      title: `Update ${robot} to version ${version}`,
      body: `${text}\n\nApprove only if Robot Updates shows the same file code: ${code}.`,
      fields: [
        { label: 'File code', value: code },
        { label: 'Robot', value: robot },
        { label: 'Version', value: String(version) },
        { label: 'Chip', value: chipName(chip) },
        { label: 'Size', value: `${Math.ceil(size / 1024)} KB` },
      ],
    },
    payload: { robot, version, chip: chipName(chip), file_code: code, notes: text },
    challenge: file, // comes back inside the receipt, which is what boards check
  })

  const release = {
    id: Array.from({ length: 8 }, () => randomInt(36).toString(36)).join(''),
    state: 'waiting',
    createdAt: new Date().toISOString(),
    ...firmware,
    notes: text,
    requestId: request.id,
    expiresAt: request.expires_at,
  }
  store.saveRelease(release)
  return release
}

// Asks 1claw what the person decided.
export async function updateRelease(release, { store, oneclaw, wait }) {
  if (release.state !== 'waiting') return release
  const { status, receipt } = await oneclaw.approvalStatus(release.requestId, wait)
  if (status === 'pending') return release

  const updated = { ...release, state: status }
  if (status === 'approved') {
    const approval = readApproval(receipt, await oneclaw.receiptKeys(), release)
    Object.assign(updated, { receipt, approvedAt: approval.decided_at, approvedWith: approval.auth_method })
  }
  const current = store.release(release.id)
  if (current.state !== 'waiting') return current // another question was faster
  store.saveRelease(updated)
  return updated
}

function readApproval(receipt, keys, { robot, version, file, approvalId }) {
  try {
    const approval = readReceipt(receipt, keys)
    const matches = approval.v === 1
      && approval.action === ACTION
      && approval.decision === 'approved'
      && approvalId.startsWith(`${approval.org_id}.`)
      && approval.target_id === `${robot}@${version}`
      && approval.challenge === file
    if (matches) return approval
  } catch {
    // Not signed by 1claw. The message below covers both cases.
  }
  throw new Problem("1claw approved this version, but its receipt doesn't match the file. Nothing was released.", 502)
}

// The release a board should install next. The board makes the same checks
// itself, so a mistake here can't put an unapproved file on a robot.
export function findOffer(board, releases) {
  const [latest] = releases
    .filter(release => release.state === 'approved' && !release.stopped && sameRobot(release, board))
    .sort((a, b) => b.version - a.version)
  if (!latest) return
  const differs = board.file && board.file !== latest.file
  if (latest.version > board.version || (latest.version === board.version && differs)) return latest
}

// Tells a sketch whose approval counts: the 1claw account, then the keys 1claw
// signs with. None of it is secret. Works offline once it has been asked for.
export async function approvalId({ store, oneclaw }) {
  const saved = store.setup()
  const known = saved?.agent === oneclaw.agent ? saved : undefined
  const orgId = known?.orgId ?? (await oneclaw.profile()).org_id
  const keys = await oneclaw.receiptKeys().catch(error => {
    if (known) return known.keys
    throw error
  })
  store.saveSetup({ agent: oneclaw.agent, orgId, keys })
  return [orgId, ...keys.filter(key => !key.retired_at).map(key => key.x)].join('.')
}
