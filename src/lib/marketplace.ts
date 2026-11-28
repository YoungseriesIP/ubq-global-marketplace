import { parseAbi } from 'viem'

/** The three calls the app makes on UbqMarketplace in this phase. */
export const MARKETPLACE_ABI = parseAbi([
  'function registerSeller(bytes32 profileHash)',
  'function updateProfile(bytes32 profileHash)',
  'function anchorListing(bytes32 localId, bytes32 contentHash, uint256 priceUnits)',
])

export type MarketplaceCall =
  | { fn: 'registerSeller' | 'updateProfile'; args: [string] }
  | { fn: 'anchorListing'; args: [string, string, string] }

export const MARKETPLACE_SIGNATURE: Record<MarketplaceCall['fn'], string> = {
  registerSeller: 'registerSeller(bytes32)',
  updateProfile: 'updateProfile(bytes32)',
  anchorListing: 'anchorListing(bytes32,bytes32,uint256)',
}
