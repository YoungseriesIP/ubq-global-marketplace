import { useEffect, useState } from 'react'
import { Loader, X } from 'lucide-react'
import { toast } from 'sonner'
import { useWalletActions } from '@/auth/payments'
import { api, ApiError } from '@/lib/api'
import type { ApiOrder } from '@/lib/api'

interface Note { id: number; mine: boolean; role: 'buyer' | 'seller'; body: string; at: number }
interface Thread { status: string; notes: Note[]; ruling: { outcome: string; reason: string } | null }

interface Props {
  order: ApiOrder
  chainId: number
  /** Seconds the admin has to rule before the buyer can reclaim the money. */
  disputeSeconds: number | null
  onClose: () => void
  onChanged: () => void
}

/** Evidence thread for one order. In escrow it opens the dispute; once disputed it only collects notes. */
export function DisputeModal({ order, chainId, disputeSeconds, onClose, onChanged }: Props) {
  const { callMarketplace } = useWalletActions(chainId)
  const [thread, setThread] = useState<Thread | null>(null)
  const [tick, setTick] = useState(0)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [now] = useState(() => Date.now())

  useEffect(() => {
    let cancelled = false
    api<Thread>(`/orders/${order.id}/dispute`)
      .then((r) => { if (!cancelled) setThread(r) })
      .catch(() => { /* an empty thread is fine */ })
    return () => { cancelled = true }
  }, [order.id, tick])

  const open = order.status === 'escrowed'
  const deadline = order.disputedAt && disputeSeconds ? order.disputedAt + disputeSeconds * 1000 : null
  const canReclaim = order.role === 'buyer' && order.status === 'disputed' && deadline !== null && now >= deadline

  async function addNote(): Promise<boolean> {
    try {
      await api(`/orders/${order.id}/dispute/notes`, { body: { body: text } })
      setText('')
      setTick((t) => t + 1)
      return true
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Could not save your note.')
      return false
    }
  }

  async function openDisputeNow() {
    if (!order.onchainOrderId || !order.buyer || !order.seller) return
    setBusy(true)
    try {
      if (!(await addNote())) return
      await callMarketplace({ fn: 'openDispute', args: [order.onchainOrderId, order.buyer, order.seller] })
      await api(`/payments/${order.id}/recheck`, { method: 'POST', body: {} })
      toast.success('Dispute opened. The money stays in escrow until it is ruled on.')
      onChanged()
      onClose()
    } catch (e) {
      const m = ((e as { message?: string })?.message ?? '').toLowerCase()
      toast.error(m.includes('rejected') || m.includes('denied') ? 'Cancelled.' : e instanceof ApiError ? e.message : 'The dispute could not be opened. Nothing was changed.')
    } finally {
      setBusy(false)
    }
  }

  async function reclaim() {
    if (!order.onchainOrderId || !order.seller) return
    setBusy(true)
    try {
      await callMarketplace({ fn: 'reclaimAfterDisputeTimeout', args: [order.onchainOrderId, order.seller] })
      await api(`/payments/${order.id}/recheck`, { method: 'POST', body: {} })
      toast.success('Your money is back in your balance. Withdraw it from My Shop.')
      onChanged()
      onClose()
    } catch {
      toast.error('Could not reclaim yet. Nothing was changed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-4">
      <div className="absolute inset-0" style={{ background: 'rgba(18,45,69,0.45)', backdropFilter: 'blur(4px)' }} onClick={busy ? undefined : onClose} />
      <div className="relative w-full sm:max-w-md max-h-[85vh] overflow-y-auto rounded-2xl shadow-2xl" style={{ background: 'var(--surface-strong)', border: '1px solid var(--border)' }}>
        <div className="flex items-center justify-between px-6 py-4 border-b" style={{ borderColor: 'var(--border)' }}>
          <h2 className="display font-bold text-lg" style={{ color: 'var(--ink)' }}>{open ? 'Open a dispute' : 'Dispute'}</h2>
          <button onClick={onClose} aria-label="Close" className="w-8 h-8 flex items-center justify-center rounded-full" style={{ background: 'var(--surface-muted)', color: 'var(--muted)' }}><X size={16} /></button>
        </div>
        <div className="p-6 space-y-4">
          <p className="text-sm" style={{ color: 'var(--muted)' }}>
            {open
              ? 'The money stays in escrow while we look at what happened. Explain the problem clearly. The other side can answer, and a marketplace admin then decides and writes down the reason.'
              : 'Add anything that helps the admin decide. Both sides can read this thread. The admin writes the final reason below once it is decided.'}
          </p>

          {thread && thread.notes.length > 0 && (
            <ul className="space-y-2">
              {thread.notes.map((n) => (
                <li key={n.id} className="rounded-xl px-3 py-2 text-sm" style={{ background: n.mine ? 'rgba(16,97,166,0.08)' : 'var(--surface-muted)', color: 'var(--ink)' }}>
                  <p className="text-[11px] font-semibold uppercase tracking-wide mb-0.5" style={{ color: 'var(--subtle)' }}>{n.mine ? 'You' : n.role === 'buyer' ? 'Buyer' : 'Seller'} · {new Date(n.at).toLocaleDateString()}</p>
                  {n.body}
                </li>
              ))}
            </ul>
          )}

          {thread?.ruling && (
            <div className="rounded-xl p-3 text-sm" style={{ background: 'rgba(26,128,71,0.08)', color: 'var(--ink)' }}>
              <p className="font-bold mb-1">Ruling: {thread.ruling.outcome === 'buyer' ? 'in favour of the buyer' : 'in favour of the seller'}</p>
              <p>{thread.ruling.reason}</p>
            </div>
          )}

          {(open || order.status === 'disputed') && (
            <>
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={4}
                maxLength={2000}
                placeholder={open ? 'What went wrong? Include dates, tracking numbers or anything you can point to.' : 'Add a note or more detail'}
                className="w-full rounded-xl px-3 py-2.5 text-sm outline-none"
                style={{ background: 'var(--surface-muted)', color: 'var(--ink)', border: '1.5px solid var(--border)' }}
              />
              {open ? (
                <button
                  onClick={() => void openDisputeNow()}
                  disabled={busy || text.trim().length < 10}
                  className="w-full min-h-[44px] rounded-xl text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50 active:scale-[0.98]"
                  style={{ background: 'var(--danger)', color: '#fff' }}
                >
                  {busy && <Loader size={14} className="animate-spin" />} Open dispute
                </button>
              ) : (
                <button
                  onClick={() => void addNote()}
                  disabled={busy || text.trim().length < 10}
                  className="w-full min-h-[44px] rounded-xl text-sm font-bold disabled:opacity-50 active:scale-[0.98]"
                  style={{ background: 'var(--accent)', color: '#fff' }}
                >
                  Add note
                </button>
              )}
            </>
          )}

          {order.status === 'disputed' && deadline && (
            <p className="text-xs" style={{ color: 'var(--subtle)' }}>
              The admin has until {new Date(deadline).toLocaleDateString()} to rule.
              {order.role === 'buyer' ? ' After that you can take your money back.' : ' If there is no ruling by then, the buyer can take the money back.'}
            </p>
          )}
          {canReclaim && (
            <button onClick={() => void reclaim()} disabled={busy} className="w-full min-h-[44px] rounded-xl text-sm font-bold disabled:opacity-50 active:scale-[0.98]" style={{ background: 'var(--accent)', color: '#fff' }}>
              {busy ? 'Working…' : 'Take my money back'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
