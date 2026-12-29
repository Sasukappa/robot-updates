// A stand-in for 1claw, so the demo and the tests work without an account.
// Its receipts have the real format but are signed with a throwaway key.
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { createServer } from 'node:http'
import { text } from 'node:stream/consumers'

export const FAKE_AGENT_KEY = 'ocv_demo'

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const escape = value => String(value).replace(/[&<>"]/g, char => `&#${char.charCodeAt(0)};`)

export function makeKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const { x } = publicKey.export({ format: 'jwk' })
  const kid = createHash('sha256').update(`{"crv":"Ed25519","kty":"OKP","x":"${x}"}`).digest('base64url')
  return { privateKey, public: { kty: 'OKP', crv: 'Ed25519', alg: 'EdDSA', use: 'sig', x, kid } }
}

export function signReceipt(key, payload) {
  const signed = `${encode({ alg: 'EdDSA', typ: '1claw-approval-receipt+jwt', kid: key.public.kid })}.${encode(payload)}`
  return `${signed}.${sign(null, Buffer.from(signed), key.privateKey).toString('base64url')}`
}

export async function startFake() {
  const key = makeKey()
  const [org, agent, person, token] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  const approvals = new Map()

  function decide(id, decision) {
    const approval = approvals.get(id)
    if (approval?.status !== 'pending') return
    const decidedAt = new Date().toISOString()
    Object.assign(approval, { status: decision, decided_at: decidedAt })
    if (decision !== 'cancelled') {
      approval.receipt = signReceipt(key, {
        v: 1,
        approval_id: id,
        org_id: org,
        agent_id: agent,
        action: approval.request.action,
        target_type: approval.request.target_type,
        target_id: approval.request.target_id,
        challenge: approval.request.challenge ?? null,
        decision,
        decided_by: person,
        decided_at: decidedAt,
        auth_method: 'session',
        risk_tier: 1,
        iat: Math.floor(Date.now() / 1000),
      })
    }
    approval.listeners.splice(0).forEach(answer => answer())
  }

  function decided(approval, seconds) {
    if (approval.status !== 'pending' || !seconds) return
    return new Promise(resolve => {
      const timer = setTimeout(resolve, Math.min(seconds, 30) * 1000)
      approval.listeners.push(() => { clearTimeout(timer); resolve() })
    })
  }

  const view = ({ request, listeners, ...approval }) => approval

  const server = createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, 'http://localhost')
    const json = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*' })
      response.end(JSON.stringify(body))
    }
    const body = await text(request)

    if (pathname === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return response.end(approvalsPage([...approvals.values()].reverse()))
    }
    if (pathname === '/decide' && request.method === 'POST') {
      const form = new URLSearchParams(body)
      decide(form.get('id'), form.get('decision') === 'approved' ? 'approved' : 'rejected')
      return response.writeHead(303, { location: '/' }).end()
    }
    if (pathname === '/.well-known/approval-receipt-keys.json') {
      return json(200, { typ: '1claw-approval-receipt+jwt', keys: [{ ...key.public, retired_at: null }] })
    }
    if (pathname === '/v1/auth/agent-token') {
      if (JSON.parse(body).api_key !== FAKE_AGENT_KEY) return json(401, { title: 'Unauthorized', status: 401, detail: 'Invalid credentials' })
      return json(200, { access_token: token, token_type: 'Bearer', expires_in: 3600, agent_id: agent })
    }
    if (request.headers.authorization !== `Bearer ${token}`) return json(401, { title: 'Unauthorized', status: 401 })

    if (pathname === '/v1/agents/me') return json(200, { id: agent, org_id: org, name: 'Robot Updates', is_active: true })
    if (pathname === '/v1/approvals/request') {
      const id = randomUUID()
      approvals.set(id, {
        id,
        status: 'pending',
        risk_tier: 1,
        expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
        request: JSON.parse(body),
        listeners: [],
      })
      return json(202, view(approvals.get(id)))
    }
    const [, id, step] = /^\/v1\/approvals\/([\w-]+)\/(status|cancel)$/.exec(pathname) ?? []
    const approval = approvals.get(id)
    if (!approval) return json(404, { title: 'Not Found', status: 404 })
    if (step === 'cancel') decide(id, 'cancelled')
    else await decided(approval, Number(searchParams.get('wait')))
    json(200, view(approval))
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://localhost:${server.address().port}`,
    approvals,
    decide,
    sign: payload => signReceipt(key, payload),
    close: () => { server.closeAllConnections(); server.close() },
  }
}

function approvalsPage(approvals) {
  const cards = approvals.map(({ id, status, request: { summary } }) => `
    <article>
      <h2>${escape(summary.title)}</h2>
      <p>${escape(summary.body)}</p>
      <dl>${summary.fields.map(({ label, value }) => `<dt>${escape(label)}</dt><dd>${escape(value)}</dd>`).join('')}</dl>
      ${status === 'pending' ? `
        <form method="post" action="/decide">
          <input type="hidden" name="id" value="${id}">
          <button name="decision" value="approved">Approve</button>
          <button name="decision" value="rejected">Reject</button>
        </form>` : `<p><strong>${escape(status)}</strong>. You can go back to Robot Updates.</p>`}
    </article>`)
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Pretend 1claw</title>
<link rel="icon" href="data:,">
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 34rem; margin: 2rem auto; padding: 0 1rem; color: #1b2433 }
  article { border: 1px solid #b9c0c7; border-radius: 6px; padding: 1rem 1.25rem; margin: 1rem 0 }
  h1 { font-size: 1.4rem } h2 { font-size: 1.1rem; margin: 0 }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: .25rem 1rem } dt { color: #56606b } dd { margin: 0 }
  button { font: inherit; min-height: 44px; padding: 0 1.25rem; margin-right: .5rem; cursor: pointer }
</style>
<h1>Pretend 1claw</h1>
<p>This page only exists in demo mode. With a real account you approve in the 1claw dashboard or from its email.</p>
${cards.join('') || '<p>Nothing to approve yet.</p>'}`
}
