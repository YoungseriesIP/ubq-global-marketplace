// In-app notifications. Best effort: a failure here must never break an order, dispute or review.
import { Hono } from 'hono'
import { syncIncoming } from './funds'
import { marketplace } from './marketplaceChain'
import { exec, q } from '../db'
import { requireAuth, type AuthEnv } from '../auth'
import { emailNotification } from './notifyEmail'

export interface NotifyInput {
  address: string
  kind: string
  title: string
  body: string
  /** Dedupe key: the same (address, kind, ref) is only stored once. */
  ref?: string
}

export async function notify(n: NotifyInput): Promise<void> {
  try {
    const inserted = await q<{ id: string }>(
      `INSERT INTO notifications (address, kind, title, body, ref, created_at)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING id`,
      [n.address.toLowerCase(), n.kind, n.title.slice(0, 120), n.body.slice(0, 400), n.ref ?? null, Date.now()],
    )
    // Only a genuinely new notification is also emailed, so repeats never double-send.
    if (inserted.length > 0) await emailNotification(n.address, n.title.slice(0, 120), n.body.slice(0, 400), n.kind)
  } catch {
    // intentionally ignored
  }
}

export const notifications = new Hono<AuthEnv>()
notifications.use('*', requireAuth)

notifications.get('/', async (c) => {
  // Money that arrived since last time becomes bell items. Never allowed to slow or break this call.
  await Promise.race([syncIncoming(c.get('user').address, marketplace.chainId).catch(() => undefined), new Promise((r) => setTimeout(r, 4000))])
  const user = c.get('user')
  const items = await q<{ id: string; kind: string; title: string; body: string; created_at: number; read_at: number | null }>(
    'SELECT id, kind, title, body, created_at, read_at FROM notifications WHERE address = $1 ORDER BY created_at DESC LIMIT 25',
    [user.address],
  )
  const unread = items.filter((i) => i.read_at === null).length
  return c.json({
    unread,
    items: items.map((i) => ({ id: String(i.id), kind: i.kind, title: i.title, body: i.body, at: i.created_at, read: i.read_at !== null })),
  })
})

notifications.post('/read', async (c) => {
  const user = c.get('user')
  await exec('UPDATE notifications SET read_at = $2 WHERE address = $1 AND read_at IS NULL', [user.address, Date.now()])
  return c.json({ ok: true })
})
