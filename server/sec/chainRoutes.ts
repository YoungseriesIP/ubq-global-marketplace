// Onchain proof routes: seller track record (read only) and listing anchoring.

import { Hono } from 'hono'
import type { Hex } from 'viem'
import { addr, rateLimit, requireAuth, type AuthEnv } from '../auth'
import { exec, one, q, type ListingRow, type UserRow } from '../db'
import { anchoredAt, anchoredPriceUnits, clearSellerCache, marketplace, readClaimable, readOrder, readSeller, readTimeouts } from './marketplaceChain'
import { canonicalReview, listingContentHash, listingLocalId, priceToUnits, reviewHash, sellerProfileHash, type ListingFingerprintInput } from './proofs'
import { audit } from './audit'

export const chainApi = new Hono<AuthEnv>()

export const fingerprintOf = (l: ListingRow): ListingFingerprintInput => ({
  id: l.id,
  seller: l.seller,
  title: l.title,
  description: l.description,
  priceUsdc: l.price_usdc,
  category: l.category,
  location: l.location,
  countryCode: l.country_code,
  imageUrl: l.image_url,
})

chainApi.get('/marketplace', async (c) => {
  const timeouts = marketplace.enabled ? await readTimeouts().catch(() => null) : null
  return c.json({
    enabled: marketplace.enabled, address: marketplace.address || null, chainId: marketplace.chainId, explorerBase: marketplace.explorerBase,
    releaseTimeoutSeconds: timeouts?.release ?? null, disputeTimeoutSeconds: timeouts?.dispute ?? null,
  })
})

// The signed-in user's own earnings held by the contract, ready to withdraw.
chainApi.get('/claimable', requireAuth, rateLimit('claimable', 60, 60_000), async (c) => {
  if (!marketplace.enabled) return c.json({ enabled: false, claimableUsdc: '0' })
  try {
    return c.json({ enabled: true, claimableUsdc: await readClaimable(c.get('user').address) })
  } catch {
    return c.json({ enabled: true, unavailable: true, claimableUsdc: '0' })
  }
})

// Public: anyone can see a seller's onchain record.
chainApi.get('/seller/:address', rateLimit('seller-read', 120, 60_000), async (c) => {
  const a = addr(c.req.param('address'))
  if (!a) return c.json({ error: 'Invalid address.' }, 400)
  if (!marketplace.enabled) return c.json({ enabled: false })
  try {
    const seller = await readSeller(a)
    return c.json({ enabled: true, seller })
  } catch {
    return c.json({ enabled: true, unavailable: true })
  }
})

async function ownListing(c: { get: (k: 'user') => UserRow; req: { param: (k: string) => string } }): Promise<ListingRow | null> {
  const user = c.get('user')
  return one<ListingRow>(`SELECT * FROM listings WHERE id = $1 AND seller = $2 AND status IN ('active','review')`, [c.req.param('id'), user.address])
}

// Step 1 for the seller: what has to be signed to register and anchor this listing.
chainApi.post('/listings/:id/prepare', requireAuth, rateLimit('anchor-prepare', 40, 60_000), async (c) => {
  if (!marketplace.enabled) return c.json({ error: 'Onchain proofs are not available on this network.' }, 503)
  const listing = await ownListing(c)
  if (!listing) return c.json({ error: 'Listing not found.' }, 404)
  const user = c.get('user')
  const localId = listingLocalId(listing.id)
  const contentHash = listingContentHash(fingerprintOf(listing))
  let registered = false
  let alreadyAt = 0
  try {
    registered = (await readSeller(user.address))?.registered ?? false
    alreadyAt = registered ? await anchoredAt(user.address, localId, contentHash) : 0
  } catch {
    return c.json({ error: 'The network is busy. Please try again in a moment.' }, 502)
  }
  const calls: Array<{ fn: string; args: string[] }> = []
  if (!registered) {
    calls.push({ fn: 'registerSeller', args: [sellerProfileHash(user.address, user.shop_name || user.display_name || '', user.shop_bio || '')] })
  }
  if (!alreadyAt) {
    calls.push({ fn: 'anchorListing', args: [localId, contentHash, priceToUnits(listing.price_usdc, marketplace.usdcDecimals).toString()] })
  }
  return c.json({ contract: marketplace.address, chainId: marketplace.chainId, localId, contentHash, registered, alreadyAnchored: alreadyAt > 0, calls })
})

// Step 2: after signing, the server checks the contract itself and records the proof.
chainApi.post('/listings/:id/confirm', requireAuth, rateLimit('anchor-confirm', 40, 60_000), async (c) => {
  if (!marketplace.enabled) return c.json({ error: 'Onchain proofs are not available on this network.' }, 503)
  const listing = await ownListing(c)
  if (!listing) return c.json({ error: 'Listing not found.' }, 404)
  const user = c.get('user')
  const body = await c.req.json().catch(() => ({})) as Record<string, unknown>
  const tx = typeof body.txHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(body.txHash) ? body.txHash.toLowerCase() : null
  const localId = listingLocalId(listing.id)
  const contentHash = listingContentHash(fingerprintOf(listing))
  let at = 0
  let price = 0n
  try {
    at = await anchoredAt(user.address, localId, contentHash)
    if (at > 0) price = await anchoredPriceUnits(user.address, localId, contentHash)
  } catch {
    return c.json({ error: 'The network is busy. Please try again in a moment.' }, 502)
  }
  if (at === 0) return c.json({ pending: true, message: 'The network has not confirmed your proof yet. Try again in a few seconds.' }, 202)
  await exec(
    `UPDATE listings SET onchain_key = $1, onchain_hash = $2, onchain_price = $3, anchored_at = $4, anchor_tx = COALESCE($5, anchor_tx) WHERE id = $6 AND seller = $7`,
    [localId as Hex, contentHash, price.toString(), at * 1000, tx, listing.id, user.address],
  )
  clearSellerCache(user.address)
  await audit({ actor: user.address, action: 'listing.anchored', target: listing.id, details: { hash: contentHash } }).catch(() => undefined)
  return c.json({ ok: true, anchoredAt: at * 1000 })
})

// Public: what buyers wrote about a seller. Only reviews whose fingerprint is recorded onchain are listed.
chainApi.get('/reviews/:seller', rateLimit('reviews-read', 120, 60_000), async (c) => {
  const a = addr(c.req.param('seller'))
  if (!a) return c.json({ error: 'Invalid address.' }, 400)
  const rows = await q<{ id: string; rating: number; body: string; created_at: number; review_hash: string; anchor_tx: string | null }>(
    `SELECT id, rating, body, created_at, review_hash, anchor_tx FROM goods_reviews WHERE seller = $1 AND status = 'published' ORDER BY created_at DESC LIMIT 20`,
    [a],
  )
  return c.json({
    reviews: rows.map((r) => ({ id: r.id, rating: r.rating, body: r.body, at: Number(r.created_at), reviewHash: r.review_hash, tx: r.anchor_tx })),
  })
})

// Public: anyone can check that a review's text still matches what was recorded onchain.
chainApi.get('/reviews/:id/verify', rateLimit('reviews-verify', 60, 60_000), async (c) => {
  const r = await one<{ order_id: string; seller: string; buyer: string; rating: number; body: string; review_hash: string }>(
    `SELECT order_id, seller, buyer, rating, body, review_hash FROM goods_reviews WHERE id = $1 AND status = 'published'`, [c.req.param('id')],
  )
  if (!r) return c.json({ error: 'Review not found.' }, 404)
  const order = await one<{ onchain_order_key: string | null }>('SELECT onchain_order_key FROM orders WHERE id = $1', [r.order_id])
  const canonical = canonicalReview({ orderId: r.order_id, seller: r.seller, buyer: r.buyer, rating: r.rating, body: r.body })
  const recomputed = reviewHash({ orderId: r.order_id, seller: r.seller, buyer: r.buyer, rating: r.rating, body: r.body })
  const chain = order?.onchain_order_key ? await readOrder(order.onchain_order_key as `0x${string}`).catch(() => null) : null
  return c.json({
    canonical, recomputedHash: recomputed, onchainHash: chain?.reviewHash ?? null,
    matches: !!chain && chain.reviewHash.toLowerCase() === recomputed.toLowerCase(),
  })
})
