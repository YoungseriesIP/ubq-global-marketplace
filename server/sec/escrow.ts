// Escrow purchases: the contract is the source of truth for where the money is.
// We read the order from the chain and mirror its state, so a browser can never claim a payment that did not happen.

import { parseUnits } from 'viem'
import { exec, one, type OrderRow } from '../db'
import { audit } from './audit'
import { marketplace, ORDER_STATUS as S, readOrder } from './marketplaceChain'
import { openCase, recordEvent } from './risk'
import { notify } from './notify'

export interface SyncResult { status: string; note: string }

/** Our status for a contract status. */
export function mapChainStatus(chain: number): { status: OrderRow['status']; label: string } | null {
  switch (chain) {
    case S.Funded: return { status: 'escrowed', label: 'Held in escrow' }
    case S.Disputed: return { status: 'disputed', label: 'In dispute' }
    case S.Released: return { status: 'verified', label: 'Delivery confirmed, seller paid' }
    case S.AutoReleased: return { status: 'verified', label: 'Seller collected after the waiting period' }
    case S.ResolvedToSeller: return { status: 'verified', label: 'Dispute ruled for the seller' }
    case S.ResolvedToBuyer: return { status: 'refunded', label: 'Dispute ruled for the buyer, refunded' }
    case S.Refunded: return { status: 'refunded', label: 'Refunded by the seller' }
    case S.ReclaimedAfterDisputeTimeout: return { status: 'refunded', label: 'Buyer reclaimed the money after the dispute window' }
    default: return null
  }
}

/** Mirror the contract's view of an order into the database and keep the shelf honest. */
export async function syncEscrowOrder(order: OrderRow, txHash?: string | null): Promise<SyncResult> {
  if (!marketplace.enabled || !order.onchain_order_key) return { status: order.status, note: 'Escrow is not available.' }
  const chain = await readOrder(order.onchain_order_key as `0x${string}`)
  if (!chain || chain.status === S.None) {
    return { status: order.status, note: 'We cannot see this payment on the network yet. If you already approved it, wait a moment and check again.' }
  }
  const mapped = mapChainStatus(chain.status)
  if (!mapped) return { status: order.status, note: 'Unknown order state.' }

  // The contract recorded the buyer and seller it was called with; they must be ours.
  const expectedUnits = parseUnits(order.amount_usdc, marketplace.usdcDecimals)
  const wrongParty = chain.buyer !== order.buyer || chain.seller !== order.seller
  const wrongTerms = chain.listingHash.toLowerCase() !== (order.content_hash ?? '').toLowerCase() || chain.amount !== expectedUnits
  if (wrongParty) {
    return { status: order.status, note: 'This onchain order does not belong to this purchase.' }
  }

  const changed = order.status !== mapped.status
  await exec(
    `UPDATE orders SET status = $2, chain_status = $3, funded_at = $4, final_at = $5, verify_note = $6,
       tx_hash = COALESCE($7, tx_hash), verified_at = CASE WHEN $2 = 'verified' THEN COALESCE(verified_at, $8) ELSE verified_at END,
       disputed_at = $9
     WHERE id = $1`,
    [
      order.id, mapped.status, String(chain.status),
      chain.fundedAt ? chain.fundedAt * 1000 : null,
      chain.resolvedAt ? chain.resolvedAt * 1000 : null,
      mapped.label, txHash ?? null, Date.now(),
      chain.disputedAt ? chain.disputedAt * 1000 : null,
    ],
  )

  // Shelf: held or disputed keeps the item reserved, a completed sale removes it, a refund puts it back.
  if (mapped.status === 'escrowed' || mapped.status === 'disputed') {
    await exec("UPDATE listings SET status = 'reserved' WHERE id = $1 AND status = 'active'", [order.listing_id])
  } else if (mapped.status === 'verified') {
    await exec("UPDATE listings SET status = 'sold' WHERE id = $1 AND status IN ('active','reserved')", [order.listing_id])
  } else {
    await exec(
      `UPDATE listings SET status = 'active' WHERE id = $1 AND status = 'reserved' AND NOT EXISTS (
         SELECT 1 FROM orders WHERE listing_id = $1 AND id <> $2 AND status IN ('verified','escrowed','disputed','unverified'))`,
      [order.listing_id, order.id],
    )
  }

  if (changed) {
    await audit({ actor: 'system', action: `escrow.${mapped.status}`, target: order.id, details: { chainStatus: chain.status, txHash: txHash ?? null } })
  }
  if (changed) await notifyTransition(order, mapped.status)
  if (changed && mapped.status === 'disputed') {
    await openCase({
      kind: 'dispute', severity: 'medium', subject: order.buyer,
      title: `Dispute on order ${order.id.slice(0, 8)}`,
      summary: 'A buyer or seller opened a dispute. The money stays in escrow until it is ruled on or the dispute window ends.',
      by: 'system',
    })
  }
  if (chain.status === S.ResolvedToSeller || chain.status === S.ResolvedToBuyer) {
    // The written ruling is only "confirmed" once its fingerprint is the one the contract recorded.
    await exec(
      `UPDATE dispute_rulings SET confirmed_at = $2 WHERE order_id = $1 AND confirmed_at IS NULL AND lower(reason_hash) = $3`,
      [order.id, Date.now(), chain.reasonHash.toLowerCase()],
    )
  }
  if (wrongTerms && changed) {
    await recordEvent({ address: order.buyer, kind: 'payment_mismatch', severity: 'high', details: { orderId: order.id } })
    await openCase({
      kind: 'payment_anomaly', severity: 'high', subject: order.buyer,
      title: `Escrow amount or listing differs from order ${order.id.slice(0, 8)}`,
      summary: 'The funds are held by the contract. The amount or listing fingerprint onchain is not what the order expected.',
      by: 'system',
    })
  }
  return { status: mapped.status, note: mapped.label }
}

/** Decide which check an order needs: contract state for escrow orders, token transfer for direct ones. */
export async function loadOrder(id: string): Promise<OrderRow | null> {
  return one<OrderRow>('SELECT * FROM orders WHERE id = $1', [id])
}

async function notifyTransition(order: OrderRow, next: OrderRow['status']): Promise<void> {
  const l = await one<{ title: string }>('SELECT title FROM listings WHERE id = $1', [order.listing_id])
  const item = l?.title ?? 'an item'
  const ref = `${order.id}:${next}`
  const wasDisputed = order.status === 'disputed'
  if (next === 'escrowed') {
    await notify({ address: order.seller, kind: 'order_paid', ref, title: 'New order paid', body: `A buyer paid for "${item}". The money is held safely until delivery is confirmed.` })
    await notify({ address: order.buyer, kind: 'order_held', ref, title: 'Payment held safely', body: `Your payment for "${item}" is held in escrow. Confirm delivery when it arrives.` })
  } else if (next === 'disputed') {
    const body = `A dispute was opened on "${item}". The money stays in escrow. Add your side of the story in My Shop, Orders.`
    await notify({ address: order.seller, kind: 'dispute_opened', ref, title: 'Dispute opened', body })
    await notify({ address: order.buyer, kind: 'dispute_opened', ref, title: 'Dispute opened', body })
  } else if (next === 'verified') {
    const body = wasDisputed ? `The dispute on "${item}" was ruled for the seller.` : `Delivery of "${item}" is confirmed.`
    await notify({ address: order.seller, kind: 'payment_released', ref, title: 'Money released to you', body: `${body} Withdraw your earnings in My Shop.` })
    await notify({ address: order.buyer, kind: 'order_complete', ref, title: 'Order complete', body: `${body} You can now leave a review.` })
  } else if (next === 'refunded') {
    const body = wasDisputed ? `The dispute on "${item}" was ruled for the buyer.` : `The order for "${item}" was refunded.`
    await notify({ address: order.buyer, kind: 'refund_ready', ref, title: 'Refund ready to withdraw', body: `${body} Withdraw it in My Shop.` })
    await notify({ address: order.seller, kind: 'order_refunded', ref, title: 'Order refunded', body })
  }
}
