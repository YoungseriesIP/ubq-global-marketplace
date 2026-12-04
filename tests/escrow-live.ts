// End-to-end check of escrow purchases against the REAL deployed UbqMarketplace code, on a local fork of Arc Testnet.
// USDC on the fork is swapped for a plain test token so we can fund buyers. Nothing touches the real network.
// Run: bun run tests/escrow-live.ts
/* oxlint-disable typescript/no-explicit-any */
import { neon } from '@neondatabase/serverless'
import { readFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, defineChain, http, parseAbi, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { MARKETPLACE_DEFAULT_ADDRESS } from '../server/sec/proofs'

const PORT = 3006, FORK_PORT = 8548
const BASE = `http://localhost:${PORT}/api`
const FORK = `http://127.0.0.1:${FORK_PORT}`
const USDC = '0x3600000000000000000000000000000000000000'
const FEE_WALLET = '0x515ec70e2ce3a5eb47a59fc98630d3fc94b131a7'
const sql = neon(process.env.DATABASE_URL!)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let ok = 0, bad = 0
const check = (n: string, c: boolean, x?: unknown) => { if (c) ok++; else bad++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  ' + JSON.stringify(x)}`) }

const anvil = Bun.spawn(['anvil', '--fork-url', 'https://rpc.testnet.arc.io', '--port', String(FORK_PORT), '--silent'], { stdout: 'ignore', stderr: 'ignore' })
const server = Bun.spawn(['bun', 'run', 'server/index.ts'], { env: { ...process.env, PORT: String(PORT), VERCEL: '', CHAIN_RPC_URL: FORK }, stdout: 'ignore', stderr: 'ignore' })

const mp = parseAbi([
  'function registerSeller(bytes32 profileHash)',
  'function anchorListing(bytes32 localId, bytes32 contentHash, uint256 priceUnits)',
  'function fundOrder(bytes32 orderId, address seller, bytes32 localId, bytes32 listingHash, uint256 amount)',
  'function confirmDelivery(bytes32 orderId, address seller)',
  'function refundBuyer(bytes32 orderId, address buyer)',
  'function collectAfterTimeout(bytes32 orderId, address buyer)',
  'function claim(address to)',
  'function claimableOf(address) view returns (uint256)',
])
const erc20 = parseAbi([
  'function mint(address to, uint256 amount)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function balanceOf(address) view returns (uint256)',
])
const chain = defineChain({ id: 5042002, name: 'Arc Testnet fork', nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 }, rpcUrls: { default: { http: [FORK] } } })
const pub = createPublicClient({ chain, transport: http(FORK) })
const rpc = (method: string, params: unknown[]) => fetch(FORK, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then((r) => r.json())

type Who = { account: ReturnType<typeof privateKeyToAccount>; token: string; ip: string; wallet: ReturnType<typeof createWalletClient> }
const call = async (method: string, path: string, who?: Pick<Who, 'token' | 'ip'>, body?: unknown) => {
  const headers: Record<string, string> = { 'x-forwarded-for': who?.ip ?? '10.6.0.1' }
  if (who?.token) headers.authorization = `Bearer ${who.token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, any> }
}
let ipN = 40
const login = async (): Promise<Who> => {
  const account = privateKeyToAccount(generatePrivateKey())
  const ip = `10.6.0.${ipN++}`
  const n = await call('POST', '/auth/nonce', { token: '', ip }, { address: account.address })
  const signature = await account.signMessage({ message: n.json.message })
  const v = await call('POST', '/auth/verify', { token: '', ip }, { address: account.address, signature, deviceId: `escrow-live-${ipN}-device` })
  await rpc('anvil_setBalance', [account.address, toHex(10n ** 20n)])
  return { account, token: v.json.token, ip, wallet: createWalletClient({ account, chain, transport: http(FORK) }) }
}
const addrs: string[] = []
const send = async (w: Who, address: `0x${string}`, abi: any, functionName: string, args: unknown[]) => {
  const hash = await (w.wallet as any).writeContract({ address, abi, functionName, args })
  await pub.waitForTransactionReceipt({ hash })
  return hash as `0x${string}`
}
const reverts = async (w: Who, functionName: string, args: unknown[]) => {
  try { await (w.wallet as any).writeContract({ address: MARKETPLACE_DEFAULT_ADDRESS, abi: mp, functionName, args }); return false } catch { return true }
}

/** A listing that is registered, anchored and ready to buy. */
async function readyListing(seller: Who, price: string, title: string) {
  const made = await call('POST', '/listings', seller, { title, description: 'Made by an automated escrow check.', priceUsdc: price, category: 'Other', location: 'Test', countryCode: 'NG' })
  const id = made.json.listing?.id as string
  const prep = await call('POST', `/chain/listings/${id}/prepare`, seller)
  let last: `0x${string}` = '0x'
  for (const c of prep.json.calls as Array<{ fn: string; args: string[] }>) {
    const args = c.fn === 'anchorListing' ? [c.args[0], c.args[1], BigInt(c.args[2])] : [c.args[0]]
    last = await send(seller, MARKETPLACE_DEFAULT_ADDRESS, mp, c.fn, args)
  }
  const conf = await call('POST', `/chain/listings/${id}/confirm`, seller, { txHash: last })
  if (conf.status !== 200) throw new Error('anchor failed ' + JSON.stringify(conf.json))
  return id
}
/** Buyer asks the server, approves the token, funds the escrow. Returns the order id and details. */
async function fund(buyer: Who, listingId: string, extra = 0n) {
  const pre = await call('POST', '/payments/precheck', buyer, { listingId })
  if (pre.json.mode !== 'escrow') return { pre }
  const e = pre.json.escrow
  const units = BigInt(Math.round(Number(pre.json.amountUsdc) * 1_000_000)) + extra
  await send(buyer, USDC, erc20, 'mint', [buyer.account.address, units])
  await send(buyer, USDC, erc20, 'approve', [MARKETPLACE_DEFAULT_ADDRESS, units])
  const tx = await send(buyer, MARKETPLACE_DEFAULT_ADDRESS, mp, 'fundOrder', [e.orderIdHex, e.seller, e.localId, e.contentHash, units])
  return { pre, e, units, tx, orderId: pre.json.orderId as string }
}
const publicIds = async () => ((await call('GET', '/listings')).json.listings as any[]).map((l) => l.id)
const mine = async (w: Who) => ((await call('GET', '/listings/mine', w)).json.listings as any[])
const usdc = async (a: string) => (await pub.readContract({ address: USDC, abi: erc20, functionName: 'balanceOf', args: [a as `0x${string}`] })) as bigint

try {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + '/health')).ok && (await rpc('eth_chainId', [])).result) break } catch { /* starting */ }
    await sleep(500)
  }
  // The fork's USDC becomes a plain test token (the real one is a native-coin wrapper that stock anvil cannot run).
  const mock = JSON.parse(readFileSync('contracts/out/MockERC20.sol/MockERC20.json', 'utf8')).deployedBytecode.object
  await rpc('anvil_setCode', [USDC, mock])

  const seller = await login(), buyer = await login(), buyer2 = await login(), stranger = await login()
  // The fee wallet may already hold real credits on the live contract, so compare against that starting point.
  const feeBase = (await pub.readContract({ address: MARKETPLACE_DEFAULT_ADDRESS, abi: mp, functionName: 'claimableOf', args: [FEE_WALLET] })) as bigint
  addrs.push(...[seller, buyer, buyer2, stranger].map((w) => w.account.address.toLowerCase()))

  // ── 1. Happy path ───────────────────────────────────────────────────────
  const idA = await readyListing(seller, '25.00', 'Escrow test item A')
  const noProof = await call('POST', '/listings', seller, { title: 'No proof item', description: 'Direct payment path.', priceUsdc: '5.00', category: 'Other', location: 'Test', countryCode: 'NG' })
  const direct = await call('POST', '/payments/precheck', buyer2, { listingId: noProof.json.listing.id })
  check('a listing without a proof still uses the direct payment path', direct.json.mode === undefined && direct.json.payTo === seller.account.address.toLowerCase(), direct.json)

  const a = await fund(buyer, idA)
  check('a proven listing starts an escrow purchase', a.pre.json.mode === 'escrow' && a.pre.json.escrow?.contract === MARKETPLACE_DEFAULT_ADDRESS, a.pre.json)
  const early = await call('POST', `/payments/${a.orderId}/confirm`, buyer, {})
  check('the server sees the money in escrow', early.json.status === 'escrowed', early.json)
  check('the item leaves the public shelf while it is held', !(await publicIds()).includes(idA))
  check('the seller sees it as reserved', (await mine(seller)).find((l) => l.id === idA)?.status === 'reserved')
  check('nobody else can buy it meanwhile', (await call('POST', '/payments/precheck', buyer2, { listingId: idA })).status === 404)
  check('the contract holds the money', (await usdc(MARKETPLACE_DEFAULT_ADDRESS)) >= a.units!)
  check('a stranger cannot read or sync someone else\'s order', (await call('POST', `/payments/${a.orderId}/recheck`, stranger)).status === 404)
  check('a stranger cannot confirm someone else\'s order', (await call('POST', `/payments/${a.orderId}/confirm`, stranger, {})).status === 404)

  // Only the buyer can release the money; the seller cannot
  check('the seller cannot confirm delivery for the buyer', await reverts(seller, 'confirmDelivery', [a.e.orderIdHex, seller.account.address]))
  await send(buyer, MARKETPLACE_DEFAULT_ADDRESS, mp, 'confirmDelivery', [a.e.orderIdHex, seller.account.address])
  const done = await call('POST', `/payments/${a.orderId}/recheck`, seller)
  check('after the buyer confirms, the order is complete', done.json.status === 'verified', done.json)
  check('the item is marked sold', (await mine(seller)).find((l) => l.id === idA)?.status === 'sold')
  const sellerNews = await call('GET', '/notifications', seller)
  const kinds = (sellerNews.json.items as { kind: string }[]).map((i) => i.kind)
  check('the seller was told about the paid order and the release', kinds.includes('order_paid') && kinds.includes('payment_released'), kinds)
  check('the buyer was told the order is complete', ((await call('GET', '/notifications', buyer)).json.items as { kind: string }[]).some((i) => i.kind === 'order_complete'))
  check('notifications can be marked read', (await call('POST', '/notifications/read', seller, {})).status === 200 && (await call('GET', '/notifications', seller)).json.unread === 0)
  check('strangers cannot read someone else\'s notifications', (await call('GET', '/notifications', undefined)).status === 401)
  const claimable = await call('GET', '/chain/claimable', seller)
  check('the seller has 98% waiting to withdraw', claimable.json.claimableUsdc === '24.5', claimable.json)
  const feeBefore = await usdc(FEE_WALLET)
  await send(seller, MARKETPLACE_DEFAULT_ADDRESS, mp, 'claim', [seller.account.address])
  check('the seller withdrew exactly that amount', (await usdc(seller.account.address)) === 24_500_000n)
  check('the fee wallet can withdraw its 2%', ((await pub.readContract({ address: MARKETPLACE_DEFAULT_ADDRESS, abi: mp, functionName: 'claimableOf', args: [FEE_WALLET] })) as bigint) - feeBase === 500_000n && feeBefore >= 0n)
  const rec = await call('GET', `/payments/${a.orderId}/receipt`, buyer)
  check('the receipt shows an escrow order', rec.json.receipt?.escrow === true && rec.json.receipt?.verified === true, rec.json)
  const sellerStats = await call('GET', `/chain/seller/${seller.account.address}`)
  check('the seller\'s onchain record counts the sale', sellerStats.json.seller?.completedSales === 1 && sellerStats.json.seller?.completedVolumeUsdc === '25', sellerStats.json)

  // ── 2. Refund by the seller ─────────────────────────────────────────────
  const idB = await readyListing(seller, '10.00', 'Escrow test item B')
  const b = await fund(buyer2, idB)
  await call('POST', `/payments/${b.orderId}/confirm`, buyer2, {})
  check('a stranger cannot refund an order', await reverts(stranger, 'refundBuyer', [b.e.orderIdHex, buyer2.account.address]))
  await send(seller, MARKETPLACE_DEFAULT_ADDRESS, mp, 'refundBuyer', [b.e.orderIdHex, buyer2.account.address])
  const ref = await call('POST', `/payments/${b.orderId}/recheck`, buyer2)
  check('a seller refund is recorded as refunded', ref.json.status === 'refunded', ref.json)
  check('the item goes back on sale', (await publicIds()).includes(idB))
  check('the buyer can withdraw the full amount', ((await pub.readContract({ address: MARKETPLACE_DEFAULT_ADDRESS, abi: mp, functionName: 'claimableOf', args: [buyer2.account.address] })) as bigint) === b.units)

  // ── 3. Seller collects after the waiting period ─────────────────────────
  const idC = await readyListing(seller, '8.00', 'Escrow test item C')
  const c = await fund(buyer, idC)
  await call('POST', `/payments/${c.orderId}/confirm`, buyer, {})
  check('the seller cannot collect early', await reverts(seller, 'collectAfterTimeout', [c.e.orderIdHex, buyer.account.address]))
  const info = await call('GET', '/chain/marketplace')
  check('the server reports the 14-day waiting period', info.json.releaseTimeoutSeconds === 14 * 86400, info.json)
  await rpc('evm_increaseTime', [14 * 86400 + 5])
  await rpc('evm_mine', [])
  await send(seller, MARKETPLACE_DEFAULT_ADDRESS, mp, 'collectAfterTimeout', [c.e.orderIdHex, buyer.account.address])
  const col = await call('POST', `/payments/${c.orderId}/recheck`, seller)
  check('collecting after the waiting period completes the sale', col.json.status === 'verified', col.json)

  // ── 4. A payment that does not match the order ──────────────────────────
  const idD = await readyListing(seller, '6.00', 'Escrow test item D')
  const d = await fund(buyer2, idD, 1_000_000n)
  const odd = await call('POST', `/payments/${d.orderId}/confirm`, buyer2, {})
  check('an overpayment is still held and tracked', odd.json.status === 'escrowed', odd.json)
  const cases = await sql.query("SELECT COUNT(*)::int AS n FROM cases WHERE kind = 'payment_anomaly' AND subject = $1", [buyer2.account.address.toLowerCase()])
  check('and a review case is opened for it', (cases[0] as any).n >= 1, cases)

  // ── 5. Never funded ─────────────────────────────────────────────────────
  const idE = await readyListing(seller, '4.00', 'Escrow test item E')
  const pre = await call('POST', '/payments/precheck', stranger, { listingId: idE })
  const unpaid = await call('POST', `/payments/${pre.json.orderId}/confirm`, stranger, {})
  check('an order that was never funded is not marked paid', unpaid.json.status === 'escrow_pending', unpaid.json)
  check('and the item stays on sale', (await publicIds()).includes(idE))
  const again = await call('POST', '/payments/precheck', stranger, { listingId: idE })
  check('asking again reuses the same open order', again.json.orderId === pre.json.orderId && again.json.reused === true, again.json)
  check('the wallet service allows the escrow calls only for the marketplace contract', (await call('POST', '/wallet/contract', undefined, { userToken: 'x'.repeat(20), walletId: 'w', target: 'marketplace', signature: 'setFee(uint256)', params: [] })).status === 403)
} finally {
  server.kill()
  anvil.kill()
  await sql.query('DELETE FROM notifications WHERE address = ANY($1)', [addrs]).catch(() => undefined)
  await sql.query('DELETE FROM orders WHERE buyer = ANY($1) OR seller = ANY($1)', [addrs]).catch(() => undefined)
  await sql.query('DELETE FROM listings WHERE seller = ANY($1)', [addrs]).catch(() => undefined)
  await sql.query('DELETE FROM cases WHERE subject = ANY($1)', [addrs]).catch(() => undefined)
  for (const t of ['security_events', 'user_devices', 'risk_assessments', 'consents', 'restrictions']) {
    await sql.query(`DELETE FROM ${t} WHERE address = ANY($1)`, [addrs]).catch(() => undefined)
  }
  await sql.query('DELETE FROM users WHERE address = ANY($1)', [addrs]).catch(() => undefined)
  console.log(`\n${ok} passed, ${bad} failed`)
}
