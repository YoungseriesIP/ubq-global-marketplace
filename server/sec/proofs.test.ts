import { describe, expect, test } from 'bun:test'
import { canonicalListing, listingContentHash, listingKey, listingLocalId, normalisePrice, priceToUnits, sellerProfileHash } from './proofs'

const base = {
  id: '3f2c1d3a-0000-4000-8000-000000000001',
  seller: '0xAbCdEf0000000000000000000000000000000001',
  title: 'Sony headphones',
  description: 'Boxed, used twice.',
  priceUsdc: '120.50',
  category: 'Electronics',
  location: 'Lagos, Nigeria',
  countryCode: 'ng',
  imageUrl: '/api/images/aaaaaaaa-0000-4000-8000-000000000002',
}

describe('listing fingerprint', () => {
  test('the same listing always gives the same hash', () => {
    expect(listingContentHash(base)).toBe(listingContentHash({ ...base }))
  })
  test('extra spaces, price formatting and letter case do not change the hash', () => {
    const noisy = { ...base, title: '  Sony headphones ', priceUsdc: '120.500000', countryCode: 'NG', seller: base.seller.toLowerCase() }
    expect(listingContentHash(noisy)).toBe(listingContentHash(base))
  })
  test('changing the price, text, photo or seller changes the hash', () => {
    const h = listingContentHash(base)
    expect(listingContentHash({ ...base, priceUsdc: '120.51' })).not.toBe(h)
    expect(listingContentHash({ ...base, description: 'Boxed, used thrice.' })).not.toBe(h)
    expect(listingContentHash({ ...base, imageUrl: null })).not.toBe(h)
    expect(listingContentHash({ ...base, seller: '0x0000000000000000000000000000000000000002' })).not.toBe(h)
  })
  test('the format is pinned so old proofs keep matching', () => {
    expect(canonicalListing(base)).toBe(
      '{"format":"ubq-listing-v1","id":"3f2c1d3a-0000-4000-8000-000000000001","seller":"0xabcdef0000000000000000000000000000000001","title":"Sony headphones","description":"Boxed, used twice.","price":"120.5","category":"Electronics","location":"Lagos, Nigeria","country":"NG","image":"/api/images/aaaaaaaa-0000-4000-8000-000000000002"}',
    )
  })
})

describe('prices and keys', () => {
  test('price normalising', () => {
    expect(normalisePrice('5')).toBe('5')
    expect(normalisePrice('5.0')).toBe('5')
    expect(normalisePrice('005.250')).toBe('5.25')
    expect(normalisePrice('0.5')).toBe('0.5')
  })
  test('price converts to six-decimal USDC units exactly', () => {
    expect(priceToUnits('120.50', 6)).toBe(120_500_000n)
    expect(priceToUnits('0.000001', 6)).toBe(1n)
  })
  test('the listing id and key are deterministic and depend on the seller', () => {
    const id = listingLocalId(base.id)
    expect(id).toBe(listingLocalId(base.id))
    expect(listingKey('0x0000000000000000000000000000000000000001', id)).not.toBe(listingKey('0x0000000000000000000000000000000000000002', id))
  })
  test('the seller profile hash is never empty', () => {
    expect(sellerProfileHash('0x0000000000000000000000000000000000000001', '', '')).toMatch(/^0x[0-9a-f]{64}$/)
  })
})
