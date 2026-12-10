import { describe, expect, test } from 'bun:test'
import { listingRank, sortByQuality } from '../src/lib/ranking'

const base = { status: 'active' as const, description: 'short', imageUrl: '', proof: undefined as undefined | { anchored: boolean; current: boolean; anchoredAt: number | null; tx: string | null } }
const proof = { anchored: true, current: true, anchoredAt: 1, tx: null }
const long = 'A detailed description with condition, size and what is included.'

describe('listing quality order', () => {
  test('a current proof outranks a photo, and a photo outranks a bare listing', () => {
    expect(listingRank({ ...base, proof })).toBeGreaterThan(listingRank({ ...base, imageUrl: '/api/images/x' }))
    expect(listingRank({ ...base, imageUrl: '/api/images/x' })).toBeGreaterThan(listingRank(base))
  })
  test('an edited-since-proof listing does not get the proof bonus', () => {
    expect(listingRank({ ...base, proof: { ...proof, current: false } })).toBe(listingRank(base))
  })
  test('a real description adds to the score', () => {
    expect(listingRank({ ...base, description: long })).toBeGreaterThan(listingRank(base))
  })
  test('best-documented first, newest first among equals, nothing hidden', () => {
    const a = { ...base, id: 'bare-new', createdAt: new Date(3000) }
    const b = { ...base, id: 'proof-old', proof, imageUrl: 'x', description: long, createdAt: new Date(1000) }
    const c = { ...base, id: 'bare-old', createdAt: new Date(2000) }
    const out = sortByQuality([a, c, b]).map((x) => x.id)
    expect(out).toEqual(['proof-old', 'bare-new', 'bare-old'])
    expect(out.length).toBe(3)
  })
})
