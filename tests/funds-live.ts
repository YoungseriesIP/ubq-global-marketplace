/* oxlint-disable typescript/no-explicit-any */
// Wallet history against the real explorer and real database.
import { neon } from '@neondatabase/serverless'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

const PORT = 3012
const BASE = `http://127.0.0.1:${PORT}/api`
const sql = neon(process.env.DATABASE_URL as string)
let pass = 0, fail = 0
const check = (name: string, ok: boolean, extra?: unknown) => { if (ok) { pass++; console.log(`PASS  ${name}`) } else { fail++; console.log(`FAIL  ${name}`, extra ?? '') } }
const server = Bun.spawn(['bun', 'run', 'server/index.ts'], { env: { ...process.env, PORT: String(PORT) }, stdout: 'ignore', stderr: 'ignore' })
for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/health`)).ok) break } catch { /* wait */ } await Bun.sleep(500) }
const call = async (method: string, path: string, token?: string, body?: unknown) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-forwarded-for': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, json: (await r.json().catch(() => ({}))) as any }
}
async function login() {
  const account = privateKeyToAccount(generatePrivateKey())
  const n = await call('POST', '/auth/nonce', undefined, { address: account.address })
  const signature = await account.signMessage({ message: n.json.message })
  const v = await call('POST', '/auth/verify', undefined, { address: account.address, signature, deviceId: crypto.randomUUID() })
  return { token: v.json.token as string, address: account.address.toLowerCase() }
}

const { fetchTransfers } = await import('../server/sec/funds')
const { marketplace } = await import('../server/sec/marketplaceChain')

check('signed-out visitors cannot read wallet history', (await call('GET', '/funds/history')).status === 401)
const u = await login()
const mine = await call('GET', '/funds/history', u.token)
check('a brand-new account has an empty history, not an error', mine.status === 200 && mine.json.transfers.length === 0 && mine.json.unavailable === false, mine.json)

// The marketplace contract has real USDC movements on the explorer: use it to check the real data shape.
const real = await fetchTransfers(marketplace.address as string, marketplace.chainId)
check('the real explorer returns readable transfers', Array.isArray(real) && real.length > 0, real)
const first = real?.[0]
check('each row has a hash, a time, a direction and a plain amount', !!first && /^0x[0-9a-f]{64}$/.test(first.txHash) && first.at > 1_700_000_000_000 && ['in', 'out'].includes(first.direction) && /^\d+\.\d{2,6}$/.test(first.amountUsdc), first)
check('money paid into escrow shows as incoming to the contract', !!real?.some((r) => r.direction === 'in'))

// Alerts: the first check only sets a starting point, so nothing is announced for old history.
await call('GET', '/notifications', u.token)
const n1 = await call('GET', '/notifications', u.token)
check('opening the bell never invents money alerts', !(n1.json.items as { kind: string }[]).some((i) => i.kind === 'funds_received'))
const st = (await sql.query('SELECT last_seen_at FROM wallet_sync WHERE address = $1', [u.address])) as { last_seen_at: number }[]
check('a starting point was recorded for the account', st.length === 1)

await sql.query('DELETE FROM wallet_sync WHERE address = $1', [u.address]).catch(() => undefined)
await sql.query('DELETE FROM users WHERE address = $1', [u.address]).catch(() => undefined)
server.kill()
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
