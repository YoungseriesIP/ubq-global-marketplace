import { describe, expect, test } from 'bun:test'
import { formatAmount, normalizeTransfers, pickFreshIncoming } from './funds'

const USDC = '0x3600000000000000000000000000000000000000'
const ME = '0x1111111111111111111111111111111111111111'
const OTHER = '0x2222222222222222222222222222222222222222'
const MARKET = '0x0e9fa5ee5bcd8948fd984e4bf950cc3b6d534635'

const row = (over: Record<string, unknown> = {}) => ({
  from: { hash: OTHER }, to: { hash: ME }, total: { value: '25000000', decimals: '6' },
  token: { address_hash: USDC }, timestamp: '2026-12-05T10:00:00.000000Z', transaction_hash: '0xaaa', log_index: 3, method: null, ...over,
})

describe('wallet history rows', () => {
  test('amounts are shown with two or more decimals', () => {
    expect(formatAmount(25_000_000n, 6)).toBe('25.00')
    expect(formatAmount(19_600_000n, 6)).toBe('19.60')
    expect(formatAmount(1_234_567n, 6)).toBe('1.234567')
  })
  test('money in and out is told apart, with the other side as the counterparty', () => {
    const rows = normalizeTransfers([row(), row({ from: { hash: ME }, to: { hash: OTHER }, transaction_hash: '0xbbb' })], ME, USDC)
    expect(rows.map((r) => [r.direction, r.counterparty, r.amountUsdc]).sort()).toEqual([['in', OTHER, '25.00'], ['out', OTHER, '25.00']])
  })
  test('addresses are compared without caring about upper or lower case', () => {
    const rows = normalizeTransfers([row({ to: { hash: ME.toUpperCase().replace('0X', '0x') } })], ME, USDC)
    expect(rows).toHaveLength(1)
  })
  test('other tokens, other people\'s transfers and broken rows are ignored', () => {
    const rows = normalizeTransfers([
      row({ token: { address_hash: '0x9999999999999999999999999999999999999999' } }),
      row({ from: { hash: OTHER }, to: { hash: OTHER } }),
      row({ total: { value: '0', decimals: '6' } }),
      row({ total: { value: 'abc', decimals: '6' } }),
      row({ transaction_hash: undefined }),
      row({ timestamp: undefined }),
      null, 'junk',
    ], ME, USDC)
    expect(rows).toHaveLength(0)
  })
  test('newest first, and tiny transfers are flagged', () => {
    const rows = normalizeTransfers([
      row({ timestamp: '2026-12-05T09:00:00.000000Z', transaction_hash: '0x1' }),
      row({ timestamp: '2026-12-05T11:00:00.000000Z', transaction_hash: '0x2', total: { value: '1000', decimals: '6' } }),
    ], ME, USDC)
    expect(rows[0].txHash).toBe('0x2')
    expect(rows[0].small).toBe(true)
    expect(rows[1].small).toBe(false)
  })
})

describe('incoming money alerts', () => {
  const rows = normalizeTransfers([
    row({ transaction_hash: '0x1', timestamp: '2026-12-05T12:00:00.000000Z' }),
    row({ transaction_hash: '0x2', timestamp: '2026-12-05T12:01:00.000000Z', total: { value: '500', decimals: '6' } }),
    row({ transaction_hash: '0x3', timestamp: '2026-12-05T12:02:00.000000Z', from: { hash: MARKET } }),
    row({ transaction_hash: '0x4', timestamp: '2026-12-05T12:03:00.000000Z', from: { hash: ME }, to: { hash: OTHER } }),
    row({ transaction_hash: '0x5', timestamp: '2026-12-05T08:00:00.000000Z' }),
  ], ME, USDC)
  test('only new, real, incoming money from other people is announced', () => {
    const since = Date.parse('2026-12-05T11:00:00.000000Z')
    expect(pickFreshIncoming(rows, since, MARKET).map((r) => r.txHash)).toEqual(['0x1'])
  })
  test('nothing is announced for old history', () => {
    expect(pickFreshIncoming(rows, Date.parse('2026-12-06T00:00:00.000000Z'), MARKET)).toHaveLength(0)
  })
})
