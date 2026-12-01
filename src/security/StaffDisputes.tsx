import { useState } from 'react'
import { toast } from 'sonner'
import { useAuth } from '@/auth/AuthContext'
import { useWalletActions } from '@/auth/payments'
import { api, ApiError } from '@/lib/api'
import { Btn, Card, Field } from './ui'
import { useStaffData } from './useStaffData'

interface Dispute {
  orderId: string; title: string; amountUsdc: string; buyer: string; seller: string
  status: string; chainStatus: string | null; notes: number; ruling: string | null; createdAt: number
}
interface Detail {
  order: { id: string; title: string; amountUsdc: string; buyer: string; seller: string; status: string }
  notes: Array<{ role: 'buyer' | 'seller'; body: string; at: number }>
  ruling: { outcome: string; reason: string; confirmed_at: number | null } | null
  adminWallet: string | null
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

/** Disputes: read both sides, write the reasoning, and have the contract admin wallet sign the ruling. */
export function DisputesTab({ onLocked }: { onLocked: () => void }) {
  const { user, config } = useAuth()
  const { callMarketplace } = useWalletActions(config?.chainId ?? 5042002)
  const list = useStaffData<{ adminWallet: string | null; disputes: Dispute[] }>('/staff/disputes', onLocked)
  const [openId, setOpenId] = useState<string | null>(null)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [outcome, setOutcome] = useState<'seller' | 'buyer'>('buyer')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  const admin = list.data?.adminWallet ?? null
  const isAdminWallet = !!user && !!admin && user.address.toLowerCase() === admin.toLowerCase()

  async function open(id: string) {
    setOpenId(id)
    setDetail(null)
    setReason('')
    try { setDetail(await api<Detail>(`/staff/disputes/${id}`)) } catch (e) {
      if (e instanceof ApiError && e.status === 401) onLocked()
    }
  }

  async function rule() {
    if (!openId) return
    setBusy(true)
    try {
      const prep = await api<{ call: { fn: 'resolveDispute'; args: [string, string, string] } }>(`/staff/disputes/${openId}/prepare`, { body: { outcome, reason } })
      await callMarketplace(prep.call)
      const conf = await api<{ confirmed: boolean }>(`/staff/disputes/${openId}/confirm`, { body: {} })
      toast[conf.confirmed ? 'success' : 'message'](conf.confirmed ? 'Ruling recorded onchain and confirmed.' : 'Ruling sent. Check again in a moment.')
      setOpenId(null)
      list.reload()
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onLocked()
      else toast.error(e instanceof ApiError ? e.message : 'The ruling was not sent. Nothing was changed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <Card title="Disputes">
        <p className="text-sm mb-3" style={{ color: 'var(--muted)' }}>
          Only the contract admin wallet ({admin ? short(admin) : 'unknown'}) can sign a ruling. {isAdminWallet ? 'You are signed in with it.' : 'You are signed in with a different wallet, so you can read and prepare a ruling but not send it.'}
        </p>
        {!list.data ? <p className="text-sm" style={{ color: 'var(--muted)' }}>Loading…</p> : list.data.disputes.length === 0 ? (
          <p className="text-sm" style={{ color: 'var(--muted)' }}>No open disputes.</p>
        ) : (
          <ul className="space-y-2">
            {list.data.disputes.map((d) => (
              <li key={d.orderId} className="rounded-xl p-3 flex items-center gap-3" style={{ background: 'var(--surface-muted)' }}>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold truncate" style={{ color: 'var(--ink)' }}>{d.title}</p>
                  <p className="text-xs" style={{ color: 'var(--subtle)' }}>{d.amountUsdc} USDC · {d.notes} notes · {d.status === 'disputed' ? 'waiting for a ruling' : `ruled for the ${d.ruling ?? 'unknown'}`}</p>
                </div>
                <Btn small kind="ghost" onClick={() => void open(d.orderId)}>{d.status === 'disputed' ? 'Review' : 'View'}</Btn>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {openId && (
        <Card title="Order evidence" right={<Btn small kind="ghost" onClick={() => setOpenId(null)}>Close</Btn>}>
          {!detail ? <p className="text-sm" style={{ color: 'var(--muted)' }}>Loading…</p> : (
            <div className="space-y-3">
              <p className="text-sm" style={{ color: 'var(--ink)' }}>
                {detail.order.title} · {detail.order.amountUsdc} USDC<br />
                <span className="text-xs" style={{ color: 'var(--subtle)' }}>Buyer {short(detail.order.buyer)} · Seller {short(detail.order.seller)}</span>
              </p>
              <ul className="space-y-2">
                {detail.notes.length === 0 && <li className="text-sm" style={{ color: 'var(--muted)' }}>Nobody has added notes.</li>}
                {detail.notes.map((n, i) => (
                  <li key={i} className="rounded-xl px-3 py-2 text-sm" style={{ background: 'var(--surface-muted)', color: 'var(--ink)' }}>
                    <p className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--subtle)' }}>{n.role} · {new Date(n.at).toLocaleDateString()}</p>
                    {n.body}
                  </li>
                ))}
              </ul>
              {detail.ruling?.confirmed_at ? (
                <p className="text-sm" style={{ color: 'var(--success)' }}>Ruled for the {detail.ruling.outcome}: {detail.ruling.reason}</p>
              ) : detail.order.status === 'disputed' ? (
                <div className="space-y-3">
                  <div className="flex gap-2">
                    <Btn small kind={outcome === 'buyer' ? 'primary' : 'ghost'} onClick={() => setOutcome('buyer')}>Refund the buyer</Btn>
                    <Btn small kind={outcome === 'seller' ? 'primary' : 'ghost'} onClick={() => setOutcome('seller')}>Pay the seller</Btn>
                  </div>
                  <Field value={reason} onChange={setReason} multiline placeholder="Write the reasoning. Both sides will read it, and its fingerprint is recorded onchain." />
                  <Btn onClick={() => void rule()} disabled={busy || reason.trim().length < 20 || !isAdminWallet}>
                    {busy ? 'Working…' : 'Record ruling onchain'}
                  </Btn>
                  {!isAdminWallet && <p className="text-xs" style={{ color: 'var(--danger)' }}>Sign in with the admin wallet to send it. The contract rejects anyone else.</p>}
                </div>
              ) : null}
            </div>
          )}
        </Card>
      )}
    </div>
  )
}
