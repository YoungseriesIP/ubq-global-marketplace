/* oxlint-disable typescript/no-explicit-any */
// Dashboard totals, saved preferences and email choices against the real database.
import { neon } from '@neondatabase/serverless'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
process.env.EMAIL_DEV_MODE = '1'

const PORT = 3011
const BASE = `http://127.0.0.1:${PORT}/api`
const sql = neon(process.env.DATABASE_URL as string)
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

const emailLog: string[] = []
const realLog = console.log
console.log = (...a: unknown[]) => { const s = a.join(' '); if (s.startsWith('[email-dev]')) emailLog.push(s); else realLog(...a) }



const { recordSignIn, makeEmailTicket } = await import('../server/sec/signinEmail')
const u = await login()
const other = await login()
const email = `signin-${crypto.randomUUID().slice(0, 8)}@example.test`

const before = await call('GET', '/me', u.token)
check('a wallet account has no sign-in email', before.json.user.email === null && before.json.user.loginKind === 'wallet', before.json.user)

// The real email-code route must hand back a ticket (needs the dev mailer to read the code).
await call('POST', '/email/request', undefined, { email })
let code: string | null = null
for (let i = 0; i < 20 && !code; i++) { const m = [...lines].reverse().find((l) => l.startsWith('[email-dev]') && l.includes(email)); if (m) code = m.split(' ').pop() ?? null; else await Bun.sleep(250) }
const verified = await call('POST', '/email/verify', undefined, { email, code })
check('a correct code returns a signed ticket, not the email', typeof verified.json.emailTicket === 'string' && !JSON.stringify(verified.json).toLowerCase().includes('signin-'), Object.keys(verified.json))

// A Circle account is simulated by recording the sign-in for this address, as /wallet/session does.
await sql.query("UPDATE users SET method = 'circle' WHERE address = $1", [u.address])
await recordSignIn(u.address, 'forged.ticket', undefined)
check('a forged ticket stores nothing', (await call('GET', '/me', u.token)).json.user.email === null)
await recordSignIn(u.address, verified.json.emailTicket, undefined)
const after = await call('GET', '/me', u.token)
check('after a real email sign-in the owner sees their email', after.json.user.email === email && after.json.user.loginKind === 'email', after.json.user)
check('nobody else sees it', (await call('GET', '/me', other.token)).json.user.email === null)
const raw = await sql.query('SELECT sign_in_email_enc FROM users WHERE address = $1', [u.address]) as { sign_in_email_enc: string }[]
check('it is stored encrypted, not as plain text', !!raw[0].sign_in_email_enc && !raw[0].sign_in_email_enc.toLowerCase().includes('signin-'))
const exp = await call('GET', '/security/export', u.token)
check('the data export includes it for the owner', exp.json.profile.signInEmail === email)

await sql.query("UPDATE users SET method = 'circle', sign_in_email_enc = NULL, login_kind = NULL WHERE address = $1", [other.address])
await recordSignIn(other.address, undefined, 'google')
const g = await call('GET', '/me', other.token)
check('a Google sign-in shows as Google with no email', g.json.user.loginKind === 'google' && g.json.user.email === null, g.json.user)
await recordSignIn(other.address, makeEmailTicket('x@example.test'), undefined)
check('an emailed-code sign-in on the same account switches it to email', (await call('GET', '/me', other.token)).json.user.loginKind === 'email')

console.log = realLog
const addrs = [u.address, other.address]
await sql.query('DELETE FROM notification_emails WHERE address = ANY($1)', [addrs]).catch(() => undefined)
await sql.query('DELETE FROM users WHERE address = ANY($1)', [addrs]).catch(() => undefined)
await sql.query('DELETE FROM email_otps WHERE true AND expires_at < $1', [Date.now()]).catch(() => undefined)
server.kill()
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
