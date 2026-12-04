// Personal dashboard: a summary of the signed-in user's buying and selling, plus saved preferences.
import { Hono } from 'hono'
import { exec, one, q } from '../db'
import { requireAuth, type AuthEnv } from '../auth'

// ── Preferences (pure validation, unit tested) ─────────────────────────────

export const EMAIL_GROUPS = ['orders', 'disputes', 'refunds', 'reviews'] as const
export type EmailGroup = (typeof EMAIL_GROUPS)[number]

export interface Prefs {
  currency: string | null
  country: string | null
  category: string | null
  emailGroups: Record<EmailGroup, boolean>
}

export const DEFAULT_PREFS: Prefs = {
  currency: null,
  country: null,
  category: null,
  emailGroups: { orders: true, disputes: true, refunds: true, reviews: true },
}

const CATEGORIES = ['Electronics', 'Fashion', 'Art', 'Books', 'Collectibles', 'Home', 'Sports', 'Other']

/** Which email group a notification belongs to. Unknown kinds count as "orders". */
export function groupOfKind(kind: string): EmailGroup {
  if (kind.startsWith('dispute')) return 'disputes'
  if (kind === 'refund_ready' || kind === 'order_refunded') return 'refunds'
  if (kind === 'review_received') return 'reviews'
  return 'orders'
}

/** Accepts only known fields with safe values. Anything else is dropped. */
export function cleanPrefs(input: unknown): Prefs {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const pick = (v: unknown, ok: (s: string) => boolean): string | null => (typeof v === 'string' && ok(v) ? v : null)
  const groups = (o.emailGroups && typeof o.emailGroups === 'object' ? o.emailGroups : {}) as Record<string, unknown>
  return {
    currency: pick(o.currency, (s) => /^[A-Z]{3}$/.test(s)),
    country: pick(o.country, (s) => /^[A-Z]{2}$/.test(s)),
    category: pick(o.category, (s) => CATEGORIES.includes(s)),
    emailGroups: Object.fromEntries(EMAIL_GROUPS.map((g) => [g, groups[g] !== false])) as Record<EmailGroup, boolean>,
  }
}

export async function loadPrefs(address: string): Promise<Prefs> {
  const row = await one<{ prefs: string }>('SELECT prefs FROM user_prefs WHERE address = $1', [address.toLowerCase()])
  if (!row) return DEFAULT_PREFS
  try { return cleanPrefs(JSON.parse(row.prefs)) } catch { return DEFAULT_PREFS }
}

// ── Routes ─────────────────────────────────────────────────────────────────

export const dashboard = new Hono<AuthEnv>()
dashboard.use('*', requireAuth)

dashboard.get('/prefs', async (c) => c.json(await loadPrefs(c.get('user').address)))

dashboard.put('/prefs', async (c) => {
  const user = c.get('user')
  const body = await c.req.json().catch(() => null)
  if (!body || JSON.stringify(body).length > 2000) return c.json({ error: 'Those settings could not be saved.' }, 400)
  const prefs = cleanPrefs(body)
  await exec(
    `INSERT INTO user_prefs (address, prefs, updated_at) VALUES ($1, $2, $3)
     ON CONFLICT (address) DO UPDATE SET prefs = EXCLUDED.prefs, updated_at = EXCLUDED.updated_at`,
    [user.address, JSON.stringify(prefs), Date.now()],
  )
  return c.json(prefs)
})

interface Agg { role: string; status: string; n: number; total: string | null }

dashboard.get('/dashboard', async (c) => {
  const user = c.get('user')
  const rows = await q<Agg>(
    `SELECT CASE WHEN buyer = $1 THEN 'buyer' ELSE 'seller' END AS role, status, COUNT(*)::int AS n, SUM(amount_usdc::numeric)::text AS total
     FROM orders WHERE buyer = $1 OR seller = $1 GROUP BY 1, 2`,
    [user.address],
  )
  const sum = (role: string, statuses: string[]) => rows.filter((r) => r.role === role && statuses.includes(r.status)).reduce((a, r) => a + Number(r.total ?? 0), 0)
  const count = (role: string, statuses: string[]) => rows.filter((r) => r.role === role && statuses.includes(r.status)).reduce((a, r) => a + r.n, 0)
  const open = ['escrowed', 'disputed', 'unverified', 'escrow_pending']
  const listings = await q<{ status: string; n: number }>('SELECT status, COUNT(*)::int AS n FROM listings WHERE seller = $1 GROUP BY status', [user.address])
  const lc = (s: string) => listings.find((l) => l.status === s)?.n ?? 0
  return c.json({
    buying: { open: count('buyer', ['escrowed', 'disputed', 'unverified']), completed: count('buyer', ['verified']), spentUsdc: sum('buyer', ['verified']).toFixed(2), refundedUsdc: sum('buyer', ['refunded']).toFixed(2) },
    selling: { open: count('seller', ['escrowed', 'disputed', 'unverified']), completed: count('seller', ['verified']), earnedUsdc: sum('seller', ['verified']).toFixed(2) },
    disputes: count('buyer', ['disputed']) + count('seller', ['disputed']),
    listings: { active: lc('active'), review: lc('review'), reserved: lc('reserved'), sold: lc('sold') },
    waitingForPayment: count('buyer', ['escrow_pending', 'pending_payment']),
    openStatuses: open,
  })
})

