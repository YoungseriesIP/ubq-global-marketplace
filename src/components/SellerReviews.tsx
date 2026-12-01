import { useEffect, useState } from 'react'
import { ShieldCheck, Star } from 'lucide-react'
import { api } from '@/lib/api'

interface Review { id: string; rating: number; body: string; at: number }

/** What past buyers wrote. Each one has its fingerprint recorded onchain, so the text cannot be quietly changed. */
export function SellerReviews({ address }: { address: string }) {
  const [reviews, setReviews] = useState<Review[]>([])

  useEffect(() => {
    let cancelled = false
    api<{ reviews: Review[] }>(`/chain/reviews/${address}`, { auth: false })
      .then((r) => { if (!cancelled) setReviews(r.reviews.slice(0, 3)) })
      .catch(() => { /* no reviews shown */ })
    return () => { cancelled = true }
  }, [address])

  if (reviews.length === 0) return null
  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold uppercase tracking-widest" style={{ color: 'var(--subtle)' }}>What buyers say</p>
      {reviews.map((r) => (
        <div key={r.id} className="rounded-xl px-3 py-2 text-sm" style={{ background: 'var(--surface)', color: 'var(--ink)' }}>
          <p className="flex items-center gap-1 mb-0.5" aria-label={`${r.rating} out of 5`}>
            {[1, 2, 3, 4, 5].map((n) => <Star key={n} size={12} fill={n <= r.rating ? '#f59e0b' : 'none'} style={{ color: n <= r.rating ? '#f59e0b' : 'var(--subtle)' }} />)}
            <span className="ml-1 inline-flex items-center gap-0.5 text-[10px] font-semibold" style={{ color: 'var(--success)' }}><ShieldCheck size={10} /> Recorded onchain</span>
          </p>
          <p>{r.body}</p>
        </div>
      ))}
    </div>
  )
}
