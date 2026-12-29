// The few 1claw calls the app needs.
// Reference: https://docs.1claw.co/docs/treasury/approvals
import { createHash } from 'node:crypto'
import { Problem } from './problem.js'

export function connect({ apiKey, url = 'https://api.1claw.co' }) {
  let token
  let expires = 0

  async function call(method, path, { body, signedIn = true, seconds = 15 } = {}) {
    const headers = {}
    if (body) headers['content-type'] = 'application/json'
    if (signedIn) headers.authorization = `Bearer ${await signIn()}`

    let response
    try {
      response = await fetch(url + path, {
        method,
        headers,
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(seconds * 1000),
      })
    } catch {
      throw new Problem("Can't reach 1claw. Check your internet connection and try again.", 502)
    }
    const reply = await response.json().catch(() => ({}))
    if (response.ok) return reply
    if (response.status === 401) expires = 0
    throw new Problem(explain(response.status, reply.detail), 502)
  }

  // Tokens last a while, so one sign-in covers many calls.
  async function signIn() {
    if (Date.now() > expires) {
      const reply = await call('POST', '/v1/auth/agent-token', { body: { api_key: apiKey }, signedIn: false })
      token = reply.access_token
      expires = Date.now() + ((reply.expires_in ?? 300) - 60) * 1000
    }
    return token
  }

  return {
    // Recognises the agent without storing its key.
    agent: createHash('sha256').update(apiKey).digest('base64url').slice(0, 12),
    profile: () => call('GET', '/v1/agents/me'),
    requestApproval: request => call('POST', '/v1/approvals/request', { body: request }),
    // 1claw holds the answer back for up to `wait` seconds, which saves calls.
    approvalStatus: (id, wait) => call('GET', `/v1/approvals/${id}/status?wait=${wait}`, { seconds: wait + 15 }),
    withdraw: id => call('POST', `/v1/approvals/${id}/cancel`, { body: { reason: 'Withdrawn in Robot Updates' } }),
    receiptKeys: async () => (await call('GET', '/.well-known/approval-receipt-keys.json', { signedIn: false })).keys,
  }
}

function explain(status, detail = 'no details given') {
  if (status === 401) return "1claw didn't accept the key. Check ONECLAW_AGENT_KEY in .env, then restart the app."
  if (status === 402) return 'Your 1claw plan has no calls left this month.'
  if (status === 429) return '1claw is getting too many requests. Wait a minute, then try again.'
  return `1claw refused the request (${status}): ${detail}`
}
