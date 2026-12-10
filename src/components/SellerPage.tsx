import { useEffect, useState } from 'react'
import { ArrowLeft, BadgeCheck, ShieldCheck, Star, Store } from 'lucide-react'
import { api, toListing } from '@/lib/api'
import type { ApiListing } from '@/lib/api'
import { ListingCard } from '@/components/ListingCard'
import { useCurrency } from '@/lib/currency'
import type { Listing } from '@/types'

interface OnchainSeller {
  registered: boolean
  completedSales: number
  completedVolumeUsdc: string
  disputesResolved: number
  disputesLost: number
  ratingCount: number
  rating: number | null
}
interface Review { id: string; rating: number; body: string; at: number; reviewHash: string; tx: string | null }
interface Shop { address: string; name: string; bio: string; countryCode: string | null }

interface Props {
  address: string
  onBack: () => void
  onBuy: (listing: Listing) => void
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

/** A seller's public shop: who they are, their record read from the contract, what buyers said, and what they sell. */
export function SellerPage({ address, onBack, onBuy }: Props) {
  const { localText } = useCurrency()
  const [shop, setShop] = useState<Shop | null>(null)
  const [listings, setListings] = useState<Listing[]>([])
  const [seller, setSeller] = useState<OnchainSeller | null>(null)
  const [reviews, setReviews] = useState<Review[]>([])
  const [loading, setLoading] = useState(true)
  const [missing, setMissing] = useState(false)

  useEffect(() => {
    let cancelled = false
    const done = () => { if (!cancelled) setLoading(false) }
    api<{ shop: Shop; listings: ApiListing[] }>(`/shops/${address}`, { auth: false })
      .then((r) => { if (!cancelled) { setShop(r.shop); setListings(r.listings.map(toListing)) } })
      .catch(() => { if (!cancelled) setMissing(true) })
      .finally(done)
    api<{ enabled: boolean; seller?: OnchainSeller }>(`/chain/seller/${address}`, { auth: false })
      .then((r) => { if (!cancelled && r.seller) setSeller(r.seller) })
      .catch(() => undefined)
    api<{ reviews: Review[] }>(`/chain/reviews/${address}`, { auth: false })
      .then((r) => { if (!cancelled) setReviews(r.reviews) })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [address])

  const stat = (label: string, value: string, hint?: string) => (
    <div className="rounded-2xl border p-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
      <p className="text-xs" style={{ color: 'var(--muted)' }}>{label}</p>
      <p className="display text-xl font-bold tabular-nums" style={{ color: 'var(--ink)' }}>{value}</p>
      {hint && <p className="text-[11px]" style={{ color: 'var(--subtle)' }}>{hint}</p>}
    </div>
  )

  return (
    <section className="max-w-5xl mx-auto px-4 py-6 space-y-6">
      <button onClick={onBack} className="inline-flex items-center gap-1.5 text-sm font-semibold" style={{ color: 'var(--accent-hover)' }}>
        <ArrowLeft size={16} /> Back to the marketplace
      </button>

      {loading && <p className="text-sm py-16 text-center" style={{ color: 'var(--muted)' }}>Loading this shop…</p>}
      {!loading && missing && (
        <p className="text-sm py-16 text-center" style={{ color: 'var(--muted)' }}>This shop could not be found.</p>
      )}

      {shop && (
        <>
          <header className="rounded-3xl border p-5" style={{ background: 'var(--surface-strong)', borderColor: 'var(--border)' }}>
            <div className="flex items-start gap-4">
              <div className="w-14 h-14 rounded-2xl flex items-center justify-center shrink-0" style={{ background: 'var(--surface-muted)', color: 'var(--accent-hover)' }}>
                <Store size={26} />
              </div>
              <div className="min-w-0">
                <h1 className="display text-2xl font-bold break-words" style={{ color: 'var(--ink)' }}>{shop.name}</h1>
                {shop.bio && <p className="text-sm mt-1" style={{ color: 'var(--muted)' }}>{shop.bio}</p>}
                <div className="flex flex-wrap gap-1.5 mt-3">
                  {seller?.registered && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full" style={{ background: 'rgba(26,128,71,0.12)', color: 'var(--success)' }}>
                      <BadgeCheck size={13} /> Onchain seller badge
                    </span>
                  )}
                  {listings.some((l) => l.proof?.anchored && l.proof.current) && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full" style={{ background: 'rgba(26,128,71,0.12)', color: 'var(--success)' }}>
                      <ShieldCheck size={13} /> Listings with proof
                    </span>
                  )}
                  <span className="text-xs px-2.5 py-1 rounded-full tabular-nums" style={{ background: 'var(--surface-muted)', color: 'var(--muted)' }}>
                    Wallet {short(shop.address)}
                  </span>
                </div>
              </div>
            </div>
          </header>

          <div>
            <h2 className="display text-lg font-bold mb-2" style={{ color: 'var(--ink)' }}>Track record</h2>
            {seller?.registered ? (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {stat('Completed sales', String(seller.completedSales))}
                  {stat('Sales volume', `${Number(seller.completedVolumeUsdc).toFixed(2)} USDC`, localText(seller.completedVolumeUsdc) ?? undefined)}
                  {stat('Rating', seller.ratingCount > 0 && seller.rating !== null ? `${seller.rating.toFixed(1)} / 5` : 'None yet', `${seller.ratingCount} ${seller.ratingCount === 1 ? 'review' : 'reviews'}`)}
                  {stat('Disputes', `${seller.disputesResolved} ruled`, `${seller.disputesLost} against the seller`)}
                </div>
                <p className="text-xs mt-2" style={{ color: 'var(--subtle)' }}>
                  Read directly from the marketplace contract, so it cannot be edited by the shop or by us.
                </p>
              </>
            ) : (
              <p className="text-sm" style={{ color: 'var(--muted)' }}>This seller has no onchain record yet.</p>
            )}
          </div>

          <div>
            <h2 className="display text-lg font-bold mb-2" style={{ color: 'var(--ink)' }}>What buyers say</h2>
            {reviews.length === 0 ? (
              <p className="text-sm" style={{ color: 'var(--muted)' }}>No reviews yet.</p>
            ) : (
              <ul className="space-y-2">
                {reviews.map((r) => (
                  <li key={r.id} className="rounded-2xl border p-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-sm font-semibold tabular-nums" style={{ color: 'var(--ink)' }}>
                        <Star size={14} fill="currentColor" style={{ color: 'var(--warn-ink)' }} /> {r.rating} / 5
                      </span>
                      <span className="text-[11px]" style={{ color: 'var(--subtle)' }}>
                        Verified buyer · {new Date(r.at).toLocaleDateString()}
                      </span>
                    </div>
                    <p className="text-sm mt-1.5 break-words" style={{ color: 'var(--ink-2)' }}>{r.body}</p>
                    <p className="text-[11px] mt-1.5 break-all" style={{ color: 'var(--subtle)' }}>
                      Review fingerprint recorded onchain: {r.reviewHash.slice(0, 18)}…
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h2 className="display text-lg font-bold mb-2" style={{ color: 'var(--ink)' }}>For sale ({listings.length})</h2>
            {listings.length === 0 ? (
              <p className="text-sm" style={{ color: 'var(--muted)' }}>Nothing for sale right now.</p>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {listings.map((l) => <ListingCard key={l.id} listing={l} onBuy={onBuy} />)}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  )
}
