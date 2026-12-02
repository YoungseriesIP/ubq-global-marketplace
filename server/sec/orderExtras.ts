// Disputes and reviews for escrow orders. The contract holds the money and the fingerprints;
// the readable text (evidence, rulings, review wording) lives here, and its hash is checked against the chain.

import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { requireAuth, rateLimit, str, type AuthEnv } from '../auth'
import { exec, one, q, type OrderRow } from '../db'
import { notify } from './notify'
import { audit } from './audit'
import { ORDER_STATUS as S, readOrder } from './marketplaceChain'
import { reviewHash as hashReview } from './proofs'

export const orderExtras = new Hono<AuthEnv>()
orderExtras.use('*', requireAuth)

const TX = /^0x[0-9a-fA-F]{64}$/
async function myEscrowOrder(id: string, address: string): Promise<OrderRow | null> {
  return one<OrderRow>('SELECT * FROM orders WHERE id = $1 AND escrow = 1 AND (buyer = $2 OR seller = $2)', [id, address])
}

// ── Disputes ────────────────────────────────────────────────────────────
orderExtras.get('/:id/dispute', async (c) => {
  const user = c.get('user')
  const o = await myEscrowOrder(c.req.param('id'), user.address)
  if (!o) return c.json({ error: 'Order not found.' }, 404)
  const notes = await q<{ id: string; author: string; body: string; created_at: number }>(
    'SELECT id, author, body, created_at FROM dispute_notes WHERE order_id = $1 ORDER BY id ASC LIMIT 100', [o.id],
  )
  const ruling = await one<{ outcome: string; reason: string; reason_hash: string; created_at: number; confirmed_at: number | null }>(
    'SELECT outcome, reason, reason_hash, created_at, confirmed_at FROM dispute_rulings WHERE order_id = $1', [o.id],
  )
  return c.json({
    status: o.status,
    notes: notes.map((n) => ({
      id: Number(n.id), mine: n.author === user.address, role: n.author === o.buyer ? 'buyer' : 'seller',
      body: n.body, at: Number(n.created_at),
    })),
    ruling: ruling && ruling.confirmed_at
      ? { outcome: ruling.outcome, reason: ruling.reason, reasonHash: ruling.reason_hash }
      : null,
  })
})

// Evidence and explanations from either side. Each note is limited so the thread stays readable.
orderExtras.post('/:id/dispute/notes', rateLimit('dispute-note', 20, 10 * 60_000), async (c) => {
  const user = c.get('user')
  const o = await myEscrowOrder(c.req.param('id'), user.address)
  if (!o) return c.json({ error: 'Order not found.' }, 404)
  if (!['escrowed', 'disputed'].includes(o.status)) return c.json({ error: 'This order is not open for a dispute.' }, 409)
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const text = str(body.body, 2000)
  if (!text || text.length < 10) return c.json({ error: 'Please write at least a sentence about what happened.' }, 400)
  const count = await one<{ n: number }>('SELECT COUNT(*)::int AS n FROM dispute_notes WHERE order_id = $1 AND author = $2', [o.id, user.address])
  if ((count?.n ?? 0) >= 20) return c.json({ error: 'You have added the maximum number of notes.' }, 429)
  await exec('INSERT INTO dispute_notes (order_id, author, body, created_at) VALUES ($1, $2, $3, $4)', [o.id, user.address, text, Date.now()])
  return c.json({ ok: true }, 201)
})

// ── Reviews ─────────────────────────────────────────────────────────────
const REVIEWABLE = new Set<number>([S.Released, S.AutoReleased, S.ResolvedToSeller, S.ResolvedToBuyer, S.Refunded])

orderExtras.post('/:id/review/prepare', rateLimit('review-prepare', 10, 10 * 60_000), async (c) => {
  const user = c.get('user')
  const o = await one<OrderRow>('SELECT * FROM orders WHERE id = $1 AND escrow = 1 AND buyer = $2', [c.req.param('id'), user.address])
  if (!o || !o.onchain_order_key) return c.json({ error: 'Order not found.' }, 404)
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const rating = Number(body.rating)
  const text = str(body.body, 1000)
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return c.json({ error: 'Choose a rating from 1 to 5.' }, 400)
  if (!text || text.length < 10) return c.json({ error: 'Please write at least a sentence.' }, 400)

  // The contract decides who may review; we read it rather than trust our own copy of the state.
  const chain = await readOrder(o.onchain_order_key as `0x${string}`)
  if (!chain || !REVIEWABLE.has(chain.status)) {
    return c.json({ error: 'This order cannot be reviewed. Reviews open once the money has reached the seller, or a refund was agreed or ruled.' }, 409)
  }
  if (/^0x0+$/.test(chain.reviewHash)) {
    // not reviewed yet
  } else {
    return c.json({ error: 'You have already reviewed this order.' }, 409)
  }

  const hash = hashReview({ orderId: o.id, seller: o.seller, buyer: o.buyer, rating, body: text })
  const existing = await one<{ id: string }>('SELECT id FROM goods_reviews WHERE order_id = $1', [o.id])
  const id = existing?.id ?? randomUUID()
  if (existing) {
    await exec("UPDATE goods_reviews SET rating = $2, body = $3, review_hash = $4, status = 'draft', created_at = $5 WHERE id = $1 AND status = 'draft'", [id, rating, text.normalize('NFC').trim(), hash, Date.now()])
  } else {
    await exec(
      `INSERT INTO goods_reviews (id, order_id, listing_id, seller, buyer, rating, body, review_hash, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'draft', $9)`,
      [id, o.id, o.listing_id, o.seller, o.buyer, rating, text.normalize('NFC').trim(), hash, Date.now()],
    )
  }
  return c.json({ call: { fn: 'anchorReview', args: [o.onchain_order_key, hash, String(rating)] }, reviewHash: hash })
})

orderExtras.post('/:id/review/confirm', rateLimit('review-confirm', 20, 10 * 60_000), async (c) => {
  const user = c.get('user')
  const o = await one<OrderRow>('SELECT * FROM orders WHERE id = $1 AND escrow = 1 AND buyer = $2', [c.req.param('id'), user.address])
  if (!o || !o.onchain_order_key) return c.json({ error: 'Order not found.' }, 404)
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const tx = typeof body.txHash === 'string' && TX.test(body.txHash) ? body.txHash.toLowerCase() : null
  const review = await one<{ id: string; rating: number; review_hash: string; status: string }>(
    'SELECT id, rating, review_hash, status FROM goods_reviews WHERE order_id = $1', [o.id],
  )
  if (!review) return c.json({ error: 'Prepare the review first.' }, 404)
  if (review.status === 'published') return c.json({ ok: true, already: true })
  const chain = await readOrder(o.onchain_order_key as `0x${string}`)
  if (!chain || chain.reviewHash.toLowerCase() !== review.review_hash.toLowerCase() || chain.rating !== review.rating) {
    return c.json({ pending: true, note: 'We cannot see the review on the network yet. Wait a moment and try again.' }, 202)
  }
  await exec("UPDATE goods_reviews SET status = 'published', anchored_at = $2, anchor_tx = $3 WHERE id = $1", [review.id, Date.now(), tx])
  await notify({ address: o.seller, kind: 'review_received', ref: review.id, title: 'New review', body: `A buyer left a ${review.rating}-star review.` })
  await audit({ actor: 'system', action: 'review.published', target: review.id, details: { orderId: o.id, rating: review.rating } })
  return c.json({ ok: true })
})

// What the buyer already wrote for an order, if anything.
orderExtras.get('/:id/review', async (c) => {
  const user = c.get('user')
  const o = await myEscrowOrder(c.req.param('id'), user.address)
  if (!o) return c.json({ error: 'Order not found.' }, 404)
  const r = await one<{ rating: number; body: string; status: string }>('SELECT rating, body, status FROM goods_reviews WHERE order_id = $1', [o.id])
  return c.json({ review: r ? { rating: r.rating, body: r.body, status: r.status } : null })
})
