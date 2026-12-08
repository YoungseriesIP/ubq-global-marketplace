import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, Copy, Droplets, ExternalLink, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/auth/AuthContext'
import { useUsdcBalance } from '@/auth/payments'
import { api } from '@/lib/api'
import { useCurrency } from '@/lib/currency'
import { requireChain } from '@/onchain-facts'
import { EarningsCard } from '@/components/EarningsCard'
import { FaucetModal } from '@/components/FaucetModal'
import { QrCode } from '@/components/QrCode'
import { Btn, Card } from '@/security/ui'

interface Row {
  id: string
  txHash: string
  at: number
  direction: 'in' | 'out' | 'self'
  counterparty: string
  amountUsdc: string
  method: string | null
  small: boolean
  label: string
  kind: 'marketplace' | 'user' | 'external'
}

type Filter = 'all' | 'in' | 'out'

export function WalletPage({ onBack }: { onBack: () => void }) {
  const { user, config, openSignIn } = useAuth()
  const { localText } = useCurrency()
  const chainId = config?.chainId ?? 5042002
  const { balance, refresh } = useUsdcBalance(chainId)
  const [rows, setRows] = useState<Row[]>([])
  const [explorer, setExplorer] = useState<string | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<Filter>('all')
  const [tick, setTick] = useState(0)
  const [faucet, setFaucet] = useState(false)
  const [earningsKey, setEarningsKey] = useState(0)

  const chain = useMemo(() => { try { return requireChain(chainId) } catch { return null } }, [chainId])
  const isTestnet = !!chain && chain.scpBlockchain?.endsWith('-TESTNET') === true

  useEffect(() => {
    if (!user) return
    let live = true
    api<{ transfers: Row[]; unavailable: boolean; explorer: string }>('/funds/history')
      .then((r) => { if (live) { setRows(r.transfers); setExplorer(r.explorer); setUnavailable(r.unavailable); setLoading(false) } })
      .catch(() => { if (live) { setUnavailable(true); setLoading(false) } })
    return () => { live = false }
  }, [user, tick])

  const reload = useCallback(() => { setLoading(true); setTick((t) => t + 1); refresh(); setEarningsKey((k) => k + 1) }, [refresh])

  const shown = useMemo(() => rows.filter((r) => filter === 'all' || (filter === 'in' ? r.direction === 'in' : r.direction !== 'in')), [rows, filter])

  async function copyAddress() {
    if (!user) return
    try { await navigator.clipboard.writeText(user.address); toast.success('Wallet address copied') } catch { toast.error('Could not copy. Select the address and copy it by hand.') }
  }

  if (!user) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 text-center">
        <h2 className="display font-bold text-xl mb-2" style={{ color: 'var(--ink)' }}>Your wallet</h2>
        <p className="text-sm mb-5" style={{ color: 'var(--muted)' }}>Sign in to see your balance and receive money.</p>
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
      <div className="flex items-center justify-between gap-3">
        <h2 className="display font-bold text-2xl" style={{ color: 'var(--ink)' }}>Your wallet</h2>
        <button onClick={reload} aria-label="Refresh" className="w-10 h-10 rounded-full border flex items-center justify-center" style={{ background: 'var(--surface-strong)', borderColor: 'var(--border)', color: 'var(--ink)' }}>
          <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      <div className="rounded-2xl border p-5" style={{ background: 'var(--surface-strong)', borderColor: 'var(--border)' }}>
        <p className="text-xs font-semibold" style={{ color: 'var(--muted)' }}>Balance</p>
        <p className="display font-bold text-4xl tabular-nums mt-1" style={{ color: 'var(--ink)' }}>{balance === null ? '—' : `${balance} USDC`}</p>
        {balance !== null && localText(balance) && <p className="text-sm mt-0.5" style={{ color: 'var(--subtle)' }}>{localText(balance)}</p>}
        <p className="text-xs mt-2" style={{ color: 'var(--subtle)' }}>This is the money in your own wallet. It also pays the small network fee on every action.</p>
        {isTestnet && (
          <div className="mt-4">
            <Btn onClick={() => setFaucet(true)}><Droplets size={14} className="inline mr-1.5" />Get free test USDC</Btn>
          </div>
        )}
      </div>

      <EarningsCard chainId={chainId} reloadKey={earningsKey} />

      <Card title="Receive money">
        <div className="flex flex-col sm:flex-row gap-5 items-center sm:items-start">
          <QrCode value={user.address} label="QR code of your wallet address" />
          <div className="min-w-0 flex-1 w-full">
            <p className="text-sm mb-2" style={{ color: 'var(--ink-2)' }}>
              Share this address to get paid. Anyone can scan the code or paste the address into their wallet.
            </p>
            <button onClick={() => void copyAddress()} className="w-full flex items-center justify-between gap-2 px-3 py-3 rounded-xl text-xs font-mono text-left" style={{ background: 'var(--surface-muted)', color: 'var(--ink)' }}>
              <span className="break-all">{user.address}</span>
              <Copy size={14} className="shrink-0" />
            </button>
            <p className="text-xs mt-3 rounded-lg px-3 py-2" style={{ background: 'rgba(245,158,11,0.14)', color: 'var(--warn-ink)' }}>
              Only send USDC on {chain?.name ?? 'Arc'} to this address. Money sent on a different network, or a different token, may be lost for good.
            </p>
          </div>
        </div>
      </Card>

      <Card title="Money in and out">
        <div className="flex gap-2 mb-3">{chip('all', 'All')}{chip('in', 'Received')}{chip('out', 'Sent')}</div>
        {unavailable && <p className="text-sm mb-3" style={{ color: 'var(--warn-ink)' }}>We could not reach the network explorer just now. Try the refresh button in a moment.</p>}
        {loading && rows.length === 0 ? (
          <p className="text-sm py-6 text-center" style={{ color: 'var(--muted)' }}>Loading…</p>
        ) : shown.length === 0 ? (
          <p className="text-sm py-6 text-center" style={{ color: 'var(--muted)' }}>No transfers yet. Money you receive or pay will show here.</p>
        ) : (
          <ul className="space-y-2">
            {shown.map((r) => {
              const incoming = r.direction === 'in'
              return (
                <li key={r.id} className="rounded-xl border px-4 py-3 flex items-center gap-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                  <span className="w-9 h-9 rounded-full flex items-center justify-center shrink-0" style={{ background: incoming ? 'rgba(26,128,71,0.14)' : 'rgba(16,97,166,0.14)', color: incoming ? 'var(--success)' : 'var(--accent-hover)' }}>
                    {incoming ? <ArrowDownLeft size={16} /> : <ArrowUpRight size={16} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold truncate" style={{ color: 'var(--ink)' }}>
                      {incoming ? 'From' : 'To'} {r.label}
                    </span>
                    <span className="block text-xs" style={{ color: 'var(--subtle)' }}>
                      {new Date(r.at).toLocaleString()}
                      {r.small && <span className="ml-2 font-semibold" style={{ color: 'var(--warn-ink)' }}>Very small amount</span>}
                    </span>
                  </span>
                  <span className="text-right shrink-0">
                    <span className="block text-sm font-bold tabular-nums" style={{ color: incoming ? 'var(--success)' : 'var(--ink)' }}>{incoming ? '+' : '-'}{r.amountUsdc} USDC</span>
                    {explorer && (
                      <a href={`${explorer}/tx/${r.txHash}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[11px] underline" style={{ color: 'var(--muted)' }}>
                        Receipt <ExternalLink size={10} />
                      </a>
                    )}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </Card>

      {faucet && <FaucetModal chainId={chainId} onClose={() => { setFaucet(false); reload() }} />}
    </div>
  )
}
