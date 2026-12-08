// Quietly renews the short-lived wallet token (about an hour) for people who signed in with an emailed code.
// It only works for the signed-in person's own account, and every payment still needs their PIN.
import { Hono } from 'hono'
import { requireAuth, rateLimit, type AuthEnv } from '../auth'
import { circleClient } from '../wallet'
import { circleUserId } from './emailAuth'
import { storedSignInEmail } from './signinEmail'
import { recordEvent } from './risk'

export const circleRefresh = new Hono<AuthEnv>()
circleRefresh.use('*', requireAuth)

circleRefresh.post('/refresh', rateLimit('circle-refresh', 20, 3_600_000), async (c) => {
  const user = c.get('user')
  const key = process.env.APP_ENCRYPTION_KEY ?? ''
  const email = user.login_kind === 'email' ? storedSignInEmail(user.sign_in_email_enc) : null
  if (user.method !== 'circle' || !email || !key) {
    // Google sign-ins and older sessions must go through the sign-in screen again.
    return c.json({ error: 'Please sign in again to continue.', reauth: true }, 409)
  }
  if (!circleClient) return c.json({ error: 'The wallet service is not available right now.' }, 503)
  try {
    const userId = circleUserId(email, key)
    await circleClient.createUser({ userId }).catch(() => undefined) // already exists for anyone who has signed in before
    const t = await circleClient.createUserToken({ userId })
    if (!t.data?.userToken || !t.data.encryptionKey) throw new Error('missing token')
    await recordEvent({ address: user.address, kind: 'wallet_token_refreshed', severity: 'info', details: {} })
    return c.json({ userToken: t.data.userToken, encryptionKey: t.data.encryptionKey })
  } catch {
    return c.json({ error: 'The wallet service is busy. Please try again.' }, 502)
  }
})
