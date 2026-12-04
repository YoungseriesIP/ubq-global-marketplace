import type { AppUser } from '@/lib/api'

/** Plain-language line about how this account signs in, including the sign-in email when we have it. */
export function signInSummary(user: Pick<AppUser, 'email' | 'loginKind'>): { label: string; value: string | null; hint: string | null } {
  if (user.email) return { label: 'Signed in with email', value: user.email, hint: null }
  if (user.loginKind === 'google') {
    return { label: 'Signed in with Google', value: null, hint: 'Your Google email is held by Google, so it is not shown here.' }
  }
  if (user.loginKind === 'wallet') {
    return { label: 'Signed in with your own wallet', value: null, hint: 'There is no email on this account. You can add one for order alerts in Security.' }
  }
  return { label: 'Signed in with email', value: null, hint: 'Your email will show here after your next sign-in.' }
}

export function SignInInfo({ user, compact = false }: { user: Pick<AppUser, 'email' | 'loginKind'>; compact?: boolean }) {
  const s = signInSummary(user)
  return (
    <div data-testid="signin-info">
      <p className={compact ? 'text-xs mb-1' : 'text-sm font-semibold mb-1'} style={{ color: 'var(--muted)' }}>{s.label}</p>
      {s.value && (
        <p className={compact ? 'text-sm font-semibold break-all' : 'text-base font-bold break-all'} style={{ color: 'var(--ink)' }}>{s.value}</p>
      )}
      {s.hint && <p className="text-xs" style={{ color: 'var(--subtle)' }}>{s.hint}</p>}
    </div>
  )
}
