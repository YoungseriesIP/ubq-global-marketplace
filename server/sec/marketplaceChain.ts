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
