// Pure helpers that turn a listing into the fingerprint (hash) stored onchain.
// The rules here are part of the proof: change them and old proofs stop matching, so version the format.

import { encodeAbiParameters, keccak256, parseUnits, toBytes, type Hex } from 'viem'

export const MARKETPLACE_DEFAULT_ADDRESS = '0x0e9fa5ee5bcd8948fd984e4bf950cc3b6d534635'
export const MARKETPLACE_DEFAULT_CHAIN_ID = 5042002
const FORMAT = 'ubq-listing-v1'

export interface ListingFingerprintInput {
  id: string
  seller: string
  title: string
  description: string
  priceUsdc: string
  category: string
  location: string
  countryCode: string | null
  imageUrl: string | null
}

const clean = (s: string | null | undefined): string => (s ?? '').normalize('NFC').trim()

/** Normalise a decimal price so "5", "5.0" and "5.000000" hash the same. */
export function normalisePrice(price: string): string {
  const [whole = '0', frac = ''] = clean(price).split('.')
  const f = frac.replace(/0+$/, '')
  return f ? `${whole.replace(/^0+(?=\d)/, '')}.${f}` : whole.replace(/^0+(?=\d)/, '')
}

/** The exact text that gets hashed. Field order and formatting are fixed. */
export function canonicalListing(l: ListingFingerprintInput): string {
  return JSON.stringify({
    format: FORMAT,
    id: clean(l.id),
    seller: clean(l.seller).toLowerCase(),
    title: clean(l.title),
    description: clean(l.description),
    price: normalisePrice(l.priceUsdc),
    category: clean(l.category),
    location: clean(l.location),
    country: clean(l.countryCode).toUpperCase(),
    image: clean(l.imageUrl),
  })
}

export const listingContentHash = (l: ListingFingerprintInput): Hex => keccak256(toBytes(canonicalListing(l)))

/** The contract's listing id. Namespaced by the contract itself with the seller address. */
export const listingLocalId = (listingId: string): Hex => keccak256(toBytes(`ubq-listing-id:${clean(listingId)}`))

/** Mirrors UbqMarketplace.listingKeyOf(seller, localId). */
export function listingKey(seller: string, localId: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }], [seller as `0x${string}`, localId]))
}

export const priceToUnits = (priceUsdc: string, decimals: number): bigint => parseUnits(normalisePrice(priceUsdc), decimals)

/** Fingerprint of a seller's public profile text. Never empty, because the contract rejects a zero hash. */
export const sellerProfileHash = (address: string, shopName: string, bio: string): Hex =>
  keccak256(toBytes(JSON.stringify({ format: 'ubq-seller-v1', seller: clean(address).toLowerCase(), shop: clean(shopName), bio: clean(bio) })))

/** The contract's order id for one of our order uuids. */
export function orderIdHex(orderUuid: string): Hex {
  return keccak256(toBytes(`ubq-order:${orderUuid}`))
}

/** Same derivation as the contract's orderKey(buyer, seller, orderId). */
export function orderKeyOf(buyer: string, seller: string, orderId: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'bytes32' }], [buyer as Hex, seller as Hex, orderId]))
}

/** The written ruling whose fingerprint the contract records as reasonHash. Fixed key order, never reformatted. */
export function canonicalRuling(r: { orderId: string; outcome: 'seller' | 'buyer'; reason: string; decidedBy: string }): string {
  return JSON.stringify({ v: 'ubq-ruling-v1', orderId: r.orderId, outcome: r.outcome, reason: clean(r.reason), decidedBy: r.decidedBy.toLowerCase() })
}
export const rulingHash = (r: Parameters<typeof canonicalRuling>[0]): Hex => keccak256(toBytes(canonicalRuling(r)))

/** The review text whose fingerprint the buyer records onchain. */
export function canonicalReview(r: { orderId: string; seller: string; buyer: string; rating: number; body: string }): string {
  return JSON.stringify({ v: 'ubq-review-v1', orderId: r.orderId, seller: r.seller.toLowerCase(), buyer: r.buyer.toLowerCase(), rating: r.rating, body: clean(r.body) })
}
export const reviewHash = (r: Parameters<typeof canonicalReview>[0]): Hex => keccak256(toBytes(canonicalReview(r)))
