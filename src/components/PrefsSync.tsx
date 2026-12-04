import { useEffect, useRef } from 'react'
import { useAuth } from '@/auth/AuthContext'
import { api } from '@/lib/api'
import { useCurrency } from '@/lib/currency'
import type { Prefs } from '@/pages/Dashboard'

/** Applies a signed-in user's saved preferences once per sign-in. Renders nothing. */
export function PrefsSync({ onApply }: { onApply: (p: Prefs) => void }) {
  const { user } = useAuth()
  const { setCurrency } = useCurrency()
  const done = useRef<string | null>(null)

  useEffect(() => {
    if (!user) { done.current = null; return }
    if (done.current === user.address) return
    done.current = user.address
    api<Prefs>('/me/prefs')
      .then((p) => { if (p.currency) setCurrency(p.currency); onApply(p) })
      .catch(() => undefined)
  }, [user, setCurrency, onApply])

  return null
}
