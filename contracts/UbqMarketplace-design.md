# UbqMarketplace: design doc

## 1. Metadata

- Status: Draft, awaiting your approval
- Contract: `contracts/UbqMarketplace.sol` (one contract; the seller badge is built in)
- Chain: Arc Testnet (chain ID 5042002) now. Arc mainnet later, only after an independent audit and legal review.
- Language: Solidity 0.8.28, Foundry. EVM target as set in `foundry.toml` (Paris). OpenZeppelin as pinned in `package.json`.
- Review tracker
  - [ ] Design (you)
  - [ ] Security review (automated review in this project, then an independent audit before mainnet)
  - [ ] Compliance and privacy (your counsel, before mainnet)

## 2. Action items (living)

- None yet.

## 3. Why have onchain proofs at all (the clear reason)

Your marketplace keeps its normal data in a database that you and your hosts control. That is fast and cheap, but a buyer has to trust you when you say "this seller completed 40 sales" or "this is what the listing said". Onchain proofs remove that need for trust in five concrete ways:

1. **Anyone can verify a seller's record without asking you.** Completed sales, disputes and ratings are counted by public code, so a buyer can check them themselves.
2. **Nobody can quietly edit history, including you.** A review, a rating or a listing cannot be changed or backdated without a new, visible record.
3. **A listing fingerprint settles "that is not what you advertised".** A purchase is bound to the exact listing text, price and photos that were agreed, with a timestamp.
4. **Dispute outcomes are public and carry a reason.** Every decision stores a fingerprint of the written reasoning, so favouritism is detectable.
5. **A seller's reputation belongs to the seller's wallet.** The soulbound seller badge goes with the wallet, not with your database.

What proofs do **not** do, so nobody over-trusts them:
- They do not prove the item is genuine, or that the seller is who they say. Identity checks stay a separate system.
- They do not hide anything private. Only fingerprints (hashes) and ratings go onchain, never names, emails, addresses or photos.
- A fingerprint proves that something existed and when. It cannot prove the content is honest.

## 4. Goals and non-goals

Goals
- A seller registry, a held-funds purchase flow (escrow) and proofs in one contract.
- Proofs for: sales receipts, seller track record, listing fingerprints, dispute decisions, review fingerprints.
- A non-transferable ERC-721 seller badge showing the seller's record.
- A 2% fee with a hard cap, taken only when a sale completes.

Non-goals
- No identity or KYC data onchain. No sanctions screening. No fiat handling.
- No upgrades: this contract is fixed. Changes mean a new deployment (section 13).
- No replacement of `ServiceEscrow.sol`. That undeployed contract stays untouched. This one handles goods; services can move over later.
- No wiring into the app in this step. That is offered after deploy.

## 5. Requirements

Functional
- F1. A wallet can register as a seller once and receives a soulbound badge.
- F2. A registered seller can anchor a listing version (a hash) and later add newer versions.
- F3. A buyer can fund an order only against a hash the seller has anchored, with USDC held by the contract.
- F4. The buyer can release funds. The seller can refund. Either side can open a dispute. The admin can resolve one with a reason hash.
- F5. If the buyer does nothing, the seller can collect after the release timeout. If the admin does nothing on a dispute, the buyer can reclaim after the dispute timeout.
- F6. Payments are credited to a balance and withdrawn with `claim(to)`. No automatic sends to users.
- F7. The buyer of a finished order can anchor one review hash with a 1 to 5 rating. Exception, added after the security review: an order the buyer reclaimed through the dispute timeout (admin silence) cannot be reviewed, because that path would let anyone post a free one-star review on any seller. Reviews stay open after a completed sale, a seller-agreed refund, and any admin ruling.
- F8. Anyone can read a seller's totals and verify any receipt, listing hash and review hash.

Security (testable)
- S1. The contract's USDC balance always equals open escrow amounts plus unclaimed credits.
- S2. No admin function can move user funds to the admin or to any address of the admin's choice.
- S3. An order's fee is fixed when it is funded. Later fee changes never touch it.
- S4. The badge can never be transferred or approved.
- S5. Pause stops new registrations, listings and orders. It never blocks release, refund, dispute, resolution, review or claim.
- S6. One review per order, and only by that order's buyer.
- S7. A third party cannot block someone's order by reusing an order ID.

## 6. Actors

| Actor | Trust | What they can do |
| --- | --- | --- |
| Buyer | Untrusted | Fund, release, dispute, review, claim |
| Seller | Untrusted | Register, anchor listings, refund, dispute, collect after timeout, claim |
| Admin | Semi-trusted | Resolve disputes, set fee and fee recipient, set the pauser, propose a new admin |
| Pauser | Semi-trusted | Pause and unpause new activity only. Starts as the admin wallet. |
| Fee recipient | Passive | Receives fee credits and claims them |
| Anyone | Untrusted | Read and verify proofs |

Terms: **listing hash** is the keccak256 of the listing's canonical content (title, description, price, category, place, image reference). **Order key** is keccak256(buyer, seller, orderId). **Credit** is USDC owed to an address and not yet withdrawn.

## 7. Language, execution model, standards

- Solidity 0.8.x checked arithmetic. Any `unchecked` block must be justified in a comment.
- Atomic transactions. External calls happen only in `deposit` (USDC `transferFrom` into the contract) and `claim` (USDC `transfer` out). Both follow checks, then effects, then interactions, and carry `nonReentrant`.
- Standards: ERC-20 (USDC, through `SafeERC20`), ERC-721 for the badge (OpenZeppelin), with transfers and approvals disabled.
- Arc note: USDC is also the native gas token. This contract uses only the ERC-20 view. Arc blocks transfers to some addresses, which is why money moves by `claim(to)` and not by automatic sends.

## 8. Architecture and flow of funds

```mermaid
sequenceDiagram
  participant S as Seller
  participant B as Buyer
  participant C as UbqMarketplace
  participant A as Admin
  S->>C: registerSeller(profileHash)  (badge minted)
  S->>C: anchorListing(listingId, contentHash)
  B->>C: approve USDC, then fundOrder(orderId, seller, listingId, listingHash, amount)
  alt buyer is happy
    B->>C: confirmDelivery
  else buyer silent
    S->>C: collectAfterTimeout (after release timeout)
  else problem
    B->>C: openDispute (or seller)
    A->>C: resolveDispute(toSeller, reasonHash)
  end
  S->>C: claim(to)
  B->>C: anchorReview(orderKey, reviewHash, rating)
```

| Step | Who moves what | Invariant |
| --- | --- | --- |
| fundOrder | Buyer's USDC goes into the contract | Escrow total rises by the amount |
| Complete (confirm, timeout, resolve to seller) | Escrow turns into seller credit plus fee credit | seller credit + fee credit = amount |
| Refund (seller refund, resolve to buyer, dispute timeout) | Escrow turns into buyer credit | buyer credit = amount |
| claim(to) | Credit leaves as USDC | Credit is zeroed before the transfer |

Resting-state invariant: USDC balance of the contract = sum of open escrows + sum of unclaimed credits.

## 9. Contract design

Roles
| Role | Holder at start | Powers | Why |
| --- | --- | --- | --- |
| admin | Your admin wallet (constructor argument) | resolve disputes, set fee (max 5%), set fee recipient, set pauser, two-step admin handover | Needed to settle disputes |
| pauser | Same as admin | pause, unpause | Separate power so it can later be a different, faster key |

Storage (summary)
- `usdc` (immutable), `releaseTimeout`, `disputeTimeout` (immutable)
- `admin`, `pendingAdmin`, `pauser`, `feeRecipient`, `feeBps`, `paused`
- `sellers[address]`: registered, profileHash, registeredAt, completedSales, completedVolume, disputesOpenedAgainst, disputesLost, disputesWon, ratingSum, ratingCount
- `listings[listingId]`: seller, latestHash, version, firstAnchoredAt
- `anchoredAt[keccak(listingId, hash)]`: timestamp, so any version can be verified
- `orders[orderKey]`: buyer, seller, listingId, listingHash, amount, feeBps, status, fundedAt, disputedAt, resolvedAt, reviewHash, rating
- `credits[address]`
- ERC-721 token id = the seller's address as a number

Order statuses: None, Funded, Disputed, Released, ResolvedToSeller, ResolvedToBuyer, Refunded, AutoReleased.

Write functions (caller, effect, events, main reverts)
| Function | Caller | Effect | Event | Reverts |
| --- | --- | --- | --- | --- |
| registerSeller(profileHash) | anyone, once | creates seller, mints badge | SellerRegistered | paused, already registered |
| updateProfile(profileHash) | seller | replaces profile fingerprint | ProfileUpdated | not seller |
| anchorListing(listingId, hash) | the listing's seller (first caller owns the ID) | adds version, records timestamp | ListingAnchored | paused, not seller, ID owned by another, hash zero |
| fundOrder(orderId, seller, listingId, listingHash, amount) | buyer | pulls USDC, stores receipt with the current fee | OrderFunded | paused, zero amount, buyer is seller, seller unregistered, hash not anchored for that listing and seller, order exists |
| confirmDelivery(orderId, seller) | buyer | completes, credits seller and fee | OrderCompleted | not buyer, wrong status |
| refundBuyer(orderId, buyer) | seller | gives buyer a credit | OrderRefunded | not seller, wrong status |
| collectAfterTimeout(orderId, buyer) | seller | completes after releaseTimeout with no dispute | OrderCompleted (auto) | too early, wrong status |
| openDispute(orderId, buyer, seller) | buyer or seller | marks disputed | DisputeOpened | not a party, wrong status |
| resolveDispute(key, toSeller, reasonHash) | admin | credits seller (minus fee) or buyer, updates stats | DisputeResolved | not admin, not disputed, empty reason |
| reclaimAfterDisputeTimeout(orderId, seller) | buyer | refund when the admin did not act in disputeTimeout | OrderRefunded | too early, wrong status |
| claim(to) | any credit holder | zeroes credit, sends USDC to `to` | Claimed | nothing to claim, zero address |
| anchorReview(key, reviewHash, rating) | the order's buyer | stores one review fingerprint and rating, updates seller totals | ReviewAnchored | not buyer, order not final, already reviewed, rating outside 1 to 5 |
| setFee, setFeeRecipient, setPauser, proposeAdmin / acceptAdmin | admin (accept: the proposed admin) | config | FeeUpdated, FeeRecipientUpdated, PauserUpdated, AdminTransferred | fee above cap, zero address |
| pause, unpause | pauser | toggles new activity | Paused, Unpaused | not pauser |

Reads: `getSeller`, `getOrder(key)`, `getReceipt`, `verifyListing(listingId, hash)`, `claimableOf`, `orderKey(...)`, `tokenURI(sellerId)` (JSON with the seller's totals generated onchain).

Events are the monitoring surface. `orderKey`, `seller` and `buyer` are indexed so a buyer or seller can list their own history.

## 10. Specification table: proofs

| Proof | What is recorded | How anyone verifies it |
| --- | --- | --- |
| Sales receipt | Parties, amount, listing hash, fee, times, final status | `getReceipt(orderKey)` and the OrderFunded and OrderCompleted events |
| Seller track record | Completed sales, volume, disputes lost and won, rating totals | `getSeller(address)` and the badge's `tokenURI` |
| Listing fingerprint | Hash, version, timestamp | `verifyListing(listingId, hash)` returns when it was anchored |
| Dispute decision | Who won, reason hash, resolver, time | DisputeResolved event |
| Review fingerprint | Review hash, rating, buyer, order | ReviewAnchored event, and the order's stored hash |

## 11. Deployment and initialisation

Constructor arguments: Arc Testnet USDC address (from `onchain-facts`), fee recipient (a wallet you give me), initial admin (a wallet you control), release timeout, dispute timeout. Fee starts at 200 basis points (2%), cap 500.

The admin must be a wallet you can sign with. The shared platform deployer wallet used by the one-click deploy is not yours, so it must not be the admin or the fee recipient.

## 12. Upgradeability

None. The contract is fixed. Migration story: deploy a new version, point the app at it, and let open orders in the old one finish. History in the old contract stays readable, and the app can show both.

## 13. Key management

The admin key resolves disputes and sets fees. Use a wallet you control; move it to two-person approval (a multi-signature wallet) before mainnet by calling the two-step handover. No signatures are verified in the contract, so there is no replay risk to manage.

## 14. Security considerations

| Vulnerability | Applicable? | Mitigation |
| --- | --- | --- |
| Reentrancy | Yes (deposit, claim) | checks, effects, interactions, `nonReentrant` |
| Access control | Yes | admin, pauser, party checks on every function; two-step admin handover |
| Integer overflow | Checked arithmetic | No `unchecked` unless commented |
| Unchecked external call | Yes | `SafeERC20` |
| Fee-on-transfer tokens | USDC only | Balance-delta check on deposit |
| Signature replay | N/A | No signatures verified |
| Front-running / ID squatting | Yes | Order key includes the buyer |
| Oracle / flash loan | N/A | No price feed |
| Denial of service | Yes | Pull payments; no loops over users |
| Delegatecall / proxy | N/A | Not upgradeable |
| Timestamp dependence | Yes | Only for day-scale timeouts |
| Approval persistence | Yes | Buyer approves exact amounts; the contract never holds standing allowance rights beyond `fundOrder` |
| Centralisation | Yes | Admin can pick dispute winners but can never take funds (S2); documented below |
| Blocked recipient (Arc) | Yes | `claim(to)` lets the owner redirect to a working address |
| Badge transfer | Yes | Transfers and approvals revert |
| Fake or spam listing IDs | Yes | First anchor owns an ID; only registered sellers |
| Review spam | Yes | One review per finished order, by that order's buyer |

## 15. Trust model

| Key | Worst case if compromised | Mitigation | Detection |
| --- | --- | --- | --- |
| Admin | Rules every open dispute for one side; changes fee up to 5% on new orders; cannot take funds | Fee cap; fee snapshot; two-person approval before mainnet | DisputeResolved and FeeUpdated events |
| Pauser | Stops new activity | Admin can replace the pauser; money in escrow stays releasable | Paused event |
| Fee recipient | Nothing beyond its own fee credits | n/a | Claimed event |

## 16. Emergency response

Pause stops new registrations, anchors and orders only. Release, refund, dispute, resolve, review and claim keep working, so users are never trapped. There is no rescue or sweep function on purpose.

## 17. Failure scenarios

- Buyer's wallet is blocked on Arc: they call `claim(to)` with another address.
- Admin disappears: after the dispute timeout the buyer reclaims their money.
- Buyer disappears: after the release timeout the seller collects.
- Seller loses their wallet: orders can still be refunded or timed out into credits that wallet owns; the badge is lost with the wallet (accepted).
- USDC transfer reverts during `claim`: the whole call reverts and the credit is untouched.

## 18. Priorities and tradeoffs

| Decision | Chosen | Rejected | Why |
| --- | --- | --- | --- |
| Where badges live | Same contract | A separate badge contract | One address to audit and verify |
| Rescuing stuck credits | `claim(to)` by the owner | Admin rescue with a signature | Removes an admin power |
| Seller protection | Release timeout (default 14 days) | Buyer-only release | A silent buyer cannot hold a seller's money forever |
| Upgrades | None | Proxy with timelock | Safer and simpler for a first release |
| Reviews | Hash plus rating onchain | Full text onchain | Privacy and cost |
| Who anchors listings | The seller's own wallet | A platform relayer | Proofs do not depend on us |

## 19. Testing

- Foundry unit tests for every function and revert, event checks, fuzz tests on fee arithmetic, and an invariant test on S1.
- Badge tests: transfer, approve and burn all revert.
- Static analysis with Slither; automated security review in two independent passes.
- A fork run on Arc Testnet before the real deploy.
- Command: `forge test -vv`.
- An independent professional audit is required before any mainnet use. Automated review does not replace it.

## 20. Libraries

OpenZeppelin (`ERC721`, `ReentrancyGuard`, `SafeERC20`, `Base64`, `Strings`), already a dependency, at the pinned version.

## 21. Monitoring

Watch `DisputeOpened` (alert if unresolved after 3 days), `DisputeResolved`, `FeeUpdated`, `Paused`, and `OrderFunded` volume spikes.

## 22. After deploy (not part of this contract)

The app would hash each listing and ask the seller to anchor it, pass the listing hash into the buy flow, show "verified onchain" with a link to the explorer, and fingerprint reviews. That is offered separately.


## Review round notes
- Anchored listing prices and seller-scoped listing keys were added after review findings on fake sales and listing-id front-running.
- USDC issuer blocklisting of this contract freezes all escrow and credits. It is an accepted custody assumption: pause new funding and follow the incident plan; there is no recovery inside the contract.
- Open at the round cap: a Low diagnostic improvement (add numbers to the remaining custom errors) and one design question about reviews after a timeout reclaim (see F7).

## Deployed behaviour notes (added after integration checks)

The deployed contract is the source of truth. Where this document differs, these notes apply:

- `anchorListing(localId, contentHash, priceUnits)` records a price per anchored version. `fundOrder` and `deposit` require `amount >= price`. Older versions stay purchasable at their own price.
- Listing keys are `keccak256(abi.encode(seller, localId))`, so one seller cannot take another seller's local id.
- Order statuses include `ReclaimedAfterDisputeTimeout` (a buyer reclaim after admin silence). Reviews are refused on that status.
- Seller stats are `completedSales`, `completedVolume`, `disputesResolved`, `disputesWon`, `disputesLost`, `openDisputes`, `ratingSum`, `ratingCount`. Disputes only change the resolved, won and lost counts when the admin rules.
- The admin can rule on a dispute only until `disputedAt + disputeTimeout`. After that only the buyer's reclaim works.
- `claim(to)` rejects the zero address and the contract's own address.
- `updateProfile` and every settlement, dispute, review and claim function keep working while paused. Pause stops only `registerSeller`, `anchorListing`, `fundOrder` and `deposit`.
- Fees round down: a very small order can pay a fee of zero.
- Overpayment above the listing price is escrowed in full.

## Integration check record (2026-11-29)

52 checks passed on a local fork of Arc Testnet using real Arc USDC. The deployed bytecode matches the audited build once the ten immutable values are masked. Still unverified: USDC blocklisting of any address, and live-network gas and finality behaviour. The script is kept at `/home/user/fork-tests/UbqMarketplace.integration.test.ts`.
