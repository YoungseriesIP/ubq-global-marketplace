import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { Btn, Card } from './ui'

interface Status { available: boolean; enabled: boolean; pending: boolean; masked: string | null; dailyCap: number }

/** Opt-in order emails. The address is confirmed with a code, stored encrypted, and removable any time. */
export function EmailAlerts() {
  const [status, setStatus] = useState<Status | null>(null)
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [step, setStep] = useState<'idle' | 'code'>('idle')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    api<Status>('/notify-email').then(setStatus).catch(() => undefined)
  }, [])
  useEffect(() => { load() }, [load])

  async function request() {
    setBusy(true); setError('')
    try {
      await api('/notify-email/request', { body: { email: email.trim() } })
      setStep('code')
      toast.success('We sent you a 6-digit code')
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  async function verify() {
    setBusy(true); setError('')
    try {
      await api('/notify-email/verify', { body: { code: code.trim() } })
      setStep('idle'); setCode(''); setEmail('')
      toast.success('Order emails are on')
      load()
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  async function turnOff() {
    setBusy(true); setError('')
    try {
      await api('/notify-email', { method: 'DELETE' })
      toast.success('Order emails are off and your address is deleted')
      load()
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  if (!status) return null
  const input = 'w-full min-h-[44px] rounded-xl border px-3 text-sm outline-none'
  const inputStyle = { background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--ink)' }

  return (
    <Card title="Email me about my orders">
      {!status.available ? (
        <p className="text-sm" style={{ color: 'var(--muted)' }}>Order emails are not available right now. The bell in the top bar still tells you everything.</p>
      ) : status.enabled ? (
        <div className="space-y-3">
          <p className="text-sm" style={{ color: 'var(--ink)' }}>
            Order emails go to <strong>{status.masked}</strong>. You get one when an order is paid, a dispute opens, money is released or refunded, or a review arrives (up to {status.dailyCap} a day).
          </p>
          <Btn kind="danger" small onClick={() => void turnOff()} disabled={busy}>Turn off and delete my email</Btn>
        </div>
      ) : step === 'code' || status.pending ? (
        <div className="space-y-3">
          <p className="text-sm" style={{ color: 'var(--muted)' }}>Type the 6-digit code we sent to {status.masked ?? 'your email'}.</p>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="123456"
            aria-label="6-digit code"
            className={input}
            style={inputStyle}
          />
          <div className="flex gap-2 flex-wrap">
            <Btn onClick={() => void verify()} disabled={busy || code.length !== 6}>Confirm</Btn>
            <Btn kind="ghost" onClick={() => { setStep('idle'); setCode(''); void turnOff() }} disabled={busy}>Use a different email</Btn>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm" style={{ color: 'var(--muted)' }}>
            Get a short email when something needs you, like a paid order or a dispute. We store your address encrypted, only if you turn this on, and every email has a stop link.
          </p>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            placeholder="you@example.com"
            aria-label="Email address"
            className={input}
            style={inputStyle}
          />
          <Btn onClick={() => void request()} disabled={busy || email.trim().length < 5}>Send me a code</Btn>
        </div>
      )}
      {error && <p className="text-sm mt-3" style={{ color: 'var(--danger)' }}>{error}</p>}
    </Card>
  )
}
