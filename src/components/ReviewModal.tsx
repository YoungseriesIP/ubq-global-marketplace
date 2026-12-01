import { useState } from 'react'
import { Loader, Star, X } from 'lucide-react'
import { toast } from 'sonner'
import { useWalletActions } from '@/auth/payments'
import { api, ApiError } from '@/lib/api'
import type { ApiOrder } from '@/lib/api'

interface Props { order: ApiOrder; chainId: number; onClose: () => void; onDone: () => void }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The text stays with the marketplace. Only its fingerprint and the rating are recorded onchain, so it cannot be quietly changed. */
export function ReviewModal({ order, chainId, onClose, onDone }: Props) {
  const { callMarketplace } = useWalletActions(chainId)
  const [rating, setRating] = useState(0)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit() {
    setBusy(true)
    try {
      const prep = await api<{ call: { fn: 'anchorReview'; args: [string, string, string] } }>(`/orders/${order.id}/review/prepare`, { body: { rating, body: text } })
      const tx = await callMarketplace(prep.call)
      for (let i = 0; i < 6; i++) {
        const r = await api<{ ok?: boolean; pending?: boolean }>(`/orders/${order.id}/review/confirm`, { body: { txHash: tx } })
        if (r.ok) {
          toast.success('Thank you. Your review is recorded onchain.')
          onDone()
          onClose()
          return
        }
        await sleep(2000)
      }
      toast.message('Your review was sent. It will appear once the network confirms it.')
      onDone()
      onClose()
    } catch (e) {
      const m = ((e as { message?: string })?.message ?? '').toLowerCase()
      toast.error(m.includes('rejected') || m.includes('denied') ? 'Cancelled.' : e instanceof ApiError ? e.message : 'The review did not go through. Nothing was changed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-4">
      <div className="absolute inset-0" style={{ background: 'rgba(18,45,69,0.45)', backdropFilter: 'blur(4px)' }} onClick={busy ? undefined : onClose} />
      <div className="relative w-full sm:max-w-md rounded-2xl shadow-2xl" style={{ background: 'var(--surface-strong)', border: '1px solid var(--border)' }}>
        <div className="flex items-center justify-between px-6 py-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <h2 className="display font-bold text-lg" style={{ color: 'var(--ink)' }}>Review this seller</h2>
          <button onClick={onClose} aria-label="Close" className="w-8 h-8 flex items-center justify-center rounded-full" style={{ background: 'var(--surface-muted)', color: 'var(--muted)' }}><X size={16} /></button>
        </div>
        <div className="p-6 space-y-4">
          <p className="text-sm" style={{ color: 'var(--muted)' }}>For {order.title}. Only buyers with a completed order can review, once per order. Your name is not shown.</p>
          <div className="flex items-center gap-1" role="radiogroup" aria-label="Rating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} onClick={() => setRating(n)} aria-label={`${n} star${n > 1 ? 's' : ''}`} className="min-w-[44px] min-h-[44px] flex items-center justify-center">
                <Star size={28} fill={n <= rating ? '#f59e0b' : 'none'} style={{ color: n <= rating ? '#f59e0b' : 'var(--subtle)' }} />
              </button>
            ))}
          </div>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            maxLength={1000}
            placeholder="What was it like to buy from this seller?"
            className="w-full rounded-xl px-3 py-2.5 text-sm outline-none"
            style={{ background: 'var(--surface-muted)', color: 'var(--ink)', border: '1.5px solid var(--border)' }}
          />
          <button
            onClick={() => void submit()}
            disabled={busy || rating === 0 || text.trim().length < 10}
            className="w-full min-h-[44px] rounded-xl text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50 active:scale-[0.98]"
            style={{ background: 'var(--accent)', color: '#fff' }}
          >
            {busy && <Loader size={14} className="animate-spin" />} Post review
          </button>
          <p className="text-xs" style={{ color: 'var(--subtle)' }}>This takes one approval and a small network fee.</p>
        </div>
      </div>
    </div>
  )
}
