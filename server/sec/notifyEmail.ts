// Opt-in email copies of in-app notifications.
// The address is stored encrypted, only after the owner confirms it with a code, and can be removed
// any time. Every email carries an unsubscribe link, and each person gets at most DAILY_CAP a day.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { exec, one } from '../db'
import { rateLimit, requireAuth, type AuthEnv } from '../auth'
import { audit } from './audit'
import { groupOfKind, loadPrefs } from './dashboard'
import { decryptSecret, encryptionConfigured, encryptSecret } from './crypto'
import { CODE_TTL_MS, MAX_ATTEMPTS, RESEND_GAP_MS, checkCode, codeHash, emailHash, makeCode, normalizeEmail } from './emailAuth'
import { devMode, mailerReady, sendMail } from './mailer'

export const DAILY_CAP = 10

// ── Pure helpers (unit tested) ─────────────────────────────────────────────

export function maskEmail(email: string): string {
  const [name = '', domain = ''] = email.split('@')
  return `${name.slice(0, 1)}***@${domain}`
}

export const dayKey = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

export function unsubscribeToken(address: string, secret: string): string {
  const sig = createHmac('sha256', secret).update(`unsubscribe:${address.toLowerCase()}`).digest('hex').slice(0, 32)
  return Buffer.from(`${address.toLowerCase()}.${sig}`).toString('base64url')
}

export function addressFromUnsubscribeToken(token: string, secret: string): string | null {
  let raw = ''
  try { raw = Buffer.from(token, 'base64url').toString('utf8') } catch { return null }
  const [address, sig] = raw.split('.')
  if (!address || !sig || !/^0x[0-9a-f]{40}$/.test(address)) return null
  const want = unsubscribeToken(address, secret)
  const a = Buffer.from(token), b = Buffer.from(want)
  return a.length === b.length && timingSafeEqual(a, b) ? address : null
}

const secret = (): string | null => {
  const k = process.env.APP_ENCRYPTION_KEY
  return k && /^[0-9a-f]{64}$/i.test(k) ? k : null
}
const siteUrl = (): string => (process.env.PUBLIC_SITE_URL ?? 'https://ubq-global-marketplace.vercel.app').replace(/\/$/, '')

interface Row {
  address: string
  email_enc: string
  email_hash: string
  verified: number
  enabled: number
  code_hash: string | null
  code_expires: number | null
  attempts: number
  last_code_at: number | null
}

export const emailAlertsAvailable = (): boolean => encryptionConfigured() && secret() !== null && mailerReady()

// ── Sending (called by notify) ─────────────────────────────────────────────

export async function emailNotification(address: string, title: string, body: string, kind = 'order'): Promise<void> {
  try {
    const key = secret()
    if (!key || !mailerReady()) return
    const row = await one<Row>('SELECT * FROM notification_emails WHERE address = $1 AND verified = 1 AND enabled = 1', [address.toLowerCase()])
    if (!row) return
    const prefs = await loadPrefs(address)
    if (prefs.emailGroups[groupOfKind(kind)] === false) return
    const day = dayKey(Date.now())
    const slot = await one<{ sends_count: number }>(
      `UPDATE notification_emails
         SET sends_day = $2, sends_count = CASE WHEN sends_day = $2 THEN sends_count + 1 ELSE 1 END
       WHERE address = $1 AND (sends_day IS DISTINCT FROM $2 OR sends_count < $3)
       RETURNING sends_count`,
      [address.toLowerCase(), day, DAILY_CAP],
    )
    if (!slot) return
    const to = decryptSecret(row.email_enc)
    const link = `${siteUrl()}/`
    const unsub = `${siteUrl()}/api/unsubscribe?t=${unsubscribeToken(address, key)}`
    await Promise.race([
      sendMail({
        to,
        subject: title,
        text: `${body}\n\nOpen the marketplace: ${link}\n\nYou get this because you turned on order emails. Stop them: ${unsub}\n`,
        html: `<div style="font-family:Arial,sans-serif;max-width:460px;margin:auto;padding:24px;color:#14233f">
          <h2 style="margin:0 0 12px">${escapeHtml(title)}</h2>
          <p style="margin:0 0 16px">${escapeHtml(body)}</p>
          <p style="margin:0 0 20px"><a href="${link}" style="background:#14233f;color:#fff;padding:10px 16px;border-radius:10px;text-decoration:none">Open the marketplace</a></p>
          <p style="color:#5a6b86;font-size:12px;margin:0">You get this because you turned on order emails. <a href="${unsub}">Stop these emails</a>.</p></div>`,
      }),
      new Promise<void>((_, rej) => setTimeout(() => rej(new Error('mail timeout')), 6000)),
    ])
  } catch {
    // Email is a courtesy copy. The in-app notification is already stored.
  }
}

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)

// ── Routes ─────────────────────────────────────────────────────────────────

export const notifyEmail = new Hono<AuthEnv>()
notifyEmail.use('*', requireAuth)

notifyEmail.get('/', async (c) => {
  const user = c.get('user')
  const row = await one<Row>('SELECT * FROM notification_emails WHERE address = $1', [user.address])
  let masked: string | null = null
  if (row) {
    try { masked = maskEmail(decryptSecret(row.email_enc)) } catch { masked = null }
  }
  return c.json({
    available: emailAlertsAvailable(),
    enabled: !!row && row.verified === 1 && row.enabled === 1,
    pending: !!row && row.verified === 0,
    masked,
    dailyCap: DAILY_CAP,
  })
})

notifyEmail.post('/request', rateLimit('notify-email-request', 6, 10 * 60_000), async (c) => {
  const user = c.get('user')
  const key = secret()
  if (!emailAlertsAvailable() || !key) return c.json({ error: 'Email alerts are not available right now.' }, 503)
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const email = normalizeEmail(body.email)
  if (!email) return c.json({ error: 'Enter a valid email address.' }, 400)
  const now = Date.now()
  const existing = await one<Row>('SELECT * FROM notification_emails WHERE address = $1', [user.address])
  if (existing?.last_code_at && now - existing.last_code_at < RESEND_GAP_MS) {
    return c.json({ error: 'Please wait a moment before asking for another code.' }, 429)
  }
  const code = makeCode()
  await exec(
    `INSERT INTO notification_emails (address, email_enc, email_hash, verified, enabled, code_hash, code_expires, attempts, last_code_at, created_at)
     VALUES ($1, $2, $3, 0, 0, $4, $5, 0, $6, $6)
     ON CONFLICT (address) DO UPDATE SET email_enc = EXCLUDED.email_enc, email_hash = EXCLUDED.email_hash,
       verified = 0, enabled = 0, code_hash = EXCLUDED.code_hash, code_expires = EXCLUDED.code_expires,
       attempts = 0, last_code_at = EXCLUDED.last_code_at`,
    [user.address, encryptSecret(email), emailHash(email, key), codeHash(code, email, key), now + CODE_TTL_MS, now],
  )
  try {
    if (devMode()) console.log(`[email-dev] ${email} ${code}`)
    else {
      await sendMail({
        to: email,
        subject: `${code} confirms your order emails`,
        text: `Your confirmation code is ${code}\n\nIt expires in 10 minutes. If you did not ask for it, ignore this email.\n`,
        html: `<div style="font-family:Arial,sans-serif;max-width:420px;margin:auto;padding:24px;color:#14233f">
          <h2 style="margin:0 0 12px">UBQ Global Marketplace</h2><p style="margin:0 0 8px">Your confirmation code is</p>
          <p style="font-size:32px;letter-spacing:6px;font-weight:700;margin:0 0 16px">${code}</p>
          <p style="color:#5a6b86;font-size:13px;margin:0">It expires in 10 minutes.</p></div>`,
      })
    }
  } catch {
    return c.json({ error: 'We could not send the email. Please try again.' }, 502)
  }
  return c.json({ ok: true })
})

notifyEmail.post('/verify', rateLimit('notify-email-verify', 20, 10 * 60_000), async (c) => {
  const user = c.get('user')
  const key = secret()
  if (!key) return c.json({ error: 'Email alerts are not available right now.' }, 503)
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
  const code = typeof body.code === 'string' ? body.code.trim() : ''
  if (!/^\d{6}$/.test(code)) return c.json({ error: 'Enter the 6-digit code.' }, 400)
  const row = await one<Row>('SELECT * FROM notification_emails WHERE address = $1 AND verified = 0', [user.address])
  if (!row || !row.code_hash || !row.code_expires) return c.json({ error: 'Ask for a new code first.' }, 400)
  const email = decryptSecret(row.email_enc)
  const result = checkCode({ code_hash: row.code_hash, expires_at: row.code_expires, attempts: row.attempts }, code, email, key, Date.now())
  if (result === 'expired') return c.json({ error: 'That code has expired. Ask for a new one.' }, 400)
  if (result === 'locked') return c.json({ error: 'Too many wrong tries. Ask for a new code.' }, 429)
  if (result === 'wrong') {
    await exec('UPDATE notification_emails SET attempts = attempts + 1 WHERE address = $1', [user.address])
    return c.json({ error: `That code is not right. ${Math.max(0, MAX_ATTEMPTS - row.attempts - 1)} tries left.` }, 400)
  }
  await exec('UPDATE notification_emails SET verified = 1, enabled = 1, code_hash = NULL, code_expires = NULL, attempts = 0 WHERE address = $1', [user.address])
  await audit({ actor: user.address, action: 'notify_email.enabled', target: user.address })
  return c.json({ ok: true, masked: maskEmail(email) })
})

notifyEmail.delete('/', async (c) => {
  const user = c.get('user')
  await exec('DELETE FROM notification_emails WHERE address = $1', [user.address])
  await audit({ actor: user.address, action: 'notify_email.removed', target: user.address })
  return c.json({ ok: true })
})

// Public, one tap from any email: switches the emails off. The link is signed, so it cannot be guessed.
export const unsubscribe = new Hono()
unsubscribe.get('/', async (c) => {
  const key = secret()
  const address = key ? addressFromUnsubscribeToken(c.req.query('t') ?? '', key) : null
  let message = 'This link is not valid.'
  if (address) {
    await exec('UPDATE notification_emails SET enabled = 0 WHERE address = $1', [address])
    message = 'Done. You will not get order emails any more. You can turn them back on in the Security page.'
  }
  return c.html(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Order emails</title>
    <body style="font-family:Arial,sans-serif;background:#f4f6fa;color:#14233f;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">
    <div style="background:#fff;padding:28px;border-radius:16px;max-width:380px;margin:16px;text-align:center">
    <h2 style="margin:0 0 10px">UBQ Global Marketplace</h2><p style="margin:0 0 16px">${message}</p><a href="/" style="color:#14233f">Back to the marketplace</a></div></body>`)
})
