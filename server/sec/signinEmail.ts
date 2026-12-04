// The email a person signs in with, shown back to them in their account.
// It is stored encrypted, only after our own server has checked their code,
// and it is never returned to anyone except the account owner.
import { createHmac } from 'node:crypto'
import { exec } from '../db'
import { decryptSecret, encryptSecret, safeEqual } from './crypto'

const TICKET_TTL_MS = 10 * 60_000

function key(): string {
  return process.env.APP_ENCRYPTION_KEY ?? ''
}

function sign(body: string): string {
  return createHmac('sha256', key()).update(`ubq-signin-email:${body}`).digest('base64url')
}

/** A short-lived proof, issued only after a correct email code, that this email was verified. */
export function makeEmailTicket(email: string, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ e: encryptSecret(email), x: now + TICKET_TTL_MS })).toString('base64url')
  return `${body}.${sign(body)}`
}

/** Returns the verified email, or null if the ticket is forged, altered or expired. */
export function readEmailTicket(ticket: unknown, now = Date.now()): string | null {
  if (typeof ticket !== 'string' || ticket.length > 2000 || !key()) return null
  const [body, mac, extra] = ticket.split('.')
  if (!body || !mac || extra !== undefined || !safeEqual(mac, sign(body))) return null
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { e?: unknown; x?: unknown }
    if (typeof parsed.e !== 'string' || typeof parsed.x !== 'number' || parsed.x < now) return null
    return decryptSecret(parsed.e)
  } catch {
    return null
  }
}

/** Decrypts a stored sign-in email for its owner. Returns null if there is none or it cannot be read. */
export function storedSignInEmail(enc: string | null | undefined): string | null {
  if (!enc) return null
  try {
    return decryptSecret(enc)
  } catch {
    return null
  }
}

/**
 * Records how this account signs in. A valid ticket means they signed in with an emailed code.
 * `via` is only a display hint for Google sign-ins, where Circle and Google hold the email.
 */
export async function recordSignIn(address: string, ticket: unknown, via: unknown): Promise<void> {
  const email = readEmailTicket(ticket)
  if (email) {
    await exec("UPDATE users SET sign_in_email_enc = $2, login_kind = 'email' WHERE address = $1", [address, encryptSecret(email)])
  } else if (via === 'google') {
    await exec("UPDATE users SET login_kind = 'google' WHERE address = $1 AND (login_kind IS NULL OR login_kind = 'google')", [address])
  }
}
