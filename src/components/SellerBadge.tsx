import { useEffect, useState } from 'react'
import { BadgeCheck, Star } from 'lucide-react'
import { api } from '@/lib/api'

interface OnchainSeller {
  registered: boolean
  completedSales: number
  completedVolumeUsdc: string
  disputesResolved: number
  disputesLost: number
  ratingCount: number
  rating: number | null
}

type State = { kind: 'loading' } | { kind: 'off' } | { kind: 'ready'; seller: OnchainSeller }

/** A seller's public record read straight from the marketplace contract. */
export function SellerBadge({ address, compact = false }: { address: string; compact?: boolean }) {
  const [state, setState] = useState<State>({ kind: 'loading' })

  useEffect(() => {
    let cancelled = false
    api<{ enabled: boolean; seller?: OnchainSeller; unavailable?: boolean }>(`/chain/seller/${address}`, { auth: false })
      .then((r) => { if (!cancelled) setState(r.enabled && r.seller ? { kind: 'ready', seller: r.seller } : { kind: 'off' }) })
      .catch(() => { if (!cancelled) setState({ kind: 'off' }) })
    return () => { cancelled = true }
  }, [address])

  if (state.kind === 'loading') {
    return <div className="h-6 w-40 rounded-full animate-pulse" style={{ background: 'var(--surface-muted)' }} aria-hidden />
  }
  if (state.kind === 'off') return null

  const s = state.seller
  if (!s.registered) {
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded-full" style={{ background: 'var(--surface-muted)', color: 'var(--muted)' }}>
        No onchain record yet
      </span>
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Seller record read from the marketplace contract">
      <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full" style={{ background: 'rgba(26,128,71,0.12)', color: 'var(--success)' }}>
        <BadgeCheck size={12} /> Onchain seller
      </span>
      <span className="text-[11px] px-2 py-0.5 rounded-full tabular-nums" style={{ background: 'var(--surface)', color: 'var(--muted)' }}>
        {s.completedSales} {s.completedSales === 1 ? 'sale' : 'sales'}
      </span>
      {s.ratingCount > 0 && s.rating !== null && (
        <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full tabular-nums" style={{ background: 'var(--surface)', color: 'var(--muted)' }}>
          <Star size={11} fill="currentColor" /> {s.rating.toFixed(1)} ({s.ratingCount})
        </span>
      )}
      {!compact && (
        <span className="text-[11px] px-2 py-0.5 rounded-full tabular-nums" style={{ background: 'var(--surface)', color: 'var(--muted)' }}>
          {s.disputesResolved} {s.disputesResolved === 1 ? 'dispute' : 'disputes'} ruled, {s.disputesLost} lost
        </span>
      )}
    </div>
  )
}
