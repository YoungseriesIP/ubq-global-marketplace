import { useEffect, useState } from 'react'
import { Loader, Wallet } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/auth/AuthContext'
import { useWalletActions } from '@/auth/payments'
import { api } from '@/lib/api'

/** Money the contract owes you (sales and refunds), ready to withdraw to your wallet. */
export function EarningsCard({ chainId, reloadKey }: { chainId: number; reloadKey: number }) {
  const { user } = useAuth()
  const { callMarketplace } = useWalletActions(chainId)
  const [amount, setAmount] = useState('0')
  const [tick, setTick] = useState(0)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!user) return
    let cancelled = false
    api<{ claimableUsdc: string }>('/chain/claimable')
      .then((r) => { if (!cancelled) setAmount(r.claimableUsdc) })
      .catch(() => { /* the card stays hidden */ })
    return () => { cancelled = true }
  }, [user, tick, reloadKey])

  if (!user || Number(amount) <= 0) return null

  async function withdraw() {
    if (!user) return
    setBusy(true)
    try {
      await callMarketplace({ fn: 'claim', args: [user.address] })
      toast.success(`${amount} USDC is now in your wallet.`)
      setTick((t) => t + 1)
    } catch (e) {
      const msg = ((e as { message?: string })?.message ?? '').toLowerCase()
      toast.error(msg.includes('rejected') || msg.includes('denied') ? 'Cancelled.' : 'The withdrawal did not go through. Nothing was changed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-2xl border p-4 flex items-center gap-3" style={{ background: 'rgba(26,128,71,0.08)', borderColor: 'rgba(26,128,71,0.25)' }}>
      <Wallet size={20} style={{ color: 'var(--success)' }} />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-bold" style={{ color: 'var(--ink)' }}>{amount} USDC ready to withdraw</p>
        <p className="text-xs" style={{ color: 'var(--muted)' }}>Held by the marketplace contract for you. Withdrawing sends it to your wallet.</p>
      </div>
      <button
        onClick={() => void withdraw()}
        disabled={busy}
        className="min-h-[40px] px-4 rounded-xl text-sm font-bold active:scale-95 disabled:opacity-60 flex items-center gap-1.5"
        style={{ background: 'var(--accent)', color: '#fff' }}
      >
        {busy && <Loader size={13} className="animate-spin" />} Withdraw
      </button>
    </div>
  )
}
