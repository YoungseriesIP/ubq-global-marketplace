// Money in and out of a user's wallet, read from the public Arc explorer.
// We never hold these funds. This only reads the public record and labels it.
import { Hono } from 'hono'
import { formatUnits } from 'viem'
import { one, exec, q } from '../db'
import { requireAuth, rateLimit, type AuthEnv } from '../auth'
import { getUsdc, requireChain } from '../../src/onchain-facts'
import { marketplace } from './marketplaceChain'
import { notify } from './notify'

export interface Transfer {
  id: string
  txHash: string
  at: number
  direction: 'in' | 'out' | 'self'
  counterparty: string
  amountUsdc: string
  method: string | null
  small: boolean
}

// Transfers under this are shown but flagged. Tiny "dust" transfers are a common way to plant look-alike addresses.
export const DUST_USDC = 0.01

interface RawItem {
  from?: { hash?: string }
  to?: { hash?: string }
  total?: { value?: string; decimals?: string | null }
  token?: { address_hash?: string; address?: string; decimals?: string | null }
  timestamp?: string
  transaction_hash?: string
  tx_hash?: string
  log_index?: number | string
  method?: string | null
}

export function formatAmount(units: bigint, decimals: number): string {
  const s = formatUnits(units, decimals)
  const [whole, frac = ''] = s.split('.')
  return `${whole}.${frac.padEnd(2, '0')}`
}

/** Turns explorer rows into our own simple shape. Pure, so it can be tested without the network. */
export function normalizeTransfers(items: unknown[], me: string, usdc: string): Transfer[] {
  const mine = me.toLowerCase()
  const out: Transfer[] = []
  for (const raw of items) {
    if (typeof raw !== 'object' || raw === null) continue
    const it = raw as RawItem
    const from = it.from?.hash?.toLowerCase()
    const to = it.to?.hash?.toLowerCase()
    const token = (it.token?.address_hash ?? it.token?.address ?? '').toLowerCase()
    const txHash = (it.transaction_hash ?? it.tx_hash ?? '').toLowerCase()
    if (!from || !to || token !== usdc.toLowerCase() || !txHash || !it.timestamp) continue
    if (from !== mine && to !== mine) continue
    const decimals = Number(it.total?.decimals ?? it.token?.decimals ?? 6)
    let units: bigint
    try { units = BigInt(it.total?.value ?? '0') } catch { continue }
    if (units <= 0n) continue
    const direction: Transfer['direction'] = from === to ? 'self' : to === mine ? 'in' : 'out'
    out.push({
      id: `${txHash}:${it.log_index ?? 0}`,
      txHash,
      at: Date.parse(it.timestamp),
      direction,
      counterparty: direction === 'in' ? from : to,
      amountUsdc: formatAmount(units, decimals),
      method: it.method ?? null,
      small: Number(formatUnits(units, decimals)) < DUST_USDC,
    })
  }
  return out.sort((a, b) => b.at - a.at)
}

const cache = new Map<string, { at: number; rows: Transfer[] }>()

export async function fetchTransfers(address: string, chainId: number): Promise<Transfer[] | null> {
  const key = address.toLowerCase()
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < 15_000) return hit.rows
  const base = requireChain(chainId).explorerBase
  const usdc = getUsdc(chainId)?.address
  if (!usdc) return null
  const items: unknown[] = []
  try {
    let next: Record<string, string> | null = null
    for (let page = 0; page < 2; page += 1) {
      const qs: string = next ? `&${new URLSearchParams(next).toString()}` : ''
      const res = await fetch(`${base}/api/v2/addresses/${address}/token-transfers?type=ERC-20${qs}`, { signal: AbortSignal.timeout(6000) })
      if (!res.ok) return hit?.rows ?? null
      const body = (await res.json()) as { items?: unknown[]; next_page_params?: Record<string, string> | null }
      items.push(...(body.items ?? []))
      next = body.next_page_params ?? null
      if (!next) break
    }
  } catch {
    return hit?.rows ?? null
  }
  const rows = normalizeTransfers(items, address, usdc)
  cache.set(key, { at: Date.now(), rows })
  if (cache.size > 500) cache.clear()
  return rows
}

interface Labelled extends Transfer { label: string; kind: 'marketplace' | 'user' | 'external' }

async function withLabels(rows: Transfer[]): Promise<Labelled[]> {
  const market = marketplace.address?.toLowerCase() ?? null
  const others = [...new Set(rows.map((r) => r.counterparty).filter((a) => a !== market))]
  const names = others.length
    ? await q<{ address: string; shop_name: string }>("SELECT address, shop_name FROM users WHERE address = ANY($1) AND is_demo = 0 AND shop_name <> ''", [others])
    : []
  const byAddr = new Map(names.map((n) => [n.address, n.shop_name]))
  return rows.map((r) => {
    if (market && r.counterparty === market) return { ...r, label: 'Marketplace escrow', kind: 'marketplace' as const }
    const shop = byAddr.get(r.counterparty)
    if (shop) return { ...r, label: shop, kind: 'user' as const }
    return { ...r, label: `${r.counterparty.slice(0, 6)}…${r.counterparty.slice(-4)}`, kind: 'external' as const }
  })
}

export const funds = new Hono<AuthEnv>()
funds.use('*', requireAuth)

funds.get('/history', rateLimit('funds-history', 40, 60_000), async (c) => {
  const user = c.get('user')
  const chainId = marketplace.chainId
  const rows = await fetchTransfers(user.address, chainId)
  if (rows === null) return c.json({ transfers: [], unavailable: true, explorer: requireChain(chainId).explorerBase })
  return c.json({ transfers: (await withLabels(rows.slice(0, 100))), unavailable: false, explorer: requireChain(chainId).explorerBase })
})

/** Incoming transfers worth an alert: newer than the last check, not dust, and not the user's own marketplace withdrawal. */
export function pickFreshIncoming(rows: Transfer[], since: number, market: string | null): Transfer[] {
  return rows.filter((r) => r.direction === 'in' && r.at > since && !r.small && r.counterparty !== market)
}

/**
 * Tells a user when money arrives. No timer is needed: this runs when they open the app (the bell),
 * at most once every two minutes. Their first check only sets a starting point, so old history never floods the bell.
 */
export async function syncIncoming(address: string, chainId: number): Promise<void> {
  const state = await one<{ last_sync: number; last_seen_at: number }>('SELECT last_sync, last_seen_at FROM wallet_sync WHERE address = $1', [address])
  const now = Date.now()
  if (state && now - Number(state.last_sync) < 120_000) return
  const rows = await fetchTransfers(address, chainId)
  if (rows === null) return
  if (!state) {
    await exec('INSERT INTO wallet_sync (address, last_sync, last_seen_at) VALUES ($1, $2, $2) ON CONFLICT (address) DO NOTHING', [address, now])
    return
  }
  const market = marketplace.address?.toLowerCase() ?? null
  const since = Number(state.last_seen_at)
  const fresh = pickFreshIncoming(rows, since, market)
  const labelled = fresh.length ? await withLabels(fresh) : []
  for (const r of labelled.slice(0, 10)) {
    await notify({
      address,
      kind: 'funds_received',
      title: `You received ${r.amountUsdc} USDC`,
      body: `From ${r.label}. Open your wallet to see it.`,
      ref: `tx:${r.id}`,
    })
  }
  const newest = rows.reduce((m, r) => Math.max(m, r.at), since)
  await exec('UPDATE wallet_sync SET last_sync = $2, last_seen_at = $3 WHERE address = $1', [address, now, newest])
}

