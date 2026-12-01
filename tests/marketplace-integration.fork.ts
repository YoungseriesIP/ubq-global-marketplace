import { createEvmEnv } from '@circlefin/compass-testing/evm';
import {
  encodeFunctionData, decodeFunctionResult, decodeErrorResult, parseEventLogs, keccak256, toHex,
  stringToBytes, parseAbi, zeroAddress, parseEther,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import artifact from '/home/user/app/contracts/out/UbqMarketplace.sol/UbqMarketplace.json' with { type: 'json' };

const M = '0x0e9fa5ee5bcd8948fd984e4bf950cc3b6d534635';
const USDC = '0x3600000000000000000000000000000000000000';
const ADMIN = '0x1e38e05b344008e6fc355ff7900f8684fb5562af';
const FEE_RECIPIENT = '0x515ec70e2ce3a5eb47a59fc98630d3fc94b131a7';
const DAY = 86400;
const zeroHashV = '0x0000000000000000000000000000000000000000000000000000000000000000';
const abi = artifact.abi as any;
const erc20 = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function totalSupply() view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function approve(address,uint256) returns (bool)',
  'function allowance(address,address) view returns (uint256)',
]);
const U = (n: number) => BigInt(Math.round(n * 1e6)); // USDC units (6dp)
const lc = (s: string) => s.toLowerCase();
const H = (s: string) => keccak256(stringToBytes(s));
const js = (v: any) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x));

const proxyChains = (process.env.RPC_PROXY_CHAINS ?? '').split(',');
const RPC_URL =
  process.env.RPC_PROXY_BASE_URL && proxyChains.includes('Arc_Testnet')
    ? `${process.env.RPC_PROXY_BASE_URL}/api/rpc/Arc_Testnet?_rpc_token=${process.env.RPC_PROXY_TOKEN}`
    : undefined;

const env = await createEvmEnv({ chain: 'Arc_Testnet', products: ['usdc'], rpcUrl: RPC_URL });
let failed = false;
let rid = 0;
let curTx: string[] = [];

async function rpc(method: string, params: any[] = []) {
  const r = await fetch(env.rpcUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method, params }),
  });
  return (await r.json()) as any;
}
const errAbi = [...abi.filter((x: any) => x.type === 'error')];

async function read(fn: string, args: any[] = []) {
  const data = encodeFunctionData({ abi, functionName: fn, args });
  const r = await rpc('eth_call', [{ to: M, data }, 'latest']);
  if (r.error) throw new Error(`read ${fn} reverted ${js(r.error)}`);
  return decodeFunctionResult({ abi, functionName: fn, data: r.result }) as any;
}
async function bal(addr: string): Promise<bigint> {
  const data = encodeFunctionData({ abi: erc20, functionName: 'balanceOf', args: [addr as any] });
  const r = await rpc('eth_call', [{ to: USDC, data }, 'latest']);
  if (r.error) throw new Error(`balanceOf reverted ${js(r.error)}`);
  return BigInt(r.result);
}
async function receipt(hash: string) {
  for (let i = 0; i < 40; i++) {
    const r = await rpc('eth_getTransactionReceipt', [hash]);
    if (r.result) return r.result;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error('no receipt ' + hash);
}
async function sendRaw(from: string, to: string, data: string) {
  const hash = await env.handle.impersonate(from, (f: string) => env.send({ from: f, to, data }));
  const rc = await receipt(hash);
  curTx.push(hash);
  if (rc.status !== '0x1') throw new Error(`tx ${hash} failed status ${rc.status}`);
  return { hash, rc };
}
async function send(from: string, fn: string, args: any[] = []) {
  const r = await sendRaw(from, M, encodeFunctionData({ abi, functionName: fn, args }));
  const events = parseEventLogs({ abi, logs: r.rc.logs.filter((l: any) => lc(l.address) === M) as any });
  return { ...r, events };
}
async function usdcApprove(from: string, amt: bigint) {
  return sendRaw(from, USDC, encodeFunctionData({ abi: erc20, functionName: 'approve', args: [M, amt] }));
}
/** eth_call from `from`; expect the named custom error (or any revert if name null). */
async function expectRevert(from: string, fn: string, args: any[], name: string | null, to = M) {
  const data = encodeFunctionData({ abi, functionName: fn, args });
  const r = await rpc('eth_call', [{ from, to, data }, 'latest']);
  if (!r.error) throw new Error(`${fn} did NOT revert (expected ${name ?? 'revert'})`);
  if (name === null) return 'reverted';
  const d = r.error.data;
  if (!d || typeof d !== 'string' || d === '0x') throw new Error(`${fn} reverted without data: ${js(r.error)}`);
  const dec = decodeErrorResult({ abi: errAbi, data: d as any });
  if (dec.errorName !== name) throw new Error(`${fn} reverted ${dec.errorName}(${js(dec.args)}) expected ${name}`);
  return `${name}${dec.args && dec.args.length ? '(' + js(dec.args) + ')' : ''}`;
}
async function warp(sec: number) {
  await rpc('evm_increaseTime', [sec]);
  await rpc('evm_mine', []);
}
function eq(a: any, b: any, label = '') {
  const x = typeof a === 'string' ? lc(a) : a;
  const y = typeof b === 'string' ? lc(b) : b;
  if (x !== y) throw new Error(`${label} expected ${js(b)} got ${js(a)}`);
}
function ev(events: any[], name: string) {
  const e = events.find((x) => x.eventName === name);
  if (!e) throw new Error(`event ${name} not emitted (got ${events.map((x) => x.eventName)})`);
  return e.args;
}
async function t(name: string, fn: () => Promise<string | void>) {
  const s = Date.now();
  curTx = [];
  try {
    const detail = await fn();
    console.log(js({ testName: name, status: 'PASS', detail: detail ?? '', txs: curTx, durationMs: Date.now() - s }));
  } catch (e: any) {
    failed = true;
    console.log(js({ testName: name, status: 'FAIL', error: String(e?.message ?? e).slice(0, 600), txs: curTx, durationMs: Date.now() - s }));
  }
}
async function fresh(usdcUnits: bigint, gasUsdc = 5n) {
  const pk = generatePrivateKey();
  const a = privateKeyToAccount(pk);
  const acct: any = { address: a.address, privateKey: pk };
  await env.fund(acct, 'native', gasUsdc * 10n ** 18n);
  if (usdcUnits > 0n) await env.fund(acct, 'usdc', usdcUnits);
  return a.address as string;
}
async function gas(addr: string) {
  await env.fund({ address: addr, privateKey: '0x' } as any, 'native', 5n * 10n ** 18n);
}
const rand = () => privateKeyToAccount(generatePrivateKey()).address as string;
const S = { None: 0, Funded: 1, Disputed: 2, Released: 3, ResolvedToSeller: 4, ResolvedToBuyer: 5, Refunded: 6, AutoReleased: 7, Reclaimed: 8 };

async function registerAndAnchor(seller: string, localId: string, hash: string, price: bigint, profile = H('profile-' + seller)) {
  await send(seller, 'registerSeller', [profile]);
  await send(seller, 'anchorListing', [localId, hash, price]);
}
async function newOrder(buyer: string, seller: string, localId: string, hash: string, amount: bigint, fn = 'fundOrder') {
  const orderId = H('order-' + crypto.randomUUID());
  await usdcApprove(buyer, amount);
  const r = await send(buyer, fn, [orderId, seller, localId, hash, amount]);
  const key = await read('orderKey', [buyer, seller, orderId]);
  return { orderId, key: key as string, ...r };
}
const getOrder = async (key: string) => (await read('getOrder', [key])) as any;
async function claimTo(owner: string, expected: bigint) {
  const to = rand();
  const credBefore = await read('credits', [owner]);
  const cBal = await bal(M);
  const totCredBefore = await read('totalCredits');
  const r = await send(owner, 'claim', [to]);
  eq(credBefore, expected, 'credit before claim');
  eq(await bal(to), expected, 'recipient USDC balance');
  eq(await read('credits', [owner]), 0n, 'credit after');
  eq(cBal - (await bal(M)), expected, 'contract USDC decrease');
  eq(totCredBefore - (await read('totalCredits')), expected, 'totalCredits decrease');
  const c = ev(r.events, 'Claimed');
  eq(c.owner, owner); eq(c.to, to); eq(c.amount, expected);
  return { to, ...r };
}

try {
  // ───────────────────────── Setup probes ─────────────────────────
  const chainId = BigInt((await rpc('eth_chainId')).result);
  const ts = await rpc('eth_call', [{ to: USDC, data: encodeFunctionData({ abi: erc20, functionName: 'totalSupply' }) }, 'latest']);
  if (ts.error) {
    console.log('HARNESS ISSUE: arc-precompiles-missing ' + js(ts.error));
    env.shutdown().catch(() => {});
    process.exit(2);
  }

  await t('fork is Arc Testnet and USDC totalSupply readable', async () => {
    eq(chainId, 5042002n, 'chainId');
    return `chainId=${chainId} USDC.totalSupply=${BigInt(ts.result)} decimals=${BigInt((await rpc('eth_call', [{ to: USDC, data: encodeFunctionData({ abi: erc20, functionName: 'decimals' }) }, 'latest'])).result)}`;
  });

  await t('live deployed bytecode matches Foundry artifact (immutables masked)', async () => {
    const live = (await rpc('eth_getCode', [M, 'latest'])).result as string;
    if (!live || live === '0x') throw new Error('no code at address on fork');
    const local = (artifact as any).deployedBytecode.object as string;
    const refs = Object.values((artifact as any).deployedBytecode.immutableReferences).flat() as any[];
    const mask = (hex: string) => {
      const b = hex.slice(2).split('');
      for (const r of refs) for (let i = r.start * 2; i < (r.start + r.length) * 2; i++) b[i] = '0';
      return b.join('').toLowerCase();
    };
    const la = mask(live);
    const lb = mask(local.startsWith('0x') ? local : '0x' + local);
    const lenOk = la.length === lb.length;
    let diffs = 0, first = -1;
    if (lenOk) for (let i = 0; i < la.length; i++) if (la[i] !== lb[i]) { diffs++; if (first < 0) first = i; }
    // immutable values embedded in live code
    const slot = (start: number) => '0x' + live.slice(2 + start * 2, 2 + (start + 32) * 2);
    const imm = Object.entries((artifact as any).deployedBytecode.immutableReferences).map(([id, rs]: any) => `${id}:${slot(rs[0].start)}`);
    if (!lenOk || diffs > 0) throw new Error(`bytecode differs: liveLen=${la.length / 2} localLen=${lb.length / 2} diffNibbles=${diffs} firstAt=${first} imm=${imm.join(',')}`);
    return `identical after masking ${refs.length} immutable slots; len=${la.length / 2} bytes; immutables=${imm.join(' ')}`;
  });

  await t('initial state matches constructor settings', async () => {
    eq(await read('usdc'), USDC, 'usdc');
    eq(await read('admin'), ADMIN, 'admin');
    eq(await read('pauser'), ADMIN, 'pauser');
    eq(await read('feeRecipient'), FEE_RECIPIENT, 'feeRecipient');
    eq(await read('feeBps'), 200n, 'feeBps');
    eq(await read('releaseTimeout'), BigInt(14 * DAY), 'releaseTimeout');
    eq(await read('disputeTimeout'), BigInt(7 * DAY), 'disputeTimeout');
    eq(await read('pendingAdmin'), zeroAddress, 'pendingAdmin');
    eq(await read('paused'), false, 'paused');
    eq(await read('TARGET_CHAIN_ID'), 5042002n, 'TARGET_CHAIN_ID');
    eq(await read('MAX_FEE_BPS'), 500n, 'MAX_FEE_BPS');
    eq(await read('name'), 'Ubiquitous Global Marketplace Seller', 'name');
    eq(await read('symbol'), 'UBQSELLER', 'symbol');
    const esc = await read('totalEscrowed'), cr = await read('totalCredits'), b = await bal(M);
    return `admin=pauser=${ADMIN} feeRecipient ok feeBps=200 release=14d dispute=7d paused=false; baseline totalEscrowed=${esc} totalCredits=${cr} usdcBalance=${b}`;
  });
  const baseEsc: bigint = await read('totalEscrowed');
  const baseCr: bigint = await read('totalCredits');
  const baseBal = await bal(M);
  const baseSurplus = baseBal - baseEsc - baseCr;

  // fee recipient & admin need gas
  await gas(ADMIN);
  await gas(FEE_RECIPIENT);

  const sellerA = await fresh(0n);
  const sellerB = await fresh(0n);
  const stranger = await fresh(U(10));
  const other = rand();
  const LID = H('listing-A1');
  const LID2 = H('listing-A2');
  const HASH1 = H('content-v1');
  const HASH2 = H('content-v2');
  const HASH_UNANCHORED = H('content-never-anchored');
  const PRICE = U(100);
  const profA = H('profile-A');
  const tokenA = BigInt(sellerA);

  // ───────────────────────── registerSeller + badge ─────────────────────────
  await t('registerSeller: mints soulbound badge, emits SellerRegistered, stores profile', async () => {
    const r = await send(sellerA, 'registerSeller', [profA]);
    const e = ev(r.events, 'SellerRegistered');
    eq(e.seller, sellerA); eq(e.tokenId, tokenA); eq(e.profileHash, profA);
    eq(await read('balanceOf', [sellerA]), 1n, 'balanceOf');
    eq(await read('ownerOf', [tokenA]), sellerA, 'ownerOf');
    const s = await read('getSeller', [sellerA]);
    eq(s.registered, true); eq(s.profileHash, profA);
    return `tokenId=uint160(seller)=${tokenA}`;
  });
  await t('registerSeller: second call reverts AlreadyRegistered; zero profile reverts EmptyHash', async () => {
    const a = await expectRevert(sellerA, 'registerSeller', [H('x')], 'AlreadyRegistered');
    const b = await expectRevert(sellerB, 'registerSeller', [zeroHashV], 'EmptyHash');
    return `${a}; ${b}`;
  });
  await t('updateProfile: seller ok, unregistered reverts NotRegistered, zero hash reverts EmptyHash', async () => {
    const np = H('profile-A-v2');
    const r = await send(sellerA, 'updateProfile', [np]);
    const e = ev(r.events, 'ProfileUpdated'); eq(e.oldHash, profA); eq(e.newHash, np);
    eq((await read('getSeller', [sellerA])).profileHash, np);
    const a = await expectRevert(stranger, 'updateProfile', [np], 'NotRegistered');
    const b = await expectRevert(sellerA, 'updateProfile', [zeroHashV], 'EmptyHash');
    return `${a}; ${b}`;
  });
  await t('badge is soulbound: transferFrom / safeTransferFrom / approve / setApprovalForAll all revert Soulbound', async () => {
    const out: string[] = [];
    out.push(await expectRevert(sellerA, 'transferFrom', [sellerA, other, tokenA], 'Soulbound'));
    out.push(await expectRevert(sellerA, 'safeTransferFrom', [sellerA, other, tokenA], 'Soulbound'));
    out.push(await expectRevert(sellerA, 'safeTransferFrom', [sellerA, other, tokenA, '0x'], 'Soulbound'));
    out.push(await expectRevert(stranger, 'transferFrom', [sellerA, stranger, tokenA], 'Soulbound'));
    out.push(await expectRevert(sellerA, 'approve', [other, tokenA], 'Soulbound'));
    out.push(await expectRevert(sellerA, 'setApprovalForAll', [other, true], 'Soulbound'));
    eq(await read('ownerOf', [tokenA]), sellerA, 'owner unchanged');
    eq(await read('getApproved', [tokenA]), zeroAddress, 'no approval');
    eq(await read('supportsInterface', ['0x80ac58cd']), true, 'ERC721 interface');
    return out.join(' | ');
  });

  // ───────────────────────── anchorListing ─────────────────────────
  await t('anchorListing: unregistered / zero hash / zero price revert', async () => {
    const a = await expectRevert(stranger, 'anchorListing', [LID, HASH1, PRICE], 'NotRegistered');
    const b = await expectRevert(sellerA, 'anchorListing', [LID, zeroHashV, PRICE], 'EmptyHash');
    const c = await expectRevert(sellerA, 'anchorListing', [LID, HASH1, 0n], 'ZeroAmount');
    return `${a}; ${b}; ${c}`;
  });
  await t('anchorListing: v1 with price records proof, price, version=1', async () => {
    const r = await send(sellerA, 'anchorListing', [LID, HASH1, PRICE]);
    const e = ev(r.events, 'ListingAnchored');
    const lk = await read('listingKeyOf', [sellerA, LID]);
    eq(e.listingKey, lk); eq(e.seller, sellerA); eq(e.contentHash, HASH1); eq(e.localId, LID); eq(e.version, 1n); eq(e.priceUnits, PRICE);
    if ((await read('verifyListing', [sellerA, LID, HASH1])) === 0n) throw new Error('verifyListing 0');
    eq(await read('listingPriceOf', [sellerA, LID, HASH1]), PRICE, 'price');
    const l = await read('listings', [lk]);
    eq(l[0], sellerA); eq(l[1], HASH1); eq(l[2], 1n);
    return `listingKey=${lk}`;
  });
  await t('anchorListing: duplicate hash reverts HashAlreadyAnchored; v2 adds version 2 with its own price, v1 price immutable', async () => {
    const a = await expectRevert(sellerA, 'anchorListing', [LID, HASH1, U(5)], 'HashAlreadyAnchored');
    const r = await send(sellerA, 'anchorListing', [LID, HASH2, U(150)]);
    eq(ev(r.events, 'ListingAnchored').version, 2n);
    eq(await read('listingPriceOf', [sellerA, LID, HASH2]), U(150), 'v2 price');
    eq(await read('listingPriceOf', [sellerA, LID, HASH1]), PRICE, 'v1 price unchanged');
    eq((await read('listings', [await read('listingKeyOf', [sellerA, LID])]))[1], HASH2, 'latestHash');
    return a;
  });
  await t('anchorListing: listing keys are seller-namespaced (design doc says another seller reverts "ID owned by another"; code lets sellerB use same localId on its own key)', async () => {
    await send(sellerB, 'registerSeller', [H('profile-B')]);
    const r = await send(sellerB, 'anchorListing', [LID, HASH1, U(7)]);
    eq(ev(r.events, 'ListingAnchored').version, 1n);
    eq(await read('listingPriceOf', [sellerA, LID, HASH1]), PRICE, 'sellerA key unaffected');
    eq(await read('listingPriceOf', [sellerB, LID, HASH1]), U(7), 'sellerB own key');
    return 'NotListingSeller is unreachable via anchorListing: same localId under another seller is a different key (DEVIATION from design doc "ID owned by another" revert; benign, anti-squatting by construction)';
  });
  await t('anchorListing: second listing id for sellerA', async () => {
    await send(sellerA, 'anchorListing', [LID2, HASH1, U(20)]);
    eq(await read('listingPriceOf', [sellerA, LID2, HASH1]), U(20));
  });

  // ───────────────────────── fundOrder ─────────────────────────
  const buyer1 = await fresh(U(1000));
  let o1: any;
  await t('fundOrder: validation reverts (zero amount, self purchase, unregistered seller, empty hash, unanchored, below price, existing)', async () => {
    const oid = H('v-order');
    const out: string[] = [];
    out.push(await expectRevert(buyer1, 'fundOrder', [oid, sellerA, LID, HASH1, 0n], 'ZeroAmount'));
    out.push(await expectRevert(sellerA, 'fundOrder', [oid, sellerA, LID, HASH1, PRICE], 'SelfPurchase'));
    out.push(await expectRevert(buyer1, 'fundOrder', [oid, stranger, LID, HASH1, PRICE], 'NotRegistered'));
    out.push(await expectRevert(buyer1, 'fundOrder', [oid, sellerA, LID, zeroHashV, PRICE], 'EmptyHash'));
    out.push(await expectRevert(buyer1, 'fundOrder', [oid, sellerA, LID, HASH_UNANCHORED, PRICE], 'ListingNotAnchored'));
    out.push(await expectRevert(buyer1, 'fundOrder', [oid, sellerA, H('no-such-listing'), HASH1, PRICE], 'ListingNotAnchored'));
    // sellerB's hash under sellerA's namespace
    out.push(await expectRevert(buyer1, 'fundOrder', [oid, sellerB, LID2, HASH1, PRICE], 'ListingNotAnchored'));
    await usdcApprove(buyer1, U(1000));
    out.push(await expectRevert(buyer1, 'fundOrder', [oid, sellerA, LID, HASH1, PRICE - 1n], 'BelowListingPrice'));
    out.push(await expectRevert(buyer1, 'fundOrder', [oid, sellerA, LID, HASH2, U(149.999999)], 'BelowListingPrice'));
    return out.join(' | ');
  });
  await t('fundOrder: without USDC allowance reverts', async () => {
    const b = await fresh(U(200));
    return await expectRevert(b, 'fundOrder', [H('noallow'), sellerA, LID, HASH1, PRICE], null);
  });
  await t('fundOrder: exact price against anchored hash escrows USDC, snapshots fee 200 + feeRecipient, emits OrderFunded', async () => {
    const e0 = await read('totalEscrowed'); const b0 = await bal(M); const bb0 = await bal(buyer1);
    o1 = await newOrder(buyer1, sellerA, LID, HASH1, PRICE);
    const e = ev(o1.events, 'OrderFunded');
    eq(e.orderKey, o1.key); eq(e.seller, sellerA); eq(e.buyer, buyer1); eq(e.amount, PRICE); eq(e.feeBps, 200n); eq(e.feeRecipient, FEE_RECIPIENT);
    eq(e.listingHash, HASH1); eq(e.listingKey, await read('listingKeyOf', [sellerA, LID]));
    const o = await getOrder(o1.key);
    eq(o.status, S.Funded); eq(o.amount, PRICE); eq(o.feeBps, 200n); eq(o.feeRecipient, FEE_RECIPIENT); eq(o.buyer, buyer1); eq(o.seller, sellerA); eq(o.listingHash, HASH1);
    eq((await read('totalEscrowed')) - e0, PRICE, 'totalEscrowed delta');
    eq((await bal(M)) - b0, PRICE, 'contract USDC delta');
    eq(bb0 - (await bal(buyer1)) >= PRICE, true, 'buyer paid at least price');
    return `escrow delta=${PRICE} orderKey=${o1.key} buyerUSDCDelta(incl. gas)=${bb0 - (await bal(buyer1))}`;
  });
  await t('fundOrder: duplicate orderId by same buyer reverts OrderAlreadyExists; another buyer may reuse the orderId (S7)', async () => {
    await usdcApprove(buyer1, PRICE);
    const a = await expectRevert(buyer1, 'fundOrder', [o1.orderId, sellerA, LID, HASH1, PRICE], 'OrderAlreadyExists');
    const buyerX = await fresh(U(200));
    await usdcApprove(buyerX, PRICE);
    const r = await send(buyerX, 'fundOrder', [o1.orderId, sellerA, LID, HASH1, PRICE]);
    const k2 = await read('orderKey', [buyerX, sellerA, o1.orderId]);
    eq(ev(r.events, 'OrderFunded').orderKey, k2);
    eq((await getOrder(o1.key)).buyer, buyer1, 'original untouched');
    // clean up buyerX's order via seller refund so it does not linger
    await send(sellerA, 'refundBuyer', [o1.orderId, buyerX]);
    return a;
  });
  await t('deposit(): alias funds an order identically; overpaying above price is accepted and fully escrowed', async () => {
    const b = await fresh(U(300));
    const e0 = await read('totalEscrowed');
    const o = await newOrder(b, sellerA, LID, HASH2, U(175), 'deposit');
    const ord = await getOrder(o.key);
    eq(ord.amount, U(175)); eq(ord.status, S.Funded);
    eq((await read('totalEscrowed')) - e0, U(175));
    await send(sellerA, 'refundBuyer', [o.orderId, b]);
    return 'deposit amount 175 > price 150 accepted';
  });
  await t('fundOrder: older version stays purchasable at its original (lower) price', async () => {
    const b = await fresh(U(300));
    const o = await newOrder(b, sellerA, LID, HASH1, PRICE);
    eq((await getOrder(o.key)).listingHash, HASH1);
    await send(sellerA, 'refundBuyer', [o.orderId, b]);
  });

  // ───────────────────────── confirmDelivery + claim ─────────────────────────
  await t('confirmDelivery: non-buyers revert NotBuyer', async () => {
    const a = await expectRevert(sellerA, 'confirmDelivery', [o1.orderId, sellerA], 'NotBuyer');
    const b = await expectRevert(stranger, 'confirmDelivery', [o1.orderId, sellerA], 'NotBuyer');
    return `${a}; ${b}`;
  });
  const feeCred0: bigint = await read('credits', [FEE_RECIPIENT]);
  await t('confirmDelivery: 98/2 split credited, status Released, seller stats updated', async () => {
    const sCred0 = await read('credits', [sellerA]);
    const s0 = await read('getSeller', [sellerA]);
    const tc0 = await read('totalCredits'); const te0 = await read('totalEscrowed');
    const r = await send(buyer1, 'confirmDelivery', [o1.orderId, sellerA]);
    const e = ev(r.events, 'OrderCompleted');
    eq(e.status, S.Released); eq(e.sellerCredit, U(98)); eq(e.feeCredit, U(2));
    eq((await read('credits', [sellerA])) - sCred0, U(98), 'seller credit');
    eq((await read('credits', [FEE_RECIPIENT])) - feeCred0, U(2), 'fee credit');
    eq((await getOrder(o1.key)).status, S.Released);
    eq(te0 - (await read('totalEscrowed')), PRICE, 'escrow released');
    eq((await read('totalCredits')) - tc0, PRICE, 'credits +amount');
    const s1 = await read('getSeller', [sellerA]);
    eq(s1.completedSales - s0.completedSales, 1n); eq(s1.completedVolume - s0.completedVolume, PRICE);
    await expectRevert(buyer1, 'confirmDelivery', [o1.orderId, sellerA], 'InvalidStatus');
    return `sellerCredit=98000000 feeCredit=2000000 (sum=${PRICE})`;
  });
  await t('claim(to): rejects zero address, contract address, and holders with no credit', async () => {
    const a = await expectRevert(sellerA, 'claim', [zeroAddress], 'ZeroAddress');
    const b = await expectRevert(sellerA, 'claim', [M], 'InvalidAddress');
    const c = await expectRevert(stranger, 'claim', [other], 'NothingToClaim');
    return `${a}; ${b}; ${c}`;
  });
  await t('claim(to): seller redirects 98 USDC to a different address; credit zeroed; second claim reverts', async () => {
    const r = await claimTo(sellerA, U(98));
    const a = await expectRevert(sellerA, 'claim', [r.to], 'NothingToClaim');
    const logs = r.rc.logs.map((l: any) => `${l.address}:${l.topics[0].slice(0, 10)}`).join(',');
    return `98 USDC -> ${r.to}; receipt logs: ${logs}; ${a}`;
  });
  await t('claim(to): fee recipient claims its fee credit to another wallet', async () => {
    const expected = await read('credits', [FEE_RECIPIENT]);
    if (expected < U(2)) throw new Error('fee credit < 2');
    const r = await claimTo(FEE_RECIPIENT, expected);
    return `fee credit claimed=${expected}`;
  });

  // ───────────────────────── refundBuyer ─────────────────────────
  let oRef: any; let buyerRef: string;
  await t('refundBuyer: only seller; full amount to buyer credit, no fee; buyer claims', async () => {
    buyerRef = await fresh(U(300));
    oRef = await newOrder(buyerRef, sellerA, LID, HASH1, PRICE);
    const a = await expectRevert(buyerRef, 'refundBuyer', [oRef.orderId, buyerRef], 'NotSeller');
    const b = await expectRevert(stranger, 'refundBuyer', [oRef.orderId, buyerRef], 'NotSeller');
    const fc0 = await read('credits', [FEE_RECIPIENT]);
    const r = await send(sellerA, 'refundBuyer', [oRef.orderId, buyerRef]);
    const e = ev(r.events, 'OrderRefunded'); eq(e.status, S.Refunded); eq(e.amount, PRICE);
    eq(await read('credits', [buyerRef]), PRICE, 'buyer credit');
    eq(await read('credits', [FEE_RECIPIENT]), fc0, 'no fee on refund');
    eq((await getOrder(oRef.key)).status, S.Refunded);
    const c = await expectRevert(sellerA, 'refundBuyer', [oRef.orderId, buyerRef], 'InvalidStatus');
    await claimTo(buyerRef, PRICE);
    return `${a}; ${b}; ${c}; buyer claimed 100 USDC`;
  });

  // ───────────────────────── fee snapshot (S3) ─────────────────────────
  await t('fee is snapshotted at funding: admin setFee(500) later does not change an existing order; new order uses 5%', async () => {
    const b1 = await fresh(U(300)), b2 = await fresh(U(300));
    const oOld = await newOrder(b1, sellerA, LID, HASH1, PRICE);
    await send(ADMIN, 'setFee', [500n]);
    const oNew = await newOrder(b2, sellerA, LID, HASH1, PRICE);
    const rOld = await send(b1, 'confirmDelivery', [oOld.orderId, sellerA]);
    const rNew = await send(b2, 'confirmDelivery', [oNew.orderId, sellerA]);
    await send(ADMIN, 'setFee', [200n]);
    eq(ev(rOld.events, 'OrderCompleted').feeCredit, U(2), 'old order fee 2%');
    eq(ev(rNew.events, 'OrderCompleted').feeCredit, U(5), 'new order fee 5%');
    eq(await read('feeBps'), 200n, 'fee restored');
    return 'old order fee=2000000 (200bps), order funded at 500bps fee=5000000; fee restored to 200';
  });
  await t('fee rounding: tiny order (1 unit, 33 units) split sums to amount', async () => {
    const lid = H('tiny'); const hh = H('tiny-h');
    await send(sellerA, 'anchorListing', [lid, hh, 1n]);
    const b = await fresh(U(5));
    const o1_ = await newOrder(b, sellerA, lid, hh, 33n);
    const r = await send(b, 'confirmDelivery', [o1_.orderId, sellerA]);
    const e = ev(r.events, 'OrderCompleted');
    eq(e.sellerCredit + e.feeCredit, 33n, 'sum');
    return `33 units -> seller ${e.sellerCredit} fee ${e.feeCredit}`;
  });

  // ───────────────────────── collectAfterTimeout ─────────────────────────
  await t('collectAfterTimeout: wrong caller, too early revert; after 14 days seller collects 98/2 (AutoReleased)', async () => {
    const b = await fresh(U(300));
    const o = await newOrder(b, sellerA, LID, HASH1, PRICE);
    const a = await expectRevert(sellerA, 'collectAfterTimeout', [o.orderId, b], 'TimeoutNotReached');
    const w = await expectRevert(b, 'collectAfterTimeout', [o.orderId, b], 'NotSeller');
    await warp(14 * DAY - 3600);
    const a2 = await expectRevert(sellerA, 'collectAfterTimeout', [o.orderId, b], 'TimeoutNotReached');
    await warp(3600 + 5);
    const sc0 = await read('credits', [sellerA]);
    const r = await send(sellerA, 'collectAfterTimeout', [o.orderId, b]);
    const e = ev(r.events, 'OrderCompleted');
    eq(e.status, S.AutoReleased); eq(e.sellerCredit, U(98)); eq(e.feeCredit, U(2));
    eq((await read('credits', [sellerA])) - sc0, U(98));
    eq((await getOrder(o.key)).status, S.AutoReleased);
    // keep for review test
    (globalThis as any).autoOrder = { ...o, buyer: b };
    return `${a}; ${w}; 13d23h: ${a2}; after 14d: paid 98/2`;
  });

  // ───────────────────────── disputes ─────────────────────────
  const reason = H('reason: delivered as described');
  const reason2 = H('reason: item not as described');
  let dBuyer: string, dOrder: any;
  await t('openDispute: buyer opens (Funded->Disputed, openDisputes+1); non-party reverts NotParty; cannot reopen', async () => {
    dBuyer = await fresh(U(300));
    dOrder = await newOrder(dBuyer, sellerA, LID, HASH1, PRICE);
    const s0 = await read('getSeller', [sellerA]);
    const a = await expectRevert(stranger, 'openDispute', [dOrder.orderId, dBuyer, sellerA], 'NotParty');
    const r = await send(dBuyer, 'openDispute', [dOrder.orderId, dBuyer, sellerA]);
    const e = ev(r.events, 'DisputeOpened'); eq(e.openedBy, dBuyer);
    const o = await getOrder(dOrder.key); eq(o.status, S.Disputed); if (o.disputedAt === 0n) throw new Error('disputedAt 0');
    eq((await read('getSeller', [sellerA])).openDisputes - s0.openDisputes, 1n);
    const b = await expectRevert(dBuyer, 'openDispute', [dOrder.orderId, dBuyer, sellerA], 'InvalidStatus');
    const c = await expectRevert(sellerA, 'refundBuyer', [dOrder.orderId, dBuyer], 'InvalidStatus');
    const d = await expectRevert(dBuyer, 'confirmDelivery', [dOrder.orderId, sellerA], 'InvalidStatus');
    return `${a}; ${b}; refund while disputed: ${c}; confirm while disputed: ${d}`;
  });
  await t('resolveDispute: stranger/seller/buyer revert NotAdmin; empty reason reverts EmptyHash; non-disputed reverts InvalidStatus', async () => {
    const a = await expectRevert(stranger, 'resolveDispute', [dOrder.key, true, reason], 'NotAdmin');
    const b = await expectRevert(sellerA, 'resolveDispute', [dOrder.key, true, reason], 'NotAdmin');
    const c = await expectRevert(dBuyer, 'resolveDispute', [dOrder.key, false, reason], 'NotAdmin');
    const d = await expectRevert(ADMIN, 'resolveDispute', [dOrder.key, true, zeroHashV], 'EmptyHash');
    const nb = await fresh(U(300));
    const fo = await newOrder(nb, sellerA, LID, HASH1, PRICE);
    const e = await expectRevert(ADMIN, 'resolveDispute', [fo.key, true, reason], 'InvalidStatus');
    await send(sellerA, 'refundBuyer', [fo.orderId, nb]);
    return `${a}; ${b}; ${c}; ${d}; ${e}`;
  });
  await t('resolveDispute(toSeller=true, reasonHash): 98/2 to seller+fee, reason/resolver stored, disputesWon++', async () => {
    const s0 = await read('getSeller', [sellerA]);
    const sc0 = await read('credits', [sellerA]); const fc0 = await read('credits', [FEE_RECIPIENT]);
    const r = await send(ADMIN, 'resolveDispute', [dOrder.key, true, reason]);
    const e = ev(r.events, 'DisputeResolved');
    eq(e.toSeller, true); eq(e.reasonHash, reason); eq(e.resolver, ADMIN);
    const c = ev(r.events, 'OrderCompleted'); eq(c.status, S.ResolvedToSeller); eq(c.sellerCredit, U(98)); eq(c.feeCredit, U(2));
    const o = await getOrder(dOrder.key); eq(o.status, S.ResolvedToSeller); eq(o.reasonHash, reason); eq(o.resolver, ADMIN);
    eq((await read('credits', [sellerA])) - sc0, U(98)); eq((await read('credits', [FEE_RECIPIENT])) - fc0, U(2));
    const s1 = await read('getSeller', [sellerA]);
    eq(s0.openDisputes - s1.openDisputes, 1n, 'openDisputes'); eq(s1.disputesResolved - s0.disputesResolved, 1n); eq(s1.disputesWon - s0.disputesWon, 1n);
    const a = await expectRevert(ADMIN, 'resolveDispute', [dOrder.key, false, reason], 'InvalidStatus');
    (globalThis as any).resolvedToSeller = { ...dOrder, buyer: dBuyer };
    return `resolver=${ADMIN} reasonHash=${reason}; re-resolve: ${a}`;
  });
  await t('resolveDispute(toSeller=false, reasonHash): full refund credit to buyer (no fee), disputesLost++; seller-opened dispute', async () => {
    const b = await fresh(U(300));
    const o = await newOrder(b, sellerA, LID, HASH1, PRICE);
    const rOpen = await send(sellerA, 'openDispute', [o.orderId, b, sellerA]);
    eq(ev(rOpen.events, 'DisputeOpened').openedBy, sellerA);
    const s0 = await read('getSeller', [sellerA]); const fc0 = await read('credits', [FEE_RECIPIENT]);
    const r = await send(ADMIN, 'resolveDispute', [o.key, false, reason2]);
    const e = ev(r.events, 'DisputeResolved'); eq(e.toSeller, false); eq(e.reasonHash, reason2);
    eq(ev(r.events, 'OrderRefunded').status, S.ResolvedToBuyer);
    eq(await read('credits', [b]), PRICE, 'buyer credit');
    eq(await read('credits', [FEE_RECIPIENT]), fc0, 'no fee');
    const s1 = await read('getSeller', [sellerA]);
    eq(s1.disputesLost - s0.disputesLost, 1n); eq(s0.openDisputes - s1.openDisputes, 1n);
    eq((await getOrder(o.key)).reasonHash, reason2);
    (globalThis as any).resolvedToBuyer = { ...o, buyer: b };
    return 'buyer credited 100 USDC, no fee';
  });

  // ───────────────────────── reclaimAfterDisputeTimeout ─────────────────────────
  await t('reclaimAfterDisputeTimeout: too early / not buyer revert; after 7 days admin can NOT resolve, buyer reclaims', async () => {
    const b = await fresh(U(300));
    const o = await newOrder(b, sellerA, LID, HASH1, PRICE);
    await send(b, 'openDispute', [o.orderId, b, sellerA]);
    const s0 = await read('getSeller', [sellerA]);
    const a = await expectRevert(b, 'reclaimAfterDisputeTimeout', [o.orderId, sellerA], 'TimeoutNotReached');
    await warp(7 * DAY - 3600);
    const a2 = await expectRevert(b, 'reclaimAfterDisputeTimeout', [o.orderId, sellerA], 'TimeoutNotReached');
    // admin can still resolve right before deadline (probe only, via eth_call): should NOT revert
    const probe = await rpc('eth_call', [{ from: ADMIN, to: M, data: encodeFunctionData({ abi, functionName: 'resolveDispute', args: [o.key, true, reason] }) }, 'latest']);
    if (probe.error) throw new Error('admin resolve should still be possible 1h before deadline: ' + js(probe.error));
    await warp(3600 + 5);
    const adm1 = await expectRevert(ADMIN, 'resolveDispute', [o.key, true, reason], 'DisputeDeadlinePassed');
    const adm2 = await expectRevert(ADMIN, 'resolveDispute', [o.key, false, reason], 'DisputeDeadlinePassed');
    const w = await expectRevert(sellerA, 'reclaimAfterDisputeTimeout', [o.orderId, sellerA], 'NotBuyer');
    const r = await send(b, 'reclaimAfterDisputeTimeout', [o.orderId, sellerA]);
    eq(ev(r.events, 'OrderRefunded').status, S.Reclaimed);
    eq((await getOrder(o.key)).status, S.Reclaimed);
    eq(await read('credits', [b]), PRICE, 'buyer credit');
    const s1 = await read('getSeller', [sellerA]);
    eq(s0.openDisputes - s1.openDisputes, 1n, 'openDisputes--'); eq(s1.disputesLost, s0.disputesLost, 'disputesLost unchanged'); eq(s1.disputesResolved, s0.disputesResolved, 'disputesResolved unchanged');
    const after = await expectRevert(ADMIN, 'resolveDispute', [o.key, true, reason], 'InvalidStatus');
    (globalThis as any).reclaimed = { ...o, buyer: b };
    return `${a}; 6d23h: ${a2}; after 7d admin: ${adm1} / ${adm2}; non-buyer: ${w}; after reclaim: ${after}`;
  });

  // ───────────────────────── anchorReview ─────────────────────────
  await t('anchorReview: rules (buyer only, once, rating 1..5, non-empty hash, final status only)', async () => {
    const rvh = H('review-1');
    const sA0 = await read('getSeller', [sellerA]);
    // order not final
    const bf = await fresh(U(300));
    const fo = await newOrder(bf, sellerA, LID, HASH1, PRICE);
    const nf = await expectRevert(bf, 'anchorReview', [fo.key, rvh, 5], 'InvalidStatus');
    await send(bf, 'confirmDelivery', [fo.orderId, sellerA]);
    const out: string[] = [`funded: ${nf}`];
    out.push('nonbuyer: ' + await expectRevert(stranger, 'anchorReview', [fo.key, rvh, 5], 'NotBuyer'));
    out.push('seller: ' + await expectRevert(sellerA, 'anchorReview', [fo.key, rvh, 5], 'NotBuyer'));
    out.push('unknown key: ' + await expectRevert(bf, 'anchorReview', [H('nonexistent'), rvh, 5], 'NotBuyer'));
    out.push('rating0: ' + await expectRevert(bf, 'anchorReview', [fo.key, rvh, 0], 'InvalidRating'));
    out.push('rating6: ' + await expectRevert(bf, 'anchorReview', [fo.key, rvh, 6], 'InvalidRating'));
    out.push('emptyhash: ' + await expectRevert(bf, 'anchorReview', [fo.key, zeroHashV, 3], 'EmptyHash'));
    const r = await send(bf, 'anchorReview', [fo.key, rvh, 4]);
    const e = ev(r.events, 'ReviewAnchored'); eq(e.reviewHash, rvh); eq(e.rating, 4); eq(e.buyer, bf);
    const o = await getOrder(fo.key); eq(o.reviewHash, rvh); eq(o.rating, 4);
    const s1 = await read('getSeller', [sellerA]);
    eq(s1.ratingSum - sA0.ratingSum, 4n); eq(s1.ratingCount - sA0.ratingCount, 1n);
    out.push('again: ' + await expectRevert(bf, 'anchorReview', [fo.key, H('review-2'), 1], 'AlreadyReviewed'));
    return out.join(' | ');
  });
  await t('anchorReview: allowed after Refunded, AutoReleased, ResolvedToSeller, ResolvedToBuyer; boundary ratings 1 and 5', async () => {
    const out: string[] = [];
    const cases: [string, any, number][] = [
      ['Refunded', { key: oRef.key, buyer: buyerRef! }, 1],
      ['AutoReleased', (globalThis as any).autoOrder, 5],
      ['ResolvedToSeller', (globalThis as any).resolvedToSeller, 3],
      ['ResolvedToBuyer', (globalThis as any).resolvedToBuyer, 2],
    ];
    for (const [nm, o, rating] of cases) {
      const r = await send(o.buyer, 'anchorReview', [o.key, H('rv-' + nm), rating]);
      eq(ev(r.events, 'ReviewAnchored').rating, rating);
      out.push(`${nm}=ok(r${rating})`);
    }
    return out.join(' ');
  });
  await t('anchorReview: NOT allowed after dispute-timeout reclaim (ReclaimedAfterDisputeTimeout) -> InvalidStatus(8)', async () => {
    const o = (globalThis as any).reclaimed;
    const s0 = await read('getSeller', [sellerA]);
    const a = await expectRevert(o.buyer, 'anchorReview', [o.key, H('free-1-star'), 1], 'InvalidStatus');
    eq((await read('getSeller', [sellerA])).ratingCount, s0.ratingCount, 'ratingCount unchanged');
    return a;
  });

  // ───────────────────────── tokenURI ─────────────────────────
  await t('tokenURI: valid base64 JSON whose fields match on-chain seller state; nonexistent token reverts', async () => {
    const uri: string = await read('tokenURI', [tokenA]);
    const prefix = 'data:application/json;base64,';
    if (!uri.startsWith(prefix)) throw new Error('bad prefix ' + uri.slice(0, 40));
    const json = Buffer.from(uri.slice(prefix.length), 'base64').toString('utf8');
    const j = JSON.parse(json);
    const s = await read('getSeller', [sellerA]);
    eq(j.name, `Ubiquitous Global Marketplace Seller #${tokenA}`);
    eq(j.seller, sellerA);
    eq(j.profileHash, s.profileHash);
    eq(BigInt(j.registeredAt), s.registeredAt);
    const attr: any = Object.fromEntries(j.attributes.map((a: any) => [a.trait_type, BigInt(a.value)]));
    eq(attr.completedSales, s.completedSales, 'completedSales'); eq(attr.completedVolume, s.completedVolume, 'completedVolume');
    eq(attr.disputesResolved, s.disputesResolved); eq(attr.disputesLost, s.disputesLost); eq(attr.disputesWon, s.disputesWon);
    eq(attr.ratingSum, s.ratingSum); eq(attr.ratingCount, s.ratingCount);
    if (attr.completedSales < 3n || attr.ratingCount < 1n) throw new Error('stats look empty');
    const a = await expectRevert(stranger, 'tokenURI', [BigInt(stranger)], 'ERC721NonexistentToken');
    return `${json.slice(0, 260)}… attrs=${js(attr)}; ${a}`;
  });

  // ───────────────────────── admin-only refused for strangers ─────────────────────────
  await t('admin-only functions refused for strangers (NotAdmin) and pause/unpause (NotPauser)', async () => {
    const out: string[] = [];
    out.push(await expectRevert(stranger, 'setFee', [100n], 'NotAdmin'));
    out.push(await expectRevert(stranger, 'setFeeRecipient', [other], 'NotAdmin'));
    out.push(await expectRevert(stranger, 'setPauser', [other], 'NotAdmin'));
    out.push(await expectRevert(stranger, 'proposeAdmin', [other], 'NotAdmin'));
    out.push(await expectRevert(stranger, 'resolveDispute', [H('k'), true, reason], 'NotAdmin'));
    out.push(await expectRevert(stranger, 'pause', [], 'NotPauser'));
    out.push(await expectRevert(stranger, 'unpause', [], 'NotPauser'));
    out.push(await expectRevert(stranger, 'acceptAdmin', [], 'NotPendingAdmin'));
    // seller & fee recipient also have no admin power
    out.push(await expectRevert(sellerA, 'setFee', [0n], 'NotAdmin'));
    out.push(await expectRevert(FEE_RECIPIENT, 'setFee', [0n], 'NotAdmin'));
    return out.join(' | ');
  });
  await t('admin config: setFee cap, setFeeRecipient validation, events, S2 (no admin fund-moving function in ABI)', async () => {
    const out: string[] = [];
    out.push(await expectRevert(ADMIN, 'setFee', [501n], 'FeeTooHigh'));
    out.push(await expectRevert(ADMIN, 'setFeeRecipient', [zeroAddress], 'ZeroAddress'));
    out.push(await expectRevert(ADMIN, 'setFeeRecipient', [M], 'InvalidAddress'));
    out.push(await expectRevert(ADMIN, 'setPauser', [zeroAddress], 'ZeroAddress'));
    out.push(await expectRevert(ADMIN, 'proposeAdmin', [ADMIN], 'SameAdmin'));
    out.push(await expectRevert(ADMIN, 'proposeAdmin', [zeroAddress], 'ZeroAddress'));
    const r = await send(ADMIN, 'setFee', [300n]); eq(ev(r.events, 'FeeUpdated').newFeeBps, 300n); eq(await read('feeBps'), 300n);
    await send(ADMIN, 'setFee', [200n]);
    const newRecip = await fresh(0n);
    const r2 = await send(ADMIN, 'setFeeRecipient', [newRecip]);
    eq(ev(r2.events, 'FeeRecipientUpdated').newRecipient, newRecip);
    // a new order now snapshots the new recipient
    const b = await fresh(U(300));
    const o = await newOrder(b, sellerA, LID, HASH1, PRICE);
    eq((await getOrder(o.key)).feeRecipient, newRecip, 'new order snapshots new recipient');
    await send(ADMIN, 'setFeeRecipient', [FEE_RECIPIENT]);
    await send(sellerA, 'refundBuyer', [o.orderId, b]);
    const names = (abi as any[]).filter((x) => x.type === 'function' && x.stateMutability !== 'view' && x.stateMutability !== 'pure').map((x) => x.name);
    return out.join(' | ') + ` | state-changing fns: ${[...new Set(names)].join(',')}`;
  });

  // ───────────────────────── pause: blocks only new activity ─────────────────────────
  const pauserW = await fresh(0n);
  const pb = await fresh(U(2000)); // buyer for pause scenarios
  const P: Record<string, any> = {};
  await t('setPauser: admin delegates pauser role; old pauser (admin) loses pause power', async () => {
    const r = await send(ADMIN, 'setPauser', [pauserW]);
    eq(ev(r.events, 'PauserUpdated').newPauser, pauserW); eq(await read('pauser'), pauserW);
    return await expectRevert(ADMIN, 'pause', [], 'NotPauser');
  });
  await t('pause: prepare orders (P1 confirm, P2 refund, P3 dispute-then-reclaim, P7 collect, P4 resolve->seller, P5 reclaim, P6 resolve->buyer) and register a seller pre-pause', async () => {
    for (const k of ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7']) P[k] = await newOrder(pb, sellerA, LID, HASH1, PRICE);
    for (const k of ['P4', 'P5', 'P6']) await send(pb, 'openDispute', [P[k].orderId, pb, sellerA]);
    for (const k of ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7']) eq((await getOrder(P[k].key)).status, k === 'P4' || k === 'P5' || k === 'P6' ? S.Disputed : S.Funded);
  });
  await t('pause(): pauser pauses; double pause reverts AlreadyPaused', async () => {
    const r = await send(pauserW, 'pause', []);
    eq(ev(r.events, 'Paused').account, pauserW); eq(await read('paused'), true);
    return await expectRevert(pauserW, 'pause', [], 'AlreadyPaused');
  });
  await t('while paused: registerSeller, anchorListing, fundOrder, deposit all revert ActivityPaused', async () => {
    const out: string[] = [];
    out.push(await expectRevert(stranger, 'registerSeller', [H('p')], 'ActivityPaused'));
    out.push(await expectRevert(sellerA, 'anchorListing', [H('l'), H('c'), PRICE], 'ActivityPaused'));
    await usdcApprove(pb, PRICE);
    out.push(await expectRevert(pb, 'fundOrder', [H('pf'), sellerA, LID, HASH1, PRICE], 'ActivityPaused'));
    out.push(await expectRevert(pb, 'deposit', [H('pd'), sellerA, LID, HASH1, PRICE], 'ActivityPaused'));
    return out.join(' | ');
  });
  await t('while paused: confirmDelivery (P1) and refundBuyer (P2) still work', async () => {
    const r1 = await send(pb, 'confirmDelivery', [P.P1.orderId, sellerA]);
    eq(ev(r1.events, 'OrderCompleted').status, S.Released);
    const r2 = await send(sellerA, 'refundBuyer', [P.P2.orderId, pb]);
    eq(ev(r2.events, 'OrderRefunded').status, S.Refunded);
  });
  await t('while paused: openDispute works (dispute on a fresh-funded-before-pause order)', async () => {
    // P3 stays Funded for collect; open a dispute path was already prepared pre-pause. Verify openDispute itself under pause using P3's clone.
    const r = await send(sellerA, 'openDispute', [P.P3.orderId, pb, sellerA]);
    eq(ev(r.events, 'DisputeOpened').openedBy, sellerA);
    eq((await getOrder(P.P3.key)).status, S.Disputed);
    return 'P3 moved Funded->Disputed while paused (will be reclaimed by buyer after 7d)';
  });
  await t('while paused: admin resolveDispute works in both directions (P4 -> seller, P6 -> buyer)', async () => {
    const r1 = await send(ADMIN, 'resolveDispute', [P.P4.key, true, reason]);
    eq(ev(r1.events, 'OrderCompleted').status, S.ResolvedToSeller);
    const r2 = await send(ADMIN, 'resolveDispute', [P.P6.key, false, reason2]);
    eq(ev(r2.events, 'OrderRefunded').status, S.ResolvedToBuyer);
  });
  await t('while paused: anchorReview works; updateProfile works (not blocked); claim works', async () => {
    const r = await send(pb, 'anchorReview', [P.P1.key, H('rv-paused'), 5]);
    eq(ev(r.events, 'ReviewAnchored').rating, 5);
    await send(sellerA, 'updateProfile', [H('profile-A-v3-paused')]);
    const sc = await read('credits', [sellerA]);
    const c1 = await claimTo(sellerA, sc);
    const bc = await read('credits', [pb]);
    const c2 = await claimTo(pb, bc);
    return `seller claimed ${sc}, buyer claimed ${bc} while paused`;
  });
  await t('while paused (after 7d warp): buyer reclaimAfterDisputeTimeout works (P5), admin ruling refused (P3 deadline passed)', async () => {
    await warp(7 * DAY + 10);
    const a = await expectRevert(ADMIN, 'resolveDispute', [P.P3.key, true, reason], 'DisputeDeadlinePassed');
    const r = await send(pb, 'reclaimAfterDisputeTimeout', [P.P5.orderId, sellerA]);
    eq(ev(r.events, 'OrderRefunded').status, S.Reclaimed);
    const r2 = await send(pb, 'reclaimAfterDisputeTimeout', [P.P3.orderId, sellerA]);
    eq(ev(r2.events, 'OrderRefunded').status, S.Reclaimed);
    return a;
  });
  await t('while paused: collectAfterTimeout works after 14 days', async () => {
    await warp(14 * DAY + 10);
    const sc0 = await read('credits', [sellerA]);
    const r = await send(sellerA, 'collectAfterTimeout', [P.P7.orderId, pb]);
    eq(ev(r.events, 'OrderCompleted').status, S.AutoReleased);
    eq((await read('credits', [sellerA])) - sc0, U(98));
    eq(await read('paused'), true, 'still paused');
    return 'seller collected 98 USDC while paused';
  });
  await t('unpause: only pauser; double unpause NotPaused; then registerSeller/anchor/fund work again', async () => {
    const a = await expectRevert(ADMIN, 'unpause', [], 'NotPauser');
    await send(pauserW, 'unpause', []);
    const b = await expectRevert(pauserW, 'unpause', [], 'NotPaused');
    const sc = await fresh(0n);
    await send(sc, 'registerSeller', [H('post-unpause')]);
    await send(sc, 'anchorListing', [H('l'), H('c'), U(1)]);
    const buyer = await fresh(U(10));
    const o = await newOrder(buyer, sc, H('l'), H('c'), U(1));
    eq((await getOrder(o.key)).status, S.Funded);
    return `${a}; ${b}`;
  });
  await t('setPauser back to admin', async () => {
    await send(ADMIN, 'setPauser', [ADMIN]);
    eq(await read('pauser'), ADMIN);
  });

  // ───────────────────────── two-step admin transfer ─────────────────────────
  const newAdmin = await fresh(0n);
  await t('two-step admin transfer: propose -> wrong acceptor refused -> accept; old admin loses power; pauser unchanged; hand back', async () => {
    const out: string[] = [];
    const r = await send(ADMIN, 'proposeAdmin', [newAdmin]);
    const e = ev(r.events, 'AdminTransferProposed'); eq(e.admin, ADMIN); eq(e.proposed, newAdmin);
    eq(await read('pendingAdmin'), newAdmin); eq(await read('admin'), ADMIN, 'still old admin before accept');
    out.push('before accept, newAdmin setFee: ' + await expectRevert(newAdmin, 'setFee', [100n], 'NotAdmin'));
    out.push('stranger accept: ' + await expectRevert(stranger, 'acceptAdmin', [], 'NotPendingAdmin'));
    out.push('old admin accept: ' + await expectRevert(ADMIN, 'acceptAdmin', [], 'NotPendingAdmin'));
    const r2 = await send(newAdmin, 'acceptAdmin', []);
    const e2 = ev(r2.events, 'AdminTransferred'); eq(e2.oldAdmin, ADMIN); eq(e2.newAdmin, newAdmin);
    eq(await read('admin'), newAdmin); eq(await read('pendingAdmin'), zeroAddress);
    eq(await read('pauser'), ADMIN, 'pauser untouched by handover');
    out.push('old admin setFee: ' + await expectRevert(ADMIN, 'setFee', [100n], 'NotAdmin'));
    out.push('old admin resolveDispute: ' + await expectRevert(ADMIN, 'resolveDispute', [H('k'), true, reason], 'NotAdmin'));
    out.push('acceptAdmin replay: ' + await expectRevert(newAdmin, 'acceptAdmin', [], 'NotPendingAdmin'));
    await send(newAdmin, 'setFee', [250n]); await send(newAdmin, 'setFee', [200n]);
    // old admin is still pauser and can pause
    await send(ADMIN, 'pause', []); await send(ADMIN, 'unpause', []);
    // hand back
    await send(newAdmin, 'proposeAdmin', [ADMIN]);
    await send(ADMIN, 'acceptAdmin', []);
    eq(await read('admin'), ADMIN, 'handed back');
    return out.join(' | ');
  });

  // ───────────────────────── global invariant S1 ─────────────────────────
  await t('S1: USDC balance == totalEscrowed + totalCredits (+ baseline surplus unchanged)', async () => {
    const esc = await read('totalEscrowed'), cr = await read('totalCredits'), b = await bal(M);
    eq(b - esc - cr, baseSurplus, 'surplus drift');
    return `balance=${b} escrowed=${esc} credits=${cr} surplus=${b - esc - cr} (baseline ${baseSurplus})`;
  });
} catch (e: any) {
  failed = true;
  console.log(js({ testName: 'SCRIPT', status: 'FAIL', error: String(e?.stack ?? e).slice(0, 800) }));
}

env.shutdown().catch(() => {});
process.exit(failed ? 1 : 0);

