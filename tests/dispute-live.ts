// End-to-end check of disputes, admin rulings and onchain-anchored reviews against the REAL deployed UbqMarketplace code,
// on a local fork of Arc Testnet.
// USDC on the fork is swapped for a plain test token so we can fund buyers. Nothing touches the real network.
// Run: bun run tests/dispute-live.ts
/* oxlint-disable typescript/no-explicit-any */
import { neon } from '@neondatabase/serverless'
import { readFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, defineChain, http, parseAbi, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { totpAt } from '../server/sec/crypto'
import { MARKETPLACE_DEFAULT_ADDRESS } from '../server/sec/proofs'

const PORT = 3007, FORK_PORT = 8549
const BASE = `http://localhost:${PORT}/api`
const FORK = `http://127.0.0.1:${FORK_PORT}`
const USDC = '0x3600000000000000000000000000000000000000'
const sql = neon(process.env.DATABASE_URL!)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let ok = 0, bad = 0
const check = (n: string, c: boolean, x?: unknown) => { if (c) ok++; else bad++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  ' + JSON.stringify(x)}`) }

const staffKey = generatePrivateKey()
const staffAccount = privateKeyToAccount(staffKey)
const anvil = Bun.spawn(['anvil', '--fork-url', 'https://rpc.testnet.arc.io', '--port', String(FORK_PORT), '--silent'], { stdout: 'ignore', stderr: 'ignore' })
const server = Bun.spawn(['bun', 'run', 'server/index.ts'], { env: { ...process.env, PORT: String(PORT), VERCEL: '', CHAIN_RPC_URL: FORK, ADMIN_BOOTSTRAP_ADDRESSES: staffAccount.address }, stdout: 'ignore', stderr: 'ignore' })

const mp = parseAbi([
  'function registerSeller(bytes32 profileHash)',
  'function anchorListing(bytes32 localId, bytes32 contentHash, uint256 priceUnits)',
  'function fundOrder(bytes32 orderId, address seller, bytes32 localId, bytes32 listingHash, uint256 amount)',
  'function confirmDelivery(bytes32 orderId, address seller)',
  'function refundBuyer(bytes32 orderId, address buyer)',
  'function collectAfterTimeout(bytes32 orderId, address buyer)',
  'function claim(address to)',
  'function claimableOf(address) view returns (uint256)',
  'function openDispute(bytes32 orderId, address buyer, address seller)',
  'function resolveDispute(bytes32 key, bool toSeller, bytes32 reasonHash)',
  'function reclaimAfterDisputeTimeout(bytes32 orderId, address seller)',
  'function anchorReview(bytes32 key, bytes32 reviewHash, uint8 rating)',
  'function admin() view returns (address)',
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
  const headers: Record<string, string> = { 'x-forwarded-for': who?.ip ?? '10.7.0.1' }
  if (who?.token) headers.authorization = `Bearer ${who.token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, any> }
}
let ipN = 40
const login = async (): Promise<Who> => {
  const account = privateKeyToAccount(generatePrivateKey())
  const ip = `10.7.0.${ipN++}`
  const n = await call('POST', '/auth/nonce', { token: '', ip }, { address: account.address })
  const signature = await account.signMessage({ message: n.json.message })
  const v = await call('POST', '/auth/verify', { token: '', ip }, { address: account.address, signature, deviceId: `dispute-live-${ipN}-device` })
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


const orderKeyOf = async (orderId: string) => ((await sql.query('SELECT onchain_order_key AS k FROM orders WHERE id = $1', [orderId])) as any[])[0].k as `0x${string}`
const status = async (w: Who, orderId: string) => (await call('POST', `/payments/${orderId}/recheck`, w, {})).json.status as string

try {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + '/health')).ok && (await rpc('eth_chainId', [])).result) break } catch { /* starting */ }
    await sleep(500)
  }
  const mock = JSON.parse(readFileSync('contracts/out/MockERC20.sol/MockERC20.json', 'utf8')).deployedBytecode.object
  await rpc('anvil_setCode', [USDC, mock])

  const seller = await login(), buyer = await login(), stranger = await login()
  // The staff member signs in with the bootstrap admin key
  const staffIp = `10.7.0.${ipN++}`
  const sn = await call('POST', '/auth/nonce', { token: '', ip: staffIp }, { address: staffAccount.address })
  const sv = await call('POST', '/auth/verify', { token: '', ip: staffIp }, { address: staffAccount.address, signature: await staffAccount.signMessage({ message: sn.json.message }), deviceId: 'dispute-live-staff-device' })
  const staff = { token: sv.json.token as string, ip: staffIp }
  addrs.push(...[seller, buyer, stranger].map((w) => w.account.address.toLowerCase()), staffAccount.address.toLowerCase())

  // The real contract admin acts through an impersonated account on the fork
  const adminAddr = (await pub.readContract({ address: MARKETPLACE_DEFAULT_ADDRESS, abi: mp, functionName: 'admin' })) as `0x${string}`
  await rpc('anvil_impersonateAccount', [adminAddr])
  await rpc('anvil_setBalance', [adminAddr, toHex(10n ** 20n)])
  const adminWallet = createWalletClient({ account: adminAddr, chain, transport: http(FORK) })

  // ── A. Open a dispute ────────────────────────────────────────────────
  const idA = await readyListing(seller, '30.00', 'Dispute test A')
  const A = await fund(buyer, idA)
  await call('POST', `/payments/${A.orderId}/confirm`, buyer, {})
  check('a note that is too short is refused', (await call('POST', `/orders/${A.orderId}/dispute/notes`, buyer, { body: 'bad' })).status === 400)
  check('the buyer can add evidence', (await call('POST', `/orders/${A.orderId}/dispute/notes`, buyer, { body: 'The item never arrived after two weeks.' })).status === 201)
  check('a stranger cannot read or add evidence', (await call('GET', `/orders/${A.orderId}/dispute`, stranger)).status === 404
    && (await call('POST', `/orders/${A.orderId}/dispute/notes`, stranger, { body: 'I am nobody, let me in.' })).status === 404)
  check('the seller can answer', (await call('POST', `/orders/${A.orderId}/dispute/notes`, seller, { body: 'It was posted with tracking on the first day.' })).status === 201)
  check('a stranger cannot open a dispute onchain', await reverts(stranger, 'openDispute', [A.e.orderIdHex, buyer.account.address, seller.account.address]))
  await send(buyer, MARKETPLACE_DEFAULT_ADDRESS, mp, 'openDispute', [A.e.orderIdHex, buyer.account.address, seller.account.address])
  check('the server sees the dispute', (await status(buyer, A.orderId)) === 'disputed')
  check('the item stays reserved during a dispute', (await mine(seller)).find((l) => l.id === idA)?.status === 'reserved')
  check('the seller cannot collect while it is disputed', await reverts(seller, 'collectAfterTimeout', [A.e.orderIdHex, buyer.account.address]))
  const cases = (await sql.query("SELECT COUNT(*)::int AS n FROM cases WHERE kind = 'dispute' AND title LIKE $1", [`%${A.orderId.slice(0, 8)}%`])) as any[]
  check('a dispute case is opened for staff', cases[0].n === 1, cases)
  const view = await call('GET', `/orders/${A.orderId}/dispute`, seller)
  check('both sides see the thread, labelled by role', view.json.notes?.length === 2 && view.json.notes[0].role === 'buyer' && view.json.notes[1].role === 'seller', view.json)

  // ── B. Staff: sign in with an authenticator, read the evidence ────────
  check('a normal user cannot reach the staff disputes', (await call('GET', '/staff/disputes', stranger)).status === 403)
  check('staff must unlock with the authenticator first', (await call('GET', '/staff/disputes', staff)).status === 401)
  const enr = await call('POST', '/staff/totp/enroll', staff, {})
  await call('POST', '/staff/totp/confirm', staff, { code: totpAt(enr.json.secret, Date.now()) })
  const list = await call('GET', '/staff/disputes', staff)
  const row = list.json.disputes?.find((d: any) => d.orderId === A.orderId)
  check('staff see the dispute and the contract admin wallet', !!row && row.notes === 2 && list.json.adminWallet === adminAddr.toLowerCase(), list.json)
  const detail = await call('GET', `/staff/disputes/${A.orderId}`, staff)
  check('staff can read both sides of the evidence', detail.json.notes?.length === 2)

  // ── C. A ruling for the buyer, signed by the contract admin ───────────
  check('a ruling needs an outcome', (await call('POST', `/staff/disputes/${A.orderId}/prepare`, staff, { reason: 'x'.repeat(40) })).status === 400)
  check('a ruling needs real reasoning', (await call('POST', `/staff/disputes/${A.orderId}/prepare`, staff, { outcome: 'buyer', reason: 'ok' })).status === 400)
  const prep = await call('POST', `/staff/disputes/${A.orderId}/prepare`, staff, { outcome: 'buyer', reason: 'The tracking number does not exist, so the seller could not show the item was sent.' })
  check('the server returns the exact call for the admin wallet', prep.json.call?.fn === 'resolveDispute' && prep.json.call.args[1] === 'false' && /^0x[0-9a-f]{64}$/.test(prep.json.reasonHash), prep.json)
  check('the ruling is not confirmed until the admin signs it', (await call('POST', `/staff/disputes/${A.orderId}/confirm`, staff, {})).json.confirmed === false)
  check('only the contract admin can rule onchain', await reverts(stranger, 'resolveDispute', [await orderKeyOf(A.orderId), false, prep.json.reasonHash]))
  const rtx = await (adminWallet as any).writeContract({ address: MARKETPLACE_DEFAULT_ADDRESS, abi: mp, functionName: 'resolveDispute', args: [await orderKeyOf(A.orderId), false, prep.json.reasonHash] })
  await pub.waitForTransactionReceipt({ hash: rtx })
  const conf = await call('POST', `/staff/disputes/${A.orderId}/confirm`, staff, {})
  check('after signing, the ruling is confirmed against the chain', conf.json.confirmed === true && conf.json.status === 'refunded', conf.json)
  check('the item goes back on sale', (await publicIds()).includes(idA))
  const after = await call('GET', `/orders/${A.orderId}/dispute`, buyer)
  check('the buyer can read the written reasoning', after.json.ruling?.outcome === 'buyer' && String(after.json.ruling?.reason).includes('tracking number'), after.json)
  const ledger = (await sql.query("SELECT action FROM audit_log WHERE target = $1 ORDER BY id", [A.orderId])) as any[]
  check('the steps are in the audit log', ledger.some((x) => x.action === 'dispute.ruling_prepared') && ledger.some((x) => x.action === 'dispute.ruling_confirmed'), ledger)

  // ── D. A ruling for the seller ───────────────────────────────────────
  const idB = await readyListing(seller, '20.00', 'Dispute test B')
  const B = await fund(buyer, idB)
  await call('POST', `/payments/${B.orderId}/confirm`, buyer, {})
  await send(seller, MARKETPLACE_DEFAULT_ADDRESS, mp, 'openDispute', [B.e.orderIdHex, buyer.account.address, seller.account.address])
  await status(seller, B.orderId)
  const prepB = await call('POST', `/staff/disputes/${B.orderId}/prepare`, staff, { outcome: 'seller', reason: 'The delivery photo and tracking show the item arrived at the buyer address.' })
  await (adminWallet as any).writeContract({ address: MARKETPLACE_DEFAULT_ADDRESS, abi: mp, functionName: 'resolveDispute', args: [await orderKeyOf(B.orderId), true, prepB.json.reasonHash] })
  await sleep(1000)
  const confB = await call('POST', `/staff/disputes/${B.orderId}/confirm`, staff, {})
  check('a ruling for the seller completes the sale', confB.json.status === 'verified' && confB.json.confirmed === true, confB.json)
  check('and the item is sold', (await mine(seller)).find((l) => l.id === idB)?.status === 'sold')
  check('a ruling cannot be written for an order that is not in dispute', (await call('POST', `/staff/disputes/${B.orderId}/prepare`, staff, { outcome: 'buyer', reason: 'Trying to rule twice on the same order again.' })).status === 409)

  // ── E. Admin silent: the buyer reclaims after the window ──────────────
  const idC = await readyListing(seller, '12.00', 'Dispute test C')
  const C = await fund(buyer, idC)
  await call('POST', `/payments/${C.orderId}/confirm`, buyer, {})
  await send(buyer, MARKETPLACE_DEFAULT_ADDRESS, mp, 'openDispute', [C.e.orderIdHex, buyer.account.address, seller.account.address])
  await status(buyer, C.orderId)
  check('the buyer cannot reclaim early', await reverts(buyer, 'reclaimAfterDisputeTimeout', [C.e.orderIdHex, seller.account.address]))
  await rpc('evm_increaseTime', [7 * 86400 + 5])
  await rpc('evm_mine', [])
  await send(buyer, MARKETPLACE_DEFAULT_ADDRESS, mp, 'reclaimAfterDisputeTimeout', [C.e.orderIdHex, seller.account.address])
  check('a reclaim after the window is recorded as a refund', (await status(buyer, C.orderId)) === 'refunded')

  // ── F. Reviews anchored onchain ──────────────────────────────────────
  const noReview = await call('POST', `/orders/${C.orderId}/review/prepare`, buyer, { rating: 1, body: 'Admin never answered, got my money back.' })
  check('an order reclaimed after admin silence cannot be reviewed', noReview.status === 409, noReview.json)
  check('only the buyer can review', (await call('POST', `/orders/${B.orderId}/review/prepare`, seller, { rating: 5, body: 'I am the seller reviewing myself.' })).status === 404)
  check('a rating must be 1 to 5', (await call('POST', `/orders/${B.orderId}/review/prepare`, buyer, { rating: 0, body: 'Zero is not allowed here.' })).status === 400)
  check('a review needs some words', (await call('POST', `/orders/${B.orderId}/review/prepare`, buyer, { rating: 4, body: 'ok' })).status === 400)
  const pr = await call('POST', `/orders/${B.orderId}/review/prepare`, buyer, { rating: 4, body: 'Slow to answer but the item was as described in the end.' })
  check('a completed order can be reviewed', pr.status === 200 && pr.json.call?.fn === 'anchorReview' && pr.json.call.args[2] === '4', pr.json)
  check('the review is not shown before it is onchain', (await call('POST', `/orders/${B.orderId}/review/confirm`, buyer, {})).status === 202)
  check('the seller cannot post it for the buyer', await reverts(seller, 'anchorReview', [pr.json.call.args[0], pr.json.call.args[1], 4]))
  const rt = await send(buyer, MARKETPLACE_DEFAULT_ADDRESS, mp, 'anchorReview', [pr.json.call.args[0], pr.json.call.args[1], 4])
  const rc = await call('POST', `/orders/${B.orderId}/review/confirm`, buyer, { txHash: rt })
  check('after signing, the review is published', rc.status === 200 && rc.json.ok === true, rc.json)
  const pub1 = await call('GET', `/chain/reviews/${seller.account.address}`)
  const rev = pub1.json.reviews?.[0]
  check('the public list shows it without the buyer identity', pub1.json.reviews?.length === 1 && rev.rating === 4 && !JSON.stringify(rev).includes(buyer.account.address.toLowerCase()), pub1.json)
  const ver = await call('GET', `/chain/reviews/${rev.id}/verify`)
  check('anyone can check the text against the onchain fingerprint', ver.json.matches === true, ver.json)
  check('a second review of the same order is refused', (await call('POST', `/orders/${B.orderId}/review/prepare`, buyer, { rating: 1, body: 'Trying to review the same order twice.' })).status === 409)
  const onchainSeller = await call('GET', `/chain/seller/${seller.account.address}`)
  check('the onchain record shows the rating', onchainSeller.json.seller?.ratingCount === 1 && onchainSeller.json.seller?.rating === 4, onchainSeller.json)

  // Moderation hides the text but nothing else
  check('hiding a review needs a reason', (await call('POST', `/staff/reviews/${rev.id}/hide`, staff, { reason: 'x' })).status === 400)
  check('staff can hide a review that breaks the rules', (await call('POST', `/staff/reviews/${rev.id}/hide`, staff, { reason: 'Contains personal details.' })).status === 200)
  check('a hidden review leaves the public list', (await call('GET', `/chain/reviews/${seller.account.address}`)).json.reviews?.length === 0)

  // ── G. Wallet allow-list ─────────────────────────────────────────────
  const tryCall = (signature: string) => call('POST', '/wallet/contract', undefined, { userToken: 'x'.repeat(20), walletId: 'w', target: 'marketplace', signature, params: [] })
  check('admin-only controls such as setFee stay blocked', (await tryCall('setFee(uint256)')).status === 403 && (await tryCall('pause()')).status === 403)
  check('dispute and review calls pass the allow-list', (await tryCall('openDispute(bytes32,address,address)')).status !== 403 && (await tryCall('anchorReview(bytes32,bytes32,uint8)')).status !== 403)
} finally {
  server.kill()
  anvil.kill()
  const ids = ((await sql.query('SELECT id FROM orders WHERE buyer = ANY($1) OR seller = ANY($1)', [addrs]).catch(() => [])) as any[]).map((r) => r.id)
  await sql.query('DELETE FROM goods_reviews WHERE order_id = ANY($1)', [ids]).catch(() => undefined)
  await sql.query('DELETE FROM dispute_notes WHERE order_id = ANY($1)', [ids]).catch(() => undefined)
  await sql.query('DELETE FROM dispute_rulings WHERE order_id = ANY($1)', [ids]).catch(() => undefined)
  await sql.query("DELETE FROM cases WHERE kind IN ('dispute','payment_anomaly') AND (subject = ANY($1) OR title LIKE ANY($2))", [addrs, ids.map((i: string) => `%${i.slice(0, 8)}%`)]).catch(() => undefined)
  await sql.query('DELETE FROM orders WHERE id = ANY($1)', [ids]).catch(() => undefined)
  await sql.query('DELETE FROM listings WHERE seller = ANY($1)', [addrs]).catch(() => undefined)
  for (const t of ['security_events', 'user_devices', 'risk_assessments', 'consents', 'staff_totp']) {
    await sql.query(`DELETE FROM ${t} WHERE address = ANY($1)`, [addrs]).catch(() => undefined)
  }
  await sql.query('DELETE FROM users WHERE address = ANY($1)', [addrs]).catch(() => undefined)
  console.log(`\n${ok} passed, ${bad} failed`)
}
