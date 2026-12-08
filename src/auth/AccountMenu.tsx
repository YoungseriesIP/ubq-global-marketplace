import { SignInInfo } from '@/components/SignInInfo'
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Copy, Droplets, LayoutDashboard, LogOut, ShieldCheck, ShieldAlert, Store, Wallet } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from './AuthContext'
import { useUsdcBalance } from './payments'
import { useCurrency } from '@/lib/currency'
import { api } from '@/lib/api'
import { FaucetModal } from '@/components/FaucetModal'
import { requireChain } from '@/onchain-facts'

interface AccountMenuProps {
  chainId: number
  onOpenShop: () => void
  onOpenDashboard: () => void
  onOpenWallet: () => void
  onOpenSecurity: () => void
  onOpenStaff: () => void
}

export function AccountMenu({ chainId, onOpenShop, onOpenDashboard, onOpenWallet, onOpenSecurity, onOpenStaff }: AccountMenuProps) {
  const { user, signOut, needsReauth, openSignIn } = useAuth()
  const { balance } = useUsdcBalance(chainId)
  const { localText } = useCurrency()
  const [open, setOpen] = useState(false)
  const [isStaff, setIsStaff] = useState(false)
  const [faucetOpen, setFaucetOpen] = useState(false)
  const isTestnet = requireChain(chainId).isTestnet
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!user) return
    let live = true
    api<{ roles: string[] }>('/staff/me')
      .then((m) => { if (live) setIsStaff(m.roles.length > 0) })
      .catch(() => { if (live) setIsStaff(false) })
    return () => { live = false }
  }, [user])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  if (!user) return null

  const label = user.shopName || user.displayName || `${user.address.slice(0, 6)}…${user.address.slice(-4)}`
  const initial = (label[0] ?? '?').toUpperCase()
  const local = balance !== null ? localText(balance) : null

  function copyAddress() {
    void navigator.clipboard.writeText(user?.address ?? '').then(() => toast.success('Wallet address copied'))
  }

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex items-center gap-2 min-h-[44px] pl-1.5 pr-3 rounded-full border transition-all active:scale-[0.98]"
        style={{ background: 'var(--surface-strong)', borderColor: 'var(--border)', color: 'var(--ink)' }}
      >
        <span
          className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold"
          style={{ background: 'var(--accent)', color: '#fff' }}
        >
          {initial}
        </span>
        <span className="hidden sm:block text-sm font-semibold max-w-[110px] truncate">{label}</span>
        <ChevronDown size={14} style={{ color: 'var(--muted)' }} />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full mt-2 w-72 rounded-2xl overflow-hidden shadow-xl border z-50"
          style={{ background: 'var(--surface-strong)', borderColor: 'var(--border)' }}
        >
          <div className="p-4 border-b" style={{ borderColor: 'var(--border)' }}>
            <p className="text-xs font-semibold uppercase tracking-widest" style={{ color: 'var(--subtle)' }}>Balance</p>
            <p className="display font-bold text-2xl tabular-nums mt-1" style={{ color: 'var(--ink)' }}>
              {balance !== null ? `${Number(balance).toFixed(2)} USDC` : '—'}
            </p>
            {local && <p className="text-xs tabular-nums" style={{ color: 'var(--muted)' }}>about {local}</p>}
            {needsReauth && (
              <button
                onClick={() => { setOpen(false); openSignIn() }}
                className="mt-2 text-xs font-semibold"
                style={{ color: 'var(--accent-hover)' }}
              >
                Verify again to see your balance and pay
              </button>
            )}
          </div>

          <div className="p-3 border-b" style={{ borderColor: 'var(--border)' }}>
            <SignInInfo user={user} compact />
          </div>

          <div className="p-3 border-b" style={{ borderColor: 'var(--border)' }}>
            <p className="text-xs mb-1.5 flex items-center gap-1.5" style={{ color: 'var(--muted)' }}>
              <Wallet size={12} /> Your wallet address
            </p>
            <button
              onClick={copyAddress}
              className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-mono"
              style={{ background: 'var(--surface-muted)', color: 'var(--ink-2)' }}
            >
              <span className="truncate">{user.address}</span>
              <Copy size={12} className="shrink-0" />
            </button>
            {isTestnet && (
              <button
                onClick={() => { setOpen(false); setFaucetOpen(true) }}
                className="mt-2 w-full min-h-[40px] rounded-lg text-xs font-bold flex items-center justify-center gap-1.5"
                style={{ background: 'var(--accent)', color: '#ffffff' }}
              >
                <Droplets size={13} /> Get free test USDC
              </button>
            )}
          </div>

          <button
            role="menuitem"
            onClick={() => { setOpen(false); onOpenWallet() }}
            className="w-full flex items-center gap-2.5 px-4 py-3 text-sm font-semibold text-left transition-opacity hover:opacity-80"
            style={{ color: 'var(--ink)' }}
          >
            <Wallet size={15} /> My wallet
          </button>
          <button
            role="menuitem"
            onClick={() => { setOpen(false); onOpenDashboard() }}
            className="w-full flex items-center gap-2.5 px-4 py-3 text-sm font-semibold text-left transition-opacity hover:opacity-80"
            style={{ color: 'var(--ink)' }}
          >
            <LayoutDashboard size={15} /> My dashboard
          </button>
          <button
            role="menuitem"
            onClick={() => { setOpen(false); onOpenShop() }}
            className="w-full flex items-center gap-2.5 px-4 py-3 text-sm font-semibold text-left transition-opacity hover:opacity-80"
            style={{ color: 'var(--ink)' }}
          >
            <Store size={15} /> My shop
          </button>
          <button
            role="menuitem"
            onClick={() => { setOpen(false); onOpenSecurity() }}
            className="w-full flex items-center gap-2.5 px-4 py-3 text-sm font-semibold text-left transition-opacity hover:opacity-80"
            style={{ color: 'var(--ink)' }}
          >
            <ShieldCheck size={15} /> Security
          </button>
          {isStaff && (
            <button
              role="menuitem"
              onClick={() => { setOpen(false); onOpenStaff() }}
              className="w-full flex items-center gap-2.5 px-4 py-3 text-sm font-semibold text-left transition-opacity hover:opacity-80"
              style={{ color: 'var(--ink)' }}
            >
              <ShieldAlert size={15} /> Staff console
            </button>
          )}
          <button
            role="menuitem"
            onClick={() => { setOpen(false); void signOut() }}
            className="w-full flex items-center gap-2.5 px-4 py-3 text-sm font-semibold text-left transition-opacity hover:opacity-80 border-t"
            style={{ color: 'var(--danger)', borderColor: 'var(--border)' }}
          >
            <LogOut size={15} /> Sign out
          </button>
        </div>
      )}
      {faucetOpen && <FaucetModal chainId={chainId} onClose={() => setFaucetOpen(false)} />}
    </div>
  )
}
