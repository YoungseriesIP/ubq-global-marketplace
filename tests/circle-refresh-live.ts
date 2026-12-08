/* oxlint-disable typescript/no-explicit-any */
// The quiet renewal of the hour-long wallet token, against the real database and Circle's test service.
import { neon } from '@neondatabase/serverless'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { encryptSecret } from '../server/sec/crypto'

const PORT = 3013
const BASE = `http://127.0.0.1:${PORT}/api`
const sql = neon(process.env.DATABASE_URL as string)
let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => { if (ok) { pass++; console.log(`PASS  ${name}`) } else { fail++; console.log(`FAIL  ${name}`, extra ?? '') } }
const server = Bun.spawn(['bun', 'run', 'server/index.ts'], { env: { ...process.env, PORT: String(PORT) }, stdout: 'ignore', stderr: 'ignore' })
for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/health`)).ok) break } catch { /* wait */ } await Bun.sleep(500) }
const call = async (method: string, path: string, token?: string, body?: unknown) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-forwarded-for': `10.8.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any }
}
async function login() {
  const account = privateKeyToAccount(generatePrivateKey())
  const n = await call('POST', '/auth/nonce', undefined, { address: account.address })
  const signature = await account.signMessage({ message: n.json.message })
  const v = await call('POST', '/auth/verify', undefined, { address: account.address, signature, deviceId: crypto.randomUUID() })
  return { token: v.json.token as string, address: account.address.toLowerCase() }
}

check('signed-out visitors cannot renew a wallet token', (await call('POST', '/circle/refresh', undefined, {})).status === 401)

const wallet = await login()
const w = await call('POST', '/circle/refresh', wallet.token, {})
check('a wallet user is sent to sign in again, not given a token', w.status === 409 && w.json.reauth === true && !w.json.userToken, w)

const email = await login()
await sql.query("UPDATE users SET method = 'circle', login_kind = 'email', sign_in_email_enc = $2 WHERE address = $1", [email.address, encryptSecret(`refresh-${Date.now()}@example.test`)])
const ok = await call('POST', '/circle/refresh', email.token, {})
check('an email sign-in gets a fresh wallet token quietly', ok.status === 200 && typeof ok.json.userToken === 'string' && ok.json.userToken.length > 20 && typeof ok.json.encryptionKey === 'string', ok)
const again = await call('POST', '/circle/refresh', email.token, {})
check('it can be renewed again later in the day', again.status === 200 && again.json.userToken !== ok.json.userToken, again.status)
const sess = await call('POST', '/wallet/balance', undefined, { userToken: ok.json.userToken, walletId: 'none' })
check('the renewed token is accepted by the wallet service (no "expired" error)', !/expired/i.test(JSON.stringify(sess.json)), sess.json)

const google = await login()
await sql.query("UPDATE users SET method = 'circle', login_kind = 'google', sign_in_email_enc = NULL WHERE address = $1", [google.address])
const g = await call('POST', '/circle/refresh', google.token, {})
check('a Google sign-in must sign in again (no silent renewal)', g.status === 409 && g.json.reauth === true && !g.json.userToken, g)

const old = await login()
await sql.query("UPDATE users SET method = 'circle', login_kind = NULL, sign_in_email_enc = NULL WHERE address = $1", [old.address])
const o = await call('POST', '/circle/refresh', old.token, {})
check('an account with no stored email must sign in again', o.status === 409 && !o.json.userToken, o)

const addrs = [wallet.address, email.address, google.address, old.address]
await sql.query('DELETE FROM security_events WHERE address = ANY($1)', [addrs]).catch(() => undefined)
await sql.query('DELETE FROM users WHERE address = ANY($1)', [addrs]).catch(() => undefined)
server.kill()
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
