// End-to-end check of onchain proofs against the REAL deployed UbqMarketplace code, on a local fork of Arc Testnet.
// Nothing is sent to the real network; the fork is thrown away at the end. Database rows it makes are removed.
// Run: bun run tests/chain-live.ts
/* oxlint-disable typescript/no-explicit-any */
import { neon } from '@neondatabase/serverless'
import { createPublicClient, createWalletClient, defineChain, http, parseAbi, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { MARKETPLACE_DEFAULT_ADDRESS, listingKey, listingLocalId } from '../server/sec/proofs'

const PORT = 3005, FORK_PORT = 8547
const BASE = `http://localhost:${PORT}/api`
const FORK = `http://127.0.0.1:${FORK_PORT}`
const sql = neon(process.env.DATABASE_URL!)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let ok = 0, bad = 0
const check = (n: string, c: boolean, x?: unknown) => { if (c) ok++; else bad++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  ' + JSON.stringify(x)}`) }

const anvil = Bun.spawn(['anvil', '--fork-url', 'https://rpc.testnet.arc.io', '--port', String(FORK_PORT), '--silent'], { stdout: 'ignore', stderr: 'ignore' })
const server = Bun.spawn(['bun', 'run', 'server/index.ts'], { env: { ...process.env, PORT: String(PORT), VERCEL: '', CHAIN_RPC_URL: FORK }, stdout: 'ignore', stderr: 'ignore' })

const abi = parseAbi([
  'function registerSeller(bytes32 profileHash)',
  'function anchorListing(bytes32 localId, bytes32 contentHash, uint256 priceUnits)',
  'function listingKeyOf(address seller, bytes32 localId) pure returns (bytes32)',
])
const chain = defineChain({ id: 5042002, name: 'Arc Testnet fork', nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 }, rpcUrls: { default: { http: [FORK] } } })
const pub = createPublicClient({ chain, transport: http(FORK) })
const rpc = (method: string, params: unknown[]) => fetch(FORK, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then((r) => r.json())

type Who = { account: ReturnType<typeof privateKeyToAccount>; token: string; ip: string }
const call = async (method: string, path: string, who?: Who, body?: unknown) => {
  const headers: Record<string, string> = { 'x-forwarded-for': who?.ip ?? '10.5.0.1' }
  if (who) headers.authorization = `Bearer ${who.token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, any> }
}
let ipN = 30
const login = async (): Promise<Who> => {
  const account = privateKeyToAccount(generatePrivateKey())
  const ip = `10.5.0.${ipN++}`
  const n = await call('POST', '/auth/nonce', { account, token: '', ip }, { address: account.address })
  const signature = await account.signMessage({ message: n.json.message })
  const v = await call('POST', '/auth/verify', { account, token: '', ip }, { address: account.address, signature, deviceId: `chain-live-${ipN}-device` })
  return { account, token: v.json.token, ip }
}
const addrs: string[] = []

try {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + '/health')).ok && (await rpc('eth_chainId', [])).result) break } catch { /* starting */ }
    await sleep(500)
  }
  const info = await call('GET', '/chain/marketplace')
  check('the server knows the deployed contract', info.json.enabled === true && info.json.address === MARKETPLACE_DEFAULT_ADDRESS, info.json)
  check('the config tells the app about it', (await call('GET', '/config')).json.marketplace?.address === MARKETPLACE_DEFAULT_ADDRESS)

  const seller = await login(), other = await login()
  addrs.push(seller.account.address.toLowerCase(), other.account.address.toLowerCase())
  check('an invalid seller address is refused', (await call('GET', '/chain/seller/not-an-address')).status === 400)
  const before = await call('GET', `/chain/seller/${seller.account.address}`)
  check('a new wallet shows as not registered, with no sales', before.json.seller?.registered === false && before.json.seller?.completedSales === 0, before.json)

  const made = await call('POST', '/listings', seller, { title: 'Chain test item', description: 'Made by an automated check.', priceUsdc: '12.50', category: 'Other', location: 'Test', countryCode: 'NG' })
  const id = made.json.listing?.id as string
  check('a new listing starts without a proof', made.json.listing?.proof?.anchored === false, made.json.listing)

  // The local key rule must match the real contract
  const localId = listingLocalId(id)
  const onchainKey = await pub.readContract({ address: MARKETPLACE_DEFAULT_ADDRESS, abi, functionName: 'listingKeyOf', args: [seller.account.address, localId] })
  check('our listing key matches the deployed contract', onchainKey === listingKey(seller.account.address, localId), onchainKey)

  // Prepare
  check('preparing needs a sign-in', (await call('POST', `/chain/listings/${id}/prepare`)).status === 401)
  check('another user cannot prepare it', (await call('POST', `/chain/listings/${id}/prepare`, other)).status === 404)
  const prep = await call('POST', `/chain/listings/${id}/prepare`, seller)
  check('a new seller is asked to register and anchor', prep.status === 200 && prep.json.calls?.map((c: any) => c.fn).join() === 'registerSeller,anchorListing', prep.json)
  check('confirming before anything is onchain says pending', (await call('POST', `/chain/listings/${id}/confirm`, seller, {})).status === 202)

  // Sign the two calls for real on the fork
  await rpc('anvil_setBalance', [seller.account.address, toHex(10n ** 20n)])
  const wallet = createWalletClient({ account: seller.account, chain, transport: http(FORK) })
  const [reg, anc] = prep.json.calls as Array<{ fn: string; args: string[] }>
  const t1 = await wallet.writeContract({ address: MARKETPLACE_DEFAULT_ADDRESS, abi, functionName: 'registerSeller', args: [reg.args[0] as `0x${string}`] })
  await pub.waitForTransactionReceipt({ hash: t1 })
  const t2 = await wallet.writeContract({ address: MARKETPLACE_DEFAULT_ADDRESS, abi, functionName: 'anchorListing', args: [anc.args[0] as `0x${string}`, anc.args[1] as `0x${string}`, BigInt(anc.args[2])] })
  await pub.waitForTransactionReceipt({ hash: t2 })

  const conf = await call('POST', `/chain/listings/${id}/confirm`, seller, { txHash: t2 })
  check('after signing, the server confirms the proof from the contract', conf.status === 200 && conf.json.ok === true, conf.json)
  const listed = (await call('GET', '/listings')).json.listings.find((l: any) => l.id === id)
  check('the public listing now shows a current proof', listed?.proof?.anchored === true && listed?.proof?.current === true && listed?.proof?.tx === t2, listed?.proof)
  const after = await call('GET', `/chain/seller/${seller.account.address}`)
  check('the seller now shows as registered onchain', after.json.seller?.registered === true, after.json)

  // Editing makes the proof stale; re-anchoring only needs one step
  await call('PATCH', `/listings/${id}`, seller, { priceUsdc: '15.00' })
  const stale = (await call('GET', '/listings')).json.listings.find((l: any) => l.id === id)
  check('after an edit the old proof is shown as out of date', stale?.proof?.anchored === true && stale?.proof?.current === false, stale?.proof)
  const prep2 = await call('POST', `/chain/listings/${id}/prepare`, seller)
  check('re-anchoring needs only the anchor step', prep2.json.calls?.map((c: any) => c.fn).join() === 'anchorListing', prep2.json)
  const a2 = prep2.json.calls[0].args as string[]
  const t3 = await wallet.writeContract({ address: MARKETPLACE_DEFAULT_ADDRESS, abi, functionName: 'anchorListing', args: [a2[0] as `0x${string}`, a2[1] as `0x${string}`, BigInt(a2[2])] })
  await pub.waitForTransactionReceipt({ hash: t3 })
  check('the new proof is accepted', (await call('POST', `/chain/listings/${id}/confirm`, seller, { txHash: t3 })).status === 200)
  const fresh = (await call('GET', '/listings')).json.listings.find((l: any) => l.id === id)
  check('the proof is current again', fresh?.proof?.current === true, fresh?.proof)
  const prep3 = await call('POST', `/chain/listings/${id}/prepare`, seller)
  check('an up-to-date listing needs nothing more', prep3.json.alreadyAnchored === true && prep3.json.calls?.length === 0, prep3.json)

  // The wallet allow-list only accepts the three proof calls
  const bad1 = await call('POST', '/wallet/contract', undefined, { userToken: 'x'.repeat(20), walletId: 'w', target: 'marketplace', signature: 'resolveDispute(bytes32,bool,bytes32)', params: [] })
  check('the wallet service refuses other marketplace calls', bad1.status === 403, bad1)
} finally {
  server.kill()
  anvil.kill()
  await sql.query('DELETE FROM listings WHERE seller = ANY($1)', [addrs]).catch(() => undefined)
  for (const t of ['security_events', 'user_devices', 'risk_assessments', 'consents']) {
    await sql.query(`DELETE FROM ${t} WHERE address = ANY($1)`, [addrs]).catch(() => undefined)
  }
  await sql.query('DELETE FROM users WHERE address = ANY($1)', [addrs]).catch(() => undefined)
  console.log(`\n${ok} passed, ${bad} failed`)
}
