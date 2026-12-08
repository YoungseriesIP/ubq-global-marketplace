// Postgres store (Neon) for accounts, shops, listings, orders, sessions and rate limits.
// Uses Neon's HTTP driver, so it works the same in a long-running server and in serverless functions.
// Timestamps are milliseconds since the epoch, stored as DOUBLE PRECISION (exact up to 2^53).

import { neon } from '@neondatabase/serverless'
import { SEC_SCHEMA } from './sec/schema'

type Sql = ReturnType<typeof neon>
let sqlClient: Sql | null = null

function client(): Sql {
  if (sqlClient) return sqlClient
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is not set')
  sqlClient = neon(url)
  return sqlClient
}

const SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    address          TEXT PRIMARY KEY,
    method           TEXT NOT NULL,
    email            TEXT,
    circle_wallet_id TEXT,
    display_name     TEXT NOT NULL DEFAULT '',
    shop_name        TEXT NOT NULL DEFAULT '',
    shop_bio         TEXT NOT NULL DEFAULT '',
    country_code     TEXT,
    is_demo          INTEGER NOT NULL DEFAULT 0,
    created_at       DOUBLE PRECISION NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    address    TEXT NOT NULL REFERENCES users(address) ON DELETE CASCADE,
    expires_at DOUBLE PRECISION NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_sessions_address ON sessions(address)',
  `CREATE TABLE IF NOT EXISTS nonces (
    address    TEXT PRIMARY KEY,
    nonce      TEXT NOT NULL,
    expires_at DOUBLE PRECISION NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS listings (
    id           TEXT PRIMARY KEY,
    seller       TEXT NOT NULL REFERENCES users(address) ON DELETE CASCADE,
    title        TEXT NOT NULL,
    description  TEXT NOT NULL,
    price_usdc   TEXT NOT NULL,
    category     TEXT NOT NULL,
    location     TEXT NOT NULL,
    country_code TEXT,
    chain        TEXT NOT NULL,
    chain_id     INTEGER NOT NULL,
    image_url    TEXT,
    status       TEXT NOT NULL DEFAULT 'active',
    created_at   DOUBLE PRECISION NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_listings_seller ON listings(seller)',
  'CREATE INDEX IF NOT EXISTS idx_listings_country ON listings(country_code, status)',
  `CREATE TABLE IF NOT EXISTS orders (
    id               TEXT PRIMARY KEY,
    listing_id       TEXT NOT NULL REFERENCES listings(id),
    buyer            TEXT NOT NULL,
    seller           TEXT NOT NULL,
    amount_usdc      TEXT NOT NULL,
    display_currency TEXT,
    display_amount   TEXT,
    tx_hash          TEXT,
    created_at       DOUBLE PRECISION NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_orders_seller ON orders(seller)',
  'CREATE INDEX IF NOT EXISTS idx_orders_buyer ON orders(buyer)',
  `CREATE TABLE IF NOT EXISTS rate_limits (
    key      TEXT PRIMARY KEY,
    n        INTEGER NOT NULL,
    reset_at DOUBLE PRECISION NOT NULL
  )`,
]

export type Stmt = [text: string, params?: unknown[]]

async function rawQuery<T>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await client().query(text, params)) as unknown as T[]
}

/** Run several statements atomically in one round trip. */
export async function batch(stmts: Stmt[]): Promise<void> {
  const c = client()
  await c.transaction(stmts.map(([text, params]) => c.query(text, params ?? [])))
}

let readyPromise: Promise<void> | null = null

// Bump this whenever SCHEMA or SEC_SCHEMA changes. Cold starts then cost one cheap query instead of ~50.
const SCHEMA_VERSION = 15

async function init(): Promise<void> {
  const current = await rawQuery<{ value: string }>(
    "SELECT value FROM security_config WHERE key = 'schema_version'",
  ).catch(() => [] as Array<{ value: string }>)
  if (current[0]?.value === String(SCHEMA_VERSION)) return

  const stmts: Stmt[] = [
    ...SCHEMA.map((s): Stmt => [s]),
    ...SEC_SCHEMA.map((s): Stmt => [s]),
  ]
  // security_config is created by SEC_SCHEMA, so the version row goes in a second step.
  try {
    await batch(stmts)
  } catch {
    // Two cold starts can race on CREATE TABLE; one retry is enough because the statements are idempotent.
    await batch(stmts)
  }
  await rawQuery(
    `INSERT INTO security_config (key, value, updated_by, updated_at) VALUES ('schema_version', $1, 'system', $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
    [String(SCHEMA_VERSION), Date.now()],
  )
}

function ready(): Promise<void> {
  if (!readyPromise) {
    readyPromise = init().catch((e: unknown) => {
      readyPromise = null
      throw e
    })
  }
  return readyPromise
}

/** All queries go through here so the schema exists before the first one runs. */
export async function q<T>(text: string, params: unknown[] = []): Promise<T[]> {
  await ready()
  return rawQuery<T>(text, params)
}

export async function one<T>(text: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(text, params)
  return rows[0] ?? null
}

export async function exec(text: string, params: unknown[] = []): Promise<void> {
  await q(text, params)
}

export async function pruneExpired(): Promise<void> {
  const now = Date.now()
  await batch([
    ['DELETE FROM sessions WHERE expires_at < $1', [now]],
    ['DELETE FROM nonces WHERE expires_at < $1', [now]],
    ['DELETE FROM rate_limits WHERE reset_at < $1', [now]],
    // An item held for a payment that never confirmed goes back on sale after 6 hours.
    [
      `UPDATE listings SET status = 'active' WHERE status = 'reserved' AND NOT EXISTS (
         SELECT 1 FROM orders o WHERE o.listing_id = listings.id
           AND (o.status IN ('verified','escrowed','disputed') OR (o.status IN ('unverified','escrow_pending') AND o.created_at > $1)))`,
      [now - 6 * 3_600_000],
    ],
  ])
}

export interface UserRow {
  address: string
  method: 'circle' | 'wallet'
  email: string | null
  circle_wallet_id: string | null
  display_name: string
  shop_name: string
  shop_bio: string
  country_code: string | null
  is_demo: number
  created_at: number
  sign_in_email_enc: string | null
  login_kind: string | null
}

export interface ListingRow {
  id: string
  seller: string
  title: string
  description: string
  price_usdc: string
  category: string
  location: string
  country_code: string | null
  chain: string
  chain_id: number
  image_url: string | null
  status: string
  created_at: number
  onchain_key?: string | null
  onchain_hash?: string | null
  onchain_price?: string | null
  anchored_at?: number | null
  anchor_tx?: string | null
}

export interface OrderRow {
  id: string
  listing_id: string
  buyer: string
  seller: string
  amount_usdc: string
  display_currency: string | null
  display_amount: string | null
  tx_hash: string | null
  created_at: number
  status: 'pending_payment' | 'unverified' | 'verified' | 'failed' | 'escrow_pending' | 'escrowed' | 'disputed' | 'refunded'
  verified_at: number | null
  verify_note: string | null
  risk_score: number | null
  expires_at: number | null
  escrow: number
  onchain_order_id: string | null
  onchain_order_key: string | null
  content_hash: string | null
  chain_status: string | null
  funded_at: number | null
  final_at: number | null
  disputed_at: number | null
}

// ── Demo seed (only when the listings table is empty) ────────────────────
