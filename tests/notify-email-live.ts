/* oxlint-disable typescript/no-explicit-any */
// Opt-in order emails against the real database, with email printed to the console (dev mode).
import { neon } from '@neondatabase/serverless'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
process.env.EMAIL_DEV_MODE = '1'
const { notify } = await import('../server/sec/notify')
const { unsubscribeToken } = await import('../server/sec/notifyEmail')

const PORT = 3009
const BASE = `http://127.0.0.1:${PORT}/api`
const sql = neon(process.env.DATABASE_URL as string)
const secret = process.env.APP_ENCRYPTION_KEY as string
let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => { if (ok) pass++; else fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + JSON.stringify(extra)}`) }

const lines: string[] = []
const server = Bun.spawn(['bun', 'run', 'server/index.ts'], {
  env: { ...process.env, PORT: String(PORT), EMAIL_DEV_MODE: '1' }, stdout: 'pipe', stderr: 'ignore',
})
;(async () => { const dec = new TextDecoder(); for await (const chunk of server.stdout) for (const l of dec.decode(chunk).split('\n')) if (l.trim()) lines.push(l) })()
for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/health`)).ok) break } catch { /* wait */ } await Bun.sleep(500) }

let ipN = 0
const call = async (method: string, path: string, token?: string, body?: unknown) => {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.9.${ipN++ % 250}.${Math.floor(ipN / 250) + 1}`, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  let json: Record<string, any> = {}; try { json = JSON.parse(text) as Record<string, any> } catch { json = { text } }
  return { status: r.status, json, text }
}
async function login() {
  const acct = privateKeyToAccount(generatePrivateKey())
  const n = await call('POST', '/auth/nonce', undefined, { address: acct.address })
  const signature = await acct.signMessage({ message: n.json.message })
  const v = await call('POST', '/auth/verify', undefined, { address: acct.address, signature, deviceId: crypto.randomUUID() })
  return { address: acct.address.toLowerCase(), token: v.json.token as string }
}
const codeFor = async (email: string): Promise<string | null> => {
  for (let i = 0; i < 20; i++) {
    const m = [...lines].reverse().find((l) => l.startsWith('[email-dev]') && l.includes(email))
    if (m) return m.split(' ').pop() ?? null
    await Bun.sleep(250)
  }
  return null
}
const mailsFor = (email: string, subject: string) => emailLog.filter((l) => l.includes(email) && l.includes(subject)).length

const emailLog: string[] = []
const realLog = console.log
console.log = (...a: unknown[]) => { const s = a.join(' '); if (s.startsWith('[email-dev]')) emailLog.push(s); else realLog(...a) }

const u = await login()
const email = `alerts-${crypto.randomUUID().slice(0, 8)}@example.test`

check('signed-out visitors cannot use it', (await call('GET', '/notify-email')).status === 401)
const s0 = await call('GET', '/notify-email', u.token)
check('it starts switched off and available', s0.json.available === true && s0.json.enabled === false && s0.json.masked === null, s0.json)
check('a bad address is refused', (await call('POST', '/notify-email/request', u.token, { email: 'nope' })).status === 400)
check('asking for a code works', (await call('POST', '/notify-email/request', u.token, { email })).status === 200)
const code = await codeFor(email)
check('a code is emailed', !!code && /^\d{6}$/.test(code), code)
check('asking again straight away is refused', (await call('POST', '/notify-email/request', u.token, { email })).status === 429)
check('a wrong code is refused', (await call('POST', '/notify-email/verify', u.token, { code: code === '000000' ? '111111' : '000000' })).status === 400)
const s1 = await call('GET', '/notify-email', u.token)
check('until confirmed, it stays off but pending', s1.json.enabled === false && s1.json.pending === true && s1.json.masked?.endsWith('@example.test'), s1.json)

// Nothing is emailed before the address is confirmed.
await notify({ address: u.address, kind: 'test', ref: 'before', title: 'Before confirm', body: 'x' })
check('no email goes out before confirming', mailsFor(email, 'Before confirm') === 0)

const ok = await call('POST', '/notify-email/verify', u.token, { code })
check('the right code switches it on', ok.status === 200, ok.json)
const stored = (await sql.query('SELECT email_enc FROM notification_emails WHERE address = $1', [u.address]))[0] as { email_enc: string } | undefined
check('the address is stored encrypted, not as plain text', !!stored && !stored.email_enc.includes('@') && !stored.email_enc.includes('example'))

await notify({ address: u.address, kind: 'test', ref: 'one', title: 'Order paid', body: 'A buyer paid.' })
check('a new notification is also emailed', mailsFor(email, 'Order paid') === 1, emailLog)
await notify({ address: u.address, kind: 'test', ref: 'one', title: 'Order paid', body: 'A buyer paid.' })
check('the same notification is never emailed twice', mailsFor(email, 'Order paid') === 1)

for (let i = 0; i < 14; i++) await notify({ address: u.address, kind: 'bulk', ref: `b${i}`, title: `Bulk ${i}`, body: 'x' })
const total = emailLog.filter((l) => l.includes(email) && (l.includes('Bulk') || l.includes('Order paid'))).length
check('no more than 10 emails a day', total === 10, total)
const feed = await call('GET', '/notifications', u.token)
check('the in-app bell still shows every one', feed.json.items.length >= 15, feed.json.items?.length)

const bad = await call('GET', `/unsubscribe?t=${unsubscribeToken(u.address, secret).slice(0, -3)}abc`)
check('a tampered stop link does nothing', bad.text.includes('not valid'))
check('the account is still on after a bad link', (await call('GET', '/notify-email', u.token)).json.enabled === true)
const good = await call('GET', `/unsubscribe?t=${unsubscribeToken(u.address, secret)}`)
check('the stop link switches emails off', good.text.includes('will not get order emails'), good.text.slice(0, 120))
check('the status shows it is off', (await call('GET', '/notify-email', u.token)).json.enabled === false)

await sql.query('UPDATE notification_emails SET enabled = 1, verified = 1, sends_count = 0 WHERE address = $1', [u.address])
await notify({ address: u.address, kind: 'test', ref: 'after', title: 'After stop', body: 'x' })
check('emails resume only when re-enabled', mailsFor(email, 'After stop') === 1)
const del = await call('DELETE', '/notify-email', u.token)
check('deleting removes the address entirely', del.status === 200 && ((await sql.query('SELECT 1 FROM notification_emails WHERE address = $1', [u.address])) as unknown[]).length === 0)
await notify({ address: u.address, kind: 'test', ref: 'gone', title: 'After delete', body: 'x' })
check('nothing is emailed after deleting', mailsFor(email, 'After delete') === 0)

console.log = realLog
await sql.query('DELETE FROM notifications WHERE address = $1', [u.address]).catch(() => undefined)
await sql.query('DELETE FROM notification_emails WHERE address = $1', [u.address]).catch(() => undefined)
await sql.query('DELETE FROM users WHERE address = $1', [u.address]).catch(() => undefined)
server.kill()
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
