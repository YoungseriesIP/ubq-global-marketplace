import { describe, expect, test } from 'bun:test'
import { DEFAULT_PREFS, cleanPrefs, groupOfKind } from './dashboard'

describe('preferences', () => {
  test('keeps good values and drops everything else', () => {
    const p = cleanPrefs({ currency: 'NGN', country: 'NG', category: 'Art', emailGroups: { disputes: false }, evil: '<script>' })
    expect(p).toEqual({ currency: 'NGN', country: 'NG', category: 'Art', emailGroups: { orders: true, disputes: false, refunds: true, reviews: true } })
    expect('evil' in p).toBe(false)
  })
  test('rejects malformed values', () => {
    const p = cleanPrefs({ currency: 'naira', country: 'Nigeria', category: 'Weapons', emailGroups: 'yes' })
    expect(p).toEqual(DEFAULT_PREFS)
  })
  test('empty or non-object input gives the defaults', () => {
    expect(cleanPrefs(null)).toEqual(DEFAULT_PREFS)
    expect(cleanPrefs('x')).toEqual(DEFAULT_PREFS)
  })
  test('notification kinds map to the right email group', () => {
    expect(groupOfKind('dispute_opened')).toBe('disputes')
    expect(groupOfKind('refund_ready')).toBe('refunds')
    expect(groupOfKind('order_refunded')).toBe('refunds')
    expect(groupOfKind('review_received')).toBe('reviews')
    expect(groupOfKind('order_paid')).toBe('orders')
    expect(groupOfKind('payment_released')).toBe('orders')
    expect(groupOfKind('something_new')).toBe('orders')
  })
})
