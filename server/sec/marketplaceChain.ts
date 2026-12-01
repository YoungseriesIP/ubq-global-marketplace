// Reads the deployed UbqMarketplace contract. The server never trusts the browser about what is onchain.

import { createPublicClient, http, parseAbi, type Hex } from 'viem'
import { getUsdc, requireChain } from '../../src/onchain-facts'
import { MARKETPLACE_DEFAULT_ADDRESS, MARKETPLACE_DEFAULT_CHAIN_ID } from './proofs'

const chainId = Number(process.env.VITE_DEFAULT_CHAIN_ID ?? MARKETPLACE_DEFAULT_CHAIN_ID)
const override = (process.env.MARKETPLACE_ADDRESS ?? '').trim().toLowerCase()
const ADDRESS = /^0x[0-9a-f]{40}$/.test(override) ? override : chainId === MARKETPLACE_DEFAULT_CHAIN_ID ? MARKETPLACE_DEFAULT_ADDRESS : ''

export const marketplace = {
  enabled: ADDRESS !== '',
  address: ADDRESS,
  chainId,
  usdcDecimals: getUsdc(chainId)?.decimals ?? 6,
  explorerBase: requireChain(chainId).explorerBase,
}

const abi = parseAbi([
  'function sellers(address) view returns (bool registered, bytes32 profileHash, uint256 registeredAt, uint256 completedSales, uint256 completedVolume, uint256 disputesResolved, uint256 openDisputes, uint256 disputesLost, uint256 disputesWon, uint256 ratingSum, uint256 ratingCount)',
  'function verifyListing(address seller, bytes32 localId, bytes32 contentHash) view returns (uint256)',
  'function listingPriceOf(address seller, bytes32 localId, bytes32 contentHash) view returns (uint256)',
  'function getOrder(bytes32 key) view returns ((address buyer, address seller, bytes32 orderId, bytes32 listingId, bytes32 listingHash, uint256 amount, uint256 feeBps, address feeRecipient, uint8 status, uint256 fundedAt, uint256 disputedAt, uint256 resolvedAt, bytes32 reasonHash, address resolver, bytes32 reviewHash, uint8 rating))',
  'function claimableOf(address account) view returns (uint256)',
  'function admin() view returns (address)',
  'function releaseTimeout() view returns (uint256)',
  'function disputeTimeout() view returns (uint256)',
])

const client = marketplace.enabled
  ? createPublicClient({ transport: http(process.env.CHAIN_RPC_URL || requireChain(chainId).rpcUrls[0], { timeout: 8000, retryCount: 1 }) })
  : null

export interface OnchainSeller {
  registered: boolean
  completedSales: number
  completedVolumeUsdc: string
  disputesResolved: number
  openDisputes: number
  disputesLost: number
  ratingCount: number
  /** Average rating with one decimal, or null when there are no reviews. */
  rating: number | null
  registeredAt: number | null
}

const cache = new Map<string, { at: number; value: OnchainSeller }>()

function units(n: bigint): string {
  const d = BigInt(marketplace.usdcDecimals)
  const whole = n / 10n ** d
  const frac = (n % 10n ** d).toString().padStart(Number(d), '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : whole.toString()
}

export async function readSeller(address: string): Promise<OnchainSeller | null> {
  if (!client || !marketplace.enabled) return null
  const key = address.toLowerCase()
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < 30_000) return hit.value
  const r = await client.readContract({ address: ADDRESS as Hex, abi, functionName: 'sellers', args: [key as Hex] })
  const [registered, , registeredAt, sales, volume, resolved, open, lost, , ratingSum, ratingCount] = r
  const value: OnchainSeller = {
    registered,
    completedSales: Number(sales),
    completedVolumeUsdc: units(volume),
    disputesResolved: Number(resolved),
    openDisputes: Number(open),
    disputesLost: Number(lost),
    ratingCount: Number(ratingCount),
    rating: ratingCount > 0n ? Math.round(Number((ratingSum * 10n) / ratingCount)) / 10 : null,
    registeredAt: registered ? Number(registeredAt) : null,
  }
  cache.set(key, { at: Date.now(), value })
  if (cache.size > 500) cache.clear()
  return value
}

/** Block timestamp when this exact listing text was anchored by this seller, or 0. */
export async function anchoredAt(seller: string, localId: Hex, contentHash: Hex): Promise<number> {
  if (!client) return 0
  const t = await client.readContract({ address: ADDRESS as Hex, abi, functionName: 'verifyListing', args: [seller as Hex, localId, contentHash] })
  return Number(t)
}

export async function anchoredPriceUnits(seller: string, localId: Hex, contentHash: Hex): Promise<bigint> {
  if (!client) return 0n
  return client.readContract({ address: ADDRESS as Hex, abi, functionName: 'listingPriceOf', args: [seller as Hex, localId, contentHash] })
}

export function clearSellerCache(address: string): void {
  cache.delete(address.toLowerCase())
}

/** Contract order status, same numbers as the Solidity enum. */
export const ORDER_STATUS = { None: 0, Funded: 1, Disputed: 2, Released: 3, ResolvedToSeller: 4, ResolvedToBuyer: 5, Refunded: 6, AutoReleased: 7, ReclaimedAfterDisputeTimeout: 8 } as const

export interface OnchainOrder {
  buyer: string
  seller: string
  orderId: string
  listingHash: string
  amount: bigint
  status: number
  fundedAt: number
  disputedAt: number
  resolvedAt: number
  reasonHash: string
  reviewHash: string
  rating: number
}

export async function readOrder(key: Hex): Promise<OnchainOrder | null> {
  if (!client) return null
  const o = await client.readContract({ address: ADDRESS as Hex, abi, functionName: 'getOrder', args: [key] })
  return {
    buyer: o.buyer.toLowerCase(),
    seller: o.seller.toLowerCase(),
    orderId: o.orderId,
    listingHash: o.listingHash,
    amount: o.amount,
    status: Number(o.status),
    fundedAt: Number(o.fundedAt),
    disputedAt: Number(o.disputedAt),
    resolvedAt: Number(o.resolvedAt),
    reasonHash: o.reasonHash,
    reviewHash: o.reviewHash,
    rating: Number(o.rating),
  }
}

export async function readClaimable(address: string): Promise<string> {
  if (!client) return '0'
  return units(await client.readContract({ address: ADDRESS as Hex, abi, functionName: 'claimableOf', args: [address as Hex] }))
}

let timeouts: { release: number; dispute: number } | null = null
export async function readTimeouts(): Promise<{ release: number; dispute: number } | null> {
  if (!client) return null
  if (timeouts) return timeouts
  const [release, dispute] = await Promise.all([
    client.readContract({ address: ADDRESS as Hex, abi, functionName: 'releaseTimeout' }),
    client.readContract({ address: ADDRESS as Hex, abi, functionName: 'disputeTimeout' }),
  ])
  timeouts = { release: Number(release), dispute: Number(dispute) }
  return timeouts
}

let adminCache: { at: number; value: string } | null = null
/** The wallet that may rule on disputes. */
export async function readAdmin(): Promise<string | null> {
  if (!client) return null
  if (adminCache && Date.now() - adminCache.at < 60_000) return adminCache.value
  const a = (await client.readContract({ address: ADDRESS as Hex, abi, functionName: 'admin' })).toLowerCase()
  adminCache = { at: Date.now(), value: a }
  return a
}
