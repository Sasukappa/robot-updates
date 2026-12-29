// Checks that a receipt was signed by 1claw.
// Format: https://docs.1claw.co/docs/treasury/approval-receipts
import { createHash, createPublicKey, verify } from 'node:crypto'

export const ACTION = 'firmware.release'

const decode = part => JSON.parse(Buffer.from(part, 'base64url'))

// Returns what 1claw signed, or throws.
export function readReceipt(receipt, keys) {
  const [header, payload, signature] = receipt.split('.')
  const { alg, typ, kid } = decode(header)
  const key = keys.find(key => key.kid === kid)
  if (alg !== 'EdDSA' || typ !== '1claw-approval-receipt+jwt' || !key) throw new Error('unknown receipt type or key')

  // A key's id is the hash of the key, so a different key can't borrow it.
  const id = createHash('sha256').update(`{"crv":"Ed25519","kty":"OKP","x":"${key.x}"}`).digest('base64url')
  if (kid !== id) throw new Error('key and id do not match')

  const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: key.x } })
  if (!verify(null, Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, 'base64url'))) throw new Error('bad signature')
  return decode(payload)
}
