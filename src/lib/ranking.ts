import type { Listing } from '@/types'

/**
 * How trustworthy a listing looks at a glance: a current onchain proof counts most, then a photo,
 * then a real description. Used only to put the best-documented items first; it never hides anything.
 */
export function listingRank(l: Pick<Listing, 'proof' | 'imageUrl' | 'description' | 'status'>): number {
  let score = 0
  if (l.proof?.anchored && l.proof.current) score += 4
  if (l.imageUrl) score += 2
  if (l.description.trim().length >= 40) score += 1
  return score
}

export function sortByQuality<T extends Pick<Listing, 'proof' | 'imageUrl' | 'description' | 'status' | 'createdAt'>>(items: T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => listingRank(b.item) - listingRank(a.item) || b.item.createdAt.getTime() - a.item.createdAt.getTime() || a.index - b.index)
    .map((x) => x.item)
}
