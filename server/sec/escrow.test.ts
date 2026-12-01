import { expect, test } from 'bun:test'
import { keccak256, toBytes } from 'viem'
import { mapChainStatus } from './escrow'
import { orderIdHex, orderKeyOf } from './proofs'

test('contract states map to the order states the app shows', () => {
  expect(mapChainStatus(1)?.status).toBe('escrowed')
  expect(mapChainStatus(2)?.status).toBe('disputed')
  // Money reached the seller
  for (const n of [3, 4, 7]) expect(mapChainStatus(n)?.status).toBe('verified')
  // Money went back to the buyer
  for (const n of [5, 6, 8]) expect(mapChainStatus(n)?.status).toBe('refunded')
  expect(mapChainStatus(0)).toBeNull()
  expect(mapChainStatus(99)).toBeNull()
})

test('order ids are stable per order and differ between orders', () => {
  const a = orderIdHex('11111111-1111-1111-1111-111111111111')
  expect(a).toBe(keccak256(toBytes('ubq-order:11111111-1111-1111-1111-111111111111')))
  expect(orderIdHex('22222222-2222-2222-2222-222222222222')).not.toBe(a)
})

test('the order key depends on buyer, seller and order id', () => {
  const id = orderIdHex('33333333-3333-3333-3333-333333333333')
  const b = '0x00000000000000000000000000000000000000b1'
  const s = '0x00000000000000000000000000000000000000a1'
  const k = orderKeyOf(b, s, id)
  expect(orderKeyOf(b, s, id)).toBe(k)
  expect(orderKeyOf(s, b, id)).not.toBe(k)
  expect(orderKeyOf(b, s, orderIdHex('44444444-4444-4444-4444-444444444444'))).not.toBe(k)
})

import { canonicalReview, canonicalRuling, reviewHash, rulingHash } from './proofs'

test('a ruling and a review fingerprint change if a single word changes', () => {
  const r = { orderId: 'o1', outcome: 'buyer' as const, reason: 'Tracking number does not exist.', decidedBy: '0x00000000000000000000000000000000000000AA' }
  expect(rulingHash(r)).toBe(rulingHash({ ...r }))
  expect(rulingHash({ ...r, reason: 'Tracking number does exist.' })).not.toBe(rulingHash(r))
  expect(rulingHash({ ...r, outcome: 'seller' })).not.toBe(rulingHash(r))
  expect(canonicalRuling(r)).toContain('"decidedBy":"0x00000000000000000000000000000000000000aa"')
  const v = { orderId: 'o1', seller: '0xAA', buyer: '0xBB', rating: 4, body: '  Good seller.  ' }
  expect(reviewHash(v)).toBe(reviewHash({ ...v, body: 'Good seller.' }))
  expect(reviewHash({ ...v, rating: 5 })).not.toBe(reviewHash(v))
  expect(canonicalReview(v)).toContain('"v":"ubq-review-v1"')
})
