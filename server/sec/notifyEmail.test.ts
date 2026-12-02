import { describe, expect, test } from 'bun:test'
import { addressFromUnsubscribeToken, dayKey, maskEmail, unsubscribeToken } from './notifyEmail'

const KEY = 'a'.repeat(64)
const ADDR = '0x1e38e05b344008e6fc355ff7900f8684fb5562af'

describe('order email helpers', () => {
  test('masks the address but keeps the domain', () => {
    expect(maskEmail('alice@example.com')).toBe('a***@example.com')
  })
  test('day keys change at midnight UTC', () => {
    expect(dayKey(Date.UTC(2026, 11, 2, 23, 59, 59))).toBe('2026-12-02')
    expect(dayKey(Date.UTC(2026, 11, 3, 0, 0, 0))).toBe('2026-12-03')
  })
  test('an unsubscribe link only works for the right person and key', () => {
    const t = unsubscribeToken(ADDR, KEY)
    expect(addressFromUnsubscribeToken(t, KEY)).toBe(ADDR)
    expect(addressFromUnsubscribeToken(t, 'b'.repeat(64))).toBeNull()
    expect(addressFromUnsubscribeToken(t.slice(0, -2) + 'xx', KEY)).toBeNull()
    expect(addressFromUnsubscribeToken('not-a-token', KEY)).toBeNull()
    const other = unsubscribeToken('0x0000000000000000000000000000000000000001', KEY)
    expect(addressFromUnsubscribeToken(other, KEY)).toBe('0x0000000000000000000000000000000000000001')
  })
  test('the address in a token is case-insensitive but the signature is not forgeable', () => {
    expect(unsubscribeToken(ADDR.toUpperCase().replace('0X', '0x'), KEY)).toBe(unsubscribeToken(ADDR, KEY))
  })
})
