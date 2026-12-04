import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Search } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/auth/AuthContext'
import { api, type ApiOrder } from '@/lib/api'
import { CURRENCY_OPTIONS, useCurrency } from '@/lib/currency'
import { COUNTRY_LIST } from '@/services/useCountryFilter'
import { StatusPill } from '@/components/ShopPage'
import { OrderDetail } from '@/components/OrderDetail'
import { useTheme, type ThemePreference } from '@/lib/theme'
import { SignInInfo } from '@/components/SignInInfo'
import { Btn, Card } from '@/security/ui'

export interface Prefs {
  currency: string | null
  country: string | null
  category: string | null
  emailGroups: { orders: boolean; disputes: boolean; refunds: boolean; reviews: boolean }
}

interface Summary {
  buying: { open: number; completed: number; spentUsdc: string; refundedUsdc: string }
  selling: { open: number; completed: number; earnedUsdc: string }
  disputes: number
  listings: { active: number; review: number; reserved: number; sold: number }
  waitingForPayment: number
}

interface MarketInfo { address: string | null; explorerBase: string | null; releaseTimeoutSeconds: number | null; disputeTimeoutSeconds: number | null }

const CATEGORIES = ['Electronics', 'Fashion', 'Art', 'Books', 'Collectibles', 'Home', 'Sports', 'Other']
type Filter = 'all' | 'buying' | 'selling' | 'active' | 'done'
const ACTIVE = new Set(['escrowed', 'disputed', 'unverified', 'escrow_pending', 'pending_payment'])

const field = 'w-full min-h-[44px] rounded-xl border px-3 text-sm outline-none'
const fieldStyle = { background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--ink)' }

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-2xl border p-4" style={{ background: 'var(--surface-strong)', borderColor: 'var(--border)' }}>
      <div className="text-xs font-semibold" style={{ color: 'var(--muted)' }}>{label}</div>
      <div className="display font-bold text-2xl tabular-nums mt-1" style={{ color: 'var(--ink)' }}>{value}</div>
      {hint && <div className="text-xs mt-0.5" style={{ color: 'var(--subtle)' }}>{hint}</div>}
    </div>
  )
}

interface Props {
  onBack: () => void
  onPrefsSaved: (p: Prefs) => void
  onOpenSecurity: () => void
  onOrderChanged: () => void
}

export function Dashboard({ onBack, onPrefsSaved, onOpenSecurity, onOrderChanged }: Props) {
  const { user, config, openSignIn } = useAuth()
  const { localText, setCurrency } = useCurrency()
  const theme = useTheme()
  const chainId = config?.chainId ?? 5042002
  const [summary, setSummary] = useState<Summary | null>(null)
  const [orders, setOrders] = useState<ApiOrder[]>([])
  const [market, setMarket] = useState<MarketInfo | null>(null)
  const [prefs, setPrefs] = useState<Prefs | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<ApiOrder | null>(null)
  const [tick, setTick] = useState(0)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  const reload = useCallback(() => { setTick((t) => t + 1); onOrderChanged() }, [onOrderChanged])

  useEffect(() => {
    if (!user) return
    let cancelled = false
    Promise.all([
      api<Summary>('/me/dashboard'),
      api<{ orders: ApiOrder[] }>('/orders/mine'),
      api<Prefs>('/me/prefs'),
    ]).then(([s, o, p]) => {
      if (cancelled) return
      setSummary(s); setOrders(o.orders); setPrefs(p); setFailed(false)
      setOpen((cur) => (cur ? o.orders.find((x) => x.id === cur.id) ?? null : null))
    }).catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [user, tick])

  useEffect(() => {
    api<MarketInfo>('/chain/marketplace', { auth: false }).then(setMarket).catch(() => undefined)
  }, [])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return orders.filter((o) => {
      if (filter === 'buying' && o.role !== 'buyer') return false
      if (filter === 'selling' && o.role !== 'seller') return false
      if (filter === 'active' && !ACTIVE.has(o.status)) return false
      if (filter === 'done' && ACTIVE.has(o.status)) return false
      return !q || o.title.toLowerCase().includes(q) || o.id.startsWith(q)
    })
  }, [orders, filter, query])

  async function savePrefs() {
    if (!prefs) return
    setSaving(true)
    try {
      const saved = await api<Prefs>('/me/prefs', { method: 'PUT', body: prefs })
      setPrefs(saved)
      setCurrency(saved.currency)
      onPrefsSaved(saved)
      toast.success('Your preferences are saved')
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  if (!user) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 text-center">
        <h2 className="display font-bold text-xl mb-2" style={{ color: 'var(--ink)' }}>Your dashboard</h2>
        <p className="text-sm mb-5" style={{ color: 'var(--muted)' }}>Sign in to see your orders and set your preferences.</p>
        <Btn onClick={openSignIn}>Sign in</Btn>
      </div>
    )
  }

  const chip = (id: Filter, label: string) => (
    <button
      key={id}
      onClick={() => setFilter(id)}
      aria-pressed={filter === id}
      className="px-3 py-1.5 rounded-full text-xs font-bold border"
      style={{ background: filter === id ? 'var(--ink)' : 'var(--surface-strong)', color: filter === id ? '#fff' : 'var(--ink)', borderColor: 'var(--border)' }}
    >{label}</button>
  )

  return (
    <div className="max-w-3xl mx-auto px-4 pb-24 space-y-5">
      <button onClick={onBack} className="inline-flex items-center gap-1.5 text-sm font-semibold mt-4" style={{ color: 'var(--muted)' }}>
        <ArrowLeft size={16} /> Back
      </button>
      <h2 className="display font-bold text-2xl" style={{ color: 'var(--ink)' }}>Your dashboard</h2>
      <Card title="Your account"><SignInInfo user={user} /></Card>

      {failed && <p className="text-sm" style={{ color: 'var(--danger)' }}>We could not load everything. <button className="underline" onClick={reload}>Try again</button></p>}

      <div className="grid grid-cols-2 gap-3">
        <Stat label="You have bought" value={localText(summary?.buying.spentUsdc ?? '0') ?? `${summary?.buying.spentUsdc ?? '0.00'} USDC`} hint={`${summary?.buying.completed ?? 0} completed, ${summary?.buying.open ?? 0} open`} />
        <Stat label="You have sold" value={localText(summary?.selling.earnedUsdc ?? '0') ?? `${summary?.selling.earnedUsdc ?? '0.00'} USDC`} hint={`${summary?.selling.completed ?? 0} completed, ${summary?.selling.open ?? 0} open`} />
        <Stat label="Disputes open" value={String(summary?.disputes ?? 0)} hint="Money stays in escrow until ruled" />
        <Stat label="Your listings" value={String(summary?.listings.active ?? 0)} hint={`${summary?.listings.sold ?? 0} sold, ${summary?.listings.reserved ?? 0} reserved`} />
      </div>

      <Card title="Order history">
        <div className="flex gap-2 flex-wrap mb-3">
          {chip('all', 'All')}{chip('active', 'Active')}{chip('done', 'Finished')}{chip('buying', 'Buying')}{chip('selling', 'Selling')}
        </div>
        <div className="relative mb-3">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--subtle)' }} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by item or order number" aria-label="Search orders" className={`${field} pl-9`} style={fieldStyle} />
        </div>
        {shown.length === 0 ? (
          <p className="text-sm py-6 text-center" style={{ color: 'var(--muted)' }}>{orders.length === 0 ? 'No orders yet. They will appear here after your first purchase or sale.' : 'No orders match.'}</p>
        ) : (
          <ul className="space-y-2">
            {shown.map((o) => (
              <li key={o.id}>
                <button
                  onClick={() => setOpen(o)}
                  className="w-full text-left rounded-xl border px-4 py-3 flex items-center gap-3"
                  style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
                >
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full" style={{ background: o.role === 'seller' ? 'rgba(26,128,71,0.12)' : 'rgba(16,97,166,0.12)', color: o.role === 'seller' ? 'var(--success)' : 'var(--accent-hover)' }}>
                    {o.role === 'seller' ? 'Sold' : 'Bought'}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold truncate" style={{ color: 'var(--ink)' }}>{o.title}</span>
                    <span className="block text-xs" style={{ color: 'var(--subtle)' }}>{new Date(o.createdAt).toLocaleDateString()} · #{o.id.slice(0, 8)}</span>
                  </span>
                  <span className="text-right shrink-0">
                    <span className="block text-sm font-bold tabular-nums" style={{ color: 'var(--ink)' }}>{o.amountUsdc} USDC</span>
                    <StatusPill status={o.status} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {prefs && (
        <Card title="Your preferences">
          <div className="space-y-4">
            <label className="block text-sm font-semibold" style={{ color: 'var(--ink)' }}>
              Show prices in
              <select className={`${field} mt-1`} style={fieldStyle} value={prefs.currency ?? ''} onChange={(e) => setPrefs({ ...prefs, currency: e.target.value || null })}>
                <option value="">My country's currency</option>
                {CURRENCY_OPTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label className="block text-sm font-semibold" style={{ color: 'var(--ink)' }}>
              Show items from
              <select className={`${field} mt-1`} style={fieldStyle} value={prefs.country ?? ''} onChange={(e) => setPrefs({ ...prefs, country: e.target.value || null })}>
                <option value="">All countries</option>
                {COUNTRY_LIST.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
              </select>
            </label>
            <label className="block text-sm font-semibold" style={{ color: 'var(--ink)' }}>
              Start on this category
              <select className={`${field} mt-1`} style={fieldStyle} value={prefs.category ?? ''} onChange={(e) => setPrefs({ ...prefs, category: e.target.value || null })}>
                <option value="">All categories</option>
                {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label className="block text-sm font-semibold" style={{ color: 'var(--ink)' }}>
              Appearance on this device
              <select className={`${field} mt-1`} style={fieldStyle} value={theme.preference} onChange={(e) => theme.setPreference(e.target.value as ThemePreference)}>
                <option value="system">Match my device</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </label>
            <fieldset>
              <legend className="text-sm font-semibold mb-1" style={{ color: 'var(--ink)' }}>Which emails I want</legend>
              <p className="text-xs mb-2" style={{ color: 'var(--muted)' }}>
                This only applies once you turn on order emails in <button className="underline" onClick={onOpenSecurity}>Security</button>. The bell always shows everything.
              </p>
              {([['orders', 'Orders and payments'], ['disputes', 'Disputes'], ['refunds', 'Refunds'], ['reviews', 'Reviews']] as const).map(([k, label]) => (
                <label key={k} className="flex items-center gap-2 min-h-[36px] text-sm" style={{ color: 'var(--ink)' }}>
                  <input type="checkbox" checked={prefs.emailGroups[k]} onChange={(e) => setPrefs({ ...prefs, emailGroups: { ...prefs.emailGroups, [k]: e.target.checked } })} />
                  {label}
                </label>
              ))}
            </fieldset>
            <Btn onClick={() => void savePrefs()} disabled={saving}>{saving ? 'Saving…' : 'Save preferences'}</Btn>
          </div>
        </Card>
      )}

      {open && (
        <OrderDetail
          order={open}
          chainId={chainId}
          contract={market?.address ?? null}
          explorerBase={market?.explorerBase ?? null}
          releaseSeconds={market?.releaseTimeoutSeconds ?? null}
          disputeSeconds={market?.disputeTimeoutSeconds ?? null}
          onClose={() => setOpen(null)}
          onChanged={reload}
        />
      )}
    </div>
  )
}
