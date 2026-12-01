import { parseAbi } from 'viem'

/** The calls the app makes on UbqMarketplace. */
export const MARKETPLACE_ABI = parseAbi([
  'function registerSeller(bytes32 profileHash)',
  'function updateProfile(bytes32 profileHash)',
  'function anchorListing(bytes32 localId, bytes32 contentHash, uint256 priceUnits)',
  'function fundOrder(bytes32 orderId, address seller, bytes32 localId, bytes32 listingHash, uint256 amount)',
  'function confirmDelivery(bytes32 orderId, address seller)',
  'function refundBuyer(bytes32 orderId, address buyer)',
  'function collectAfterTimeout(bytes32 orderId, address buyer)',
  'function claim(address to)',
  'function openDispute(bytes32 orderId, address buyer, address seller)',
  'function reclaimAfterDisputeTimeout(bytes32 orderId, address seller)',
  'function resolveDispute(bytes32 key, bool toSeller, bytes32 reasonHash)',
  'function anchorReview(bytes32 key, bytes32 reviewHash, uint8 rating)',
])

export type MarketplaceCall =
  | { fn: 'registerSeller' | 'updateProfile'; args: [string] }
  | { fn: 'anchorListing'; args: [string, string, string] }
  | { fn: 'fundOrder'; args: [string, string, string, string, string] }
  | { fn: 'confirmDelivery' | 'refundBuyer' | 'collectAfterTimeout'; args: [string, string] }
  | { fn: 'claim'; args: [string] }
  | { fn: 'openDispute'; args: [string, string, string] }
  | { fn: 'reclaimAfterDisputeTimeout'; args: [string, string] }
  | { fn: 'resolveDispute'; args: [string, string, string] }
  | { fn: 'anchorReview'; args: [string, string, string] }

export const MARKETPLACE_SIGNATURE: Record<MarketplaceCall['fn'], string> = {
  registerSeller: 'registerSeller(bytes32)',
  updateProfile: 'updateProfile(bytes32)',
  anchorListing: 'anchorListing(bytes32,bytes32,uint256)',
  fundOrder: 'fundOrder(bytes32,address,bytes32,bytes32,uint256)',
  confirmDelivery: 'confirmDelivery(bytes32,address)',
  refundBuyer: 'refundBuyer(bytes32,address)',
  collectAfterTimeout: 'collectAfterTimeout(bytes32,address)',
  claim: 'claim(address)',
  openDispute: 'openDispute(bytes32,address,address)',
  reclaimAfterDisputeTimeout: 'reclaimAfterDisputeTimeout(bytes32,address)',
  resolveDispute: 'resolveDispute(bytes32,bool,bytes32)',
  anchorReview: 'anchorReview(bytes32,bytes32,uint8)',
}
