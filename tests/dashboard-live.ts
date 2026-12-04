/* oxlint-disable typescript/no-explicit-any */
// Dashboard totals, saved preferences and email choices against the real database.
import { neon } from '@neondatabase/serverless'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
process.env.EMAIL_DEV_MODE = '1'
const { notify } = await import('../server/sec/notify')

const PORT = 3010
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
const mailsFor = (email: string, subject: string) => emailLog.filter((l) => l.includes(email) && l.includes(subject)).length

const emailLog: string[] = []
const realLog = console.log
console.log = (...a: unknown[]) => { const s = a.join(' '); if (s.startsWith('[email-dev]')) emailLog.push(s); else realLog(...a) }


const u = await login()
const other = await login()
check('signed-out visitors cannot read preferences or the dashboard', (await call('GET', '/me/prefs')).status === 401 && (await call('GET', '/me/dashboard')).status === 401)

const p0 = await call('GET', '/me/prefs', u.token)
check('preferences start at the defaults', p0.json.currency === null && p0.json.country === null && p0.json.emailGroups.orders === true, p0.json)
const junk = await call('PUT', '/me/prefs', u.token, { currency: 'naira', country: 'Nigeria', category: 'Weapons', emailGroups: { disputes: false }, evil: '<script>' })
check('bad values are dropped, good ones kept', junk.json.currency === null && junk.json.country === null && junk.json.category === null && junk.json.emailGroups.disputes === false && junk.json.evil === undefined, junk.json)
const good = await call('PUT', '/me/prefs', u.token, { currency: 'NGN', country: 'NG', category: 'Art', emailGroups: { disputes: false, reviews: true } })
check('good preferences are saved', good.json.currency === 'NGN' && good.json.country === 'NG' && good.json.category === 'Art', good.json)
check('and come back on the next visit', (await call('GET', '/me/prefs', u.token)).json.category === 'Art')
check('preferences are private to each person', (await call('GET', '/me/prefs', other.token)).json.currency === null)
check('an oversized request is refused', (await call('PUT', '/me/prefs', u.token, { currency: 'NGN', pad: 'x'.repeat(3000) })).status === 400)
await call('PUT', '/me/prefs', u.token, { currency: 'NGN', country: 'NG', category: 'Art', emailGroups: { disputes: false } })

// Dashboard totals: seed a few listings and orders directly.
const mk = async (title: string) => (await call('POST', '/listings', other.token, { title, description: 'A fine item for the dashboard test', priceUsdc: '10.00', category: 'Art', location: 'Lagos, Nigeria' })).json.listing.id as string
const l1 = await mk('Dash one'), l2 = await mk('Dash two'), l3 = await mk('Dash three'), l4 = await mk('Dash four')
const ins = (id: string, listing: string, status: string, amount: string) =>
  sql.query(`INSERT INTO orders (id, listing_id, buyer, seller, amount_usdc, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, listing, u.address, other.address, amount, status, Date.now()])
await ins(crypto.randomUUID(), l1, 'verified', '10.00')
await ins(crypto.randomUUID(), l2, 'verified', '15.50')
await ins(crypto.randomUUID(), l3, 'escrowed', '10.00')
await ins(crypto.randomUUID(), l4, 'refunded', '7.00')
const d = await call('GET', '/me/dashboard', u.token)
check('buyer totals add up', d.json.buying.completed === 2 && d.json.buying.spentUsdc === '25.50' && d.json.buying.open === 1 && d.json.buying.refundedUsdc === '7.00', d.json)
const ds = await call('GET', '/me/dashboard', other.token)
check('seller totals add up', ds.json.selling.completed === 2 && ds.json.selling.earnedUsdc === '25.50' && ds.json.selling.open === 1 && ds.json.listings.active === 4, ds.json)
const hist = await call('GET', '/orders/mine', u.token)
check('the order history lists all four with timeline fields', hist.json.orders.length === 4 && 'fundedAt' in hist.json.orders[0] && 'finalAt' in hist.json.orders[0], Object.keys(hist.json.orders[0] ?? {}))

// Email choices: switch order emails on, then check each group is respected.
const email = `prefs-${crypto.randomUUID().slice(0, 8)}@example.test`
await call('POST', '/notify-email/request', u.token, { email })
let code: string | null = null
for (let i = 0; i < 20 && !code; i++) { const m = [...lines].reverse().find((l) => l.startsWith('[email-dev]') && l.includes(email)); if (m) code = m.split(' ').pop() ?? null; else await Bun.sleep(250) }
await call('POST', '/notify-email/verify', u.token, { code })
await notify({ address: u.address, kind: 'order_paid', ref: 'g1', title: 'Group orders', body: 'x' })
await notify({ address: u.address, kind: 'dispute_opened', ref: 'g2', title: 'Group disputes', body: 'x' })
await notify({ address: u.address, kind: 'refund_ready', ref: 'g3', title: 'Group refunds', body: 'x' })
check('an allowed group is emailed', mailsFor(email, 'Group orders') === 1 && mailsFor(email, 'Group refunds') === 1, emailLog)
check('a switched-off group is not emailed', mailsFor(email, 'Group disputes') === 0)
check('but the bell still has it', ((await call('GET', '/notifications', u.token)).json.items as { kind: string }[]).some((i) => i.kind === 'dispute_opened'))

console.log = realLog
const addrs = [u.address, other.address]
await sql.query('DELETE FROM orders WHERE buyer = ANY($1) OR seller = ANY($1)', [addrs]).catch(() => undefined)
await sql.query('DELETE FROM listings WHERE seller = ANY($1)', [addrs]).catch(() => undefined)
await sql.query('DELETE FROM notifications WHERE address = ANY($1)', [addrs]).catch(() => undefined)
await sql.query('DELETE FROM notification_emails WHERE address = ANY($1)', [addrs]).catch(() => undefined)
await sql.query('DELETE FROM user_prefs WHERE address = ANY($1)', [addrs]).catch(() => undefined)
await sql.query('DELETE FROM users WHERE address = ANY($1)', [addrs]).catch(() => undefined)
server.kill()
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
