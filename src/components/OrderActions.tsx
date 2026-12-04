import { useState } from 'react'
import { Loader } from 'lucide-react'
import { toast } from 'sonner'
import { DisputeModal } from './DisputeModal'
import { ReviewModal } from './ReviewModal'
import { useWalletActions } from '@/auth/payments'
import { api, ApiError } from '@/lib/api'
import type { ApiOrder } from '@/lib/api'
import type { MarketplaceCall } from '@/lib/marketplace'

interface Props {
  order: ApiOrder
  chainId: number
  /** Seconds a seller must wait before collecting without a buyer confirmation. */
  releaseSeconds: number | null
  /** Seconds the admin has to rule on a dispute. */
  disputeSeconds: number | null
  onChanged: () => void
}

function friendly(e: unknown): string {
  if (e instanceof ApiError) return e.message
  const msg = ((e as { message?: string })?.message ?? '').toLowerCase()
  if (msg.includes('user rejected') || msg.includes('denied') || msg.includes('cancel')) return 'Cancelled.'
  if (msg.includes('insufficient')) return 'Not enough USDC to cover the network fee. Get free test USDC from your account menu.'
  const text = (e as { message?: string })?.message
  return text && text.length < 160 ? text : 'That did not go through. Nothing was changed. Please try again.'
}

/** What the buyer or seller can do next with an escrow order. */
export function OrderActions({ order, chainId, releaseSeconds, disputeSeconds, onChanged }: Props) {
  const { callMarketplace } = useWalletActions(chainId)
  const [busy, setBusy] = useState(false)
  const [now] = useState(() => Date.now())
  const [armed, setArmed] = useState<'refund' | null>(null)
  const [dispute, setDispute] = useState(false)
  const [review, setReview] = useState(false)

  if (!order.escrow || !order.onchainOrderId) return null
  const reviewable = order.role === 'buyer' && (order.status === 'verified' || order.status === 'refunded') && order.chainStatus !== '8'
  if (order.status !== 'escrowed' && order.status !== 'disputed' && !reviewable) return null
  const orderId = order.onchainOrderId
  const buyer = order.buyer ?? ''
  const seller = order.seller ?? ''

  async function run(call: MarketplaceCall, done: string) {
    setBusy(true)
    try {
      await callMarketplace(call)
      await api(`/payments/${order.id}/recheck`, { method: 'POST', body: {} })
      toast.success(done)
      onChanged()
    } catch (e) {
      toast.error(friendly(e))
    } finally {
      setBusy(false)
      setArmed(null)
    }
  }

  const unlockAt = order.fundedAt && releaseSeconds ? order.fundedAt + releaseSeconds * 1000 : null
  const canCollect = unlockAt !== null && now >= unlockAt

  const base = 'min-h-[36px] px-3 rounded-lg text-xs font-bold active:scale-95 disabled:opacity-60 flex items-center gap-1.5'
  return (
    <div className="flex flex-wrap items-center gap-2 pt-2">
      {order.status === 'escrowed' && order.role === 'buyer' && (
        <button
          disabled={busy}
          onClick={() => void run({ fn: 'confirmDelivery', args: [orderId, seller] }, 'Delivery confirmed. The seller has been paid.')}
          className={base}
          style={{ background: 'var(--accent)', color: '#fff' }}
        >
          {busy && <Loader size={12} className="animate-spin" />} Confirm delivery
        </button>
      )}
      {order.status === 'escrowed' && order.role === 'seller' && (
        <>
          <button
            disabled={busy}
            onClick={() => (armed === 'refund' ? void run({ fn: 'refundBuyer', args: [orderId, buyer] }, 'The buyer has been refunded.') : setArmed('refund'))}
            className={base}
            style={{ background: armed === 'refund' ? 'var(--danger)' : 'var(--surface-muted)', color: armed === 'refund' ? '#fff' : 'var(--ink)' }}
          >
            {busy && <Loader size={12} className="animate-spin" />} {armed === 'refund' ? 'Tap again to refund' : 'Refund buyer'}
          </button>
          {canCollect ? (
            <button
              disabled={busy}
              onClick={() => void run({ fn: 'collectAfterTimeout', args: [orderId, buyer] }, 'Payment collected.')}
              className={base}
              style={{ background: 'var(--accent)', color: '#fff' }}
            >
              Collect payment
            </button>
          ) : unlockAt ? (
            <span className="text-[11px]" style={{ color: 'var(--subtle)' }}>
              You can collect on {new Date(unlockAt).toLocaleDateString()} if the buyer has not confirmed.
            </span>
          ) : null}
        </>
      )}
      {order.status === 'escrowed' && (
        <button onClick={() => setDispute(true)} className={base} style={{ background: 'transparent', color: 'var(--danger)', border: '1px solid var(--danger)' }}>
          Open dispute
        </button>
      )}
      {order.status === 'disputed' && (
        <button onClick={() => setDispute(true)} className={base} style={{ background: 'rgba(245,158,11,0.14)', color: 'var(--warn-ink)' }}>
          View dispute
        </button>
      )}
      {reviewable && (order.reviewStatus === 'published' ? (
        <span className="text-[11px] font-semibold" style={{ color: 'var(--success)' }}>Reviewed</span>
      ) : (
        <button onClick={() => setReview(true)} className={base} style={{ background: 'var(--surface-muted)', color: 'var(--ink)' }}>
          Leave a review
        </button>
      ))}
      {dispute && <DisputeModal order={order} chainId={chainId} disputeSeconds={disputeSeconds} onClose={() => setDispute(false)} onChanged={onChanged} />}
      {review && <ReviewModal order={order} chainId={chainId} onClose={() => setReview(false)} onDone={onChanged} />}
    </div>
  )
}
