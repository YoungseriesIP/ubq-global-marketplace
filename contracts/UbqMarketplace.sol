// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @title Ubiquitous Global Marketplace
/// @notice Fixed seller registry, listing proofs, USDC escrow and soulbound seller badges.
/// @dev Intended for Arc Testnet (5042002); token and wallets are constructor supplied.
/// Built against installed OpenZeppelin 5.1.0; foundry.toml selects Solidity 0.8.28 / Paris.
/// Hashes attest to commitments, not identity, authenticity, delivery or fair pricing.
/// Direct token donations can create surplus: balance >= totalEscrowed + totalCredits.
/// Exact equality holds absent unsolicited transfers. There is deliberately no sweep.
/// USDC issuer blocklisting of this contract is a system-wide custody assumption:
/// it freezes all escrow and credits, with no recovery mechanism in this contract.
/// @custom:upgrade-strategy Not upgradeable: there is no proxy, no delegatecall and no admin
/// upgrade path. A fix means deploying a new contract. Escrow and credits already held here stay
/// withdrawable from this contract through release, refund, timeout and claim.
/// If it occurs, the pauser should call pause() to stop new funding.
/// claim(to) only helps when a recipient, not this contract, is blocked.
contract UbqMarketplace is ERC721, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using Strings for uint256;

    uint256 public constant TARGET_CHAIN_ID = 5042002;
    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant MAX_FEE_BPS = 500;
    uint256 public constant DEFAULT_FEE_BPS = 200;
    uint256 public constant DEFAULT_RELEASE_TIMEOUT = 14 days;
    uint256 public constant DEFAULT_DISPUTE_TIMEOUT = 7 days;
    uint256 public constant MIN_RELEASE_TIMEOUT = 1 days;
    uint256 public constant MAX_RELEASE_TIMEOUT = 90 days;
    uint256 public constant MIN_DISPUTE_TIMEOUT = 1 days;
    uint256 public constant MAX_DISPUTE_TIMEOUT = 30 days;

    IERC20 public immutable usdc;
    uint256 public immutable releaseTimeout;
    uint256 public immutable disputeTimeout;
    address public admin;
    address public pendingAdmin;
    address public pauser;
    address public feeRecipient;
    uint256 public feeBps;
    bool public paused;
    uint256 public totalEscrowed;
    uint256 public totalCredits;

    enum OrderStatus {
        None,
        Funded,
        Disputed,
        Released,
        ResolvedToSeller,
        ResolvedToBuyer,
        Refunded, // Seller-agreed refund, distinct from an admin ruling.
        AutoReleased,
        ReclaimedAfterDisputeTimeout
    }

    struct Seller {
        bool registered;
        bytes32 profileHash;
        uint256 registeredAt;
        uint256 completedSales;
        uint256 completedVolume;
        uint256 disputesResolved;
        uint256 openDisputes;
        uint256 disputesLost;
        uint256 disputesWon;
        uint256 ratingSum;
        uint256 ratingCount;
    }

    struct Listing {
        address seller;
        bytes32 latestHash;
        uint256 version;
        uint256 firstAnchoredAt;
    }

    struct Order {
        address buyer;
        address seller;
        bytes32 orderId;
        bytes32 listingId; // Derived listing key, not the seller's local ID.
        bytes32 listingHash;
        uint256 amount;
        uint256 feeBps;
        address feeRecipient;
        OrderStatus status;
        uint256 fundedAt;
        uint256 disputedAt;
        uint256 resolvedAt;
        bytes32 reasonHash;
        address resolver;
        bytes32 reviewHash;
        uint8 rating;
    }

    mapping(address => Seller) public sellers;
    mapping(bytes32 => Listing) public listings;
    /// @notice keccak256(abi.encode(listingKeyOf(seller, localId), contentHash)) => first anchor timestamp.
    mapping(bytes32 => uint256) public anchoredAt;
    /// @notice The same proof key => immutable price in raw USDC token units.
    mapping(bytes32 => uint256) public anchoredPrice;
    mapping(bytes32 => Order) private _orders;
    mapping(address => uint256) public credits;

    error ZeroAddress();
    error InvalidAddress();
    error InvalidToken();
    error InvalidTimeout(uint256 releaseTimeout, uint256 disputeTimeout);
    error FeeTooHigh(uint256 requested, uint256 maximum);
    error NotAdmin();
    error NotPauser();
    error NotPendingAdmin();
    error SameAdmin();
    error ActivityPaused();
    error AlreadyPaused();
    error NotPaused();
    error AlreadyRegistered();
    error NotRegistered();
    error EmptyHash();
    error NotListingSeller();
    error HashAlreadyAnchored();
    error ListingNotAnchored();
    error ZeroAmount();
    error BelowListingPrice();
    error SelfPurchase();
    error OrderAlreadyExists();
    error NotBuyer();
    error NotSeller();
    error NotParty();
    error InvalidStatus(OrderStatus current);
    error TimeoutNotReached();
    error DisputeDeadlinePassed();
    error TokenAmountMismatch(uint256 expected, uint256 received);
    error NothingToClaim();
    error AlreadyReviewed();
    error InvalidRating();
    error Soulbound();

    event SellerRegistered(address indexed seller, uint256 indexed tokenId, bytes32 profileHash, uint256 registeredAt);
    event ProfileUpdated(address indexed seller, bytes32 oldHash, bytes32 newHash);
    event ListingAnchored(bytes32 indexed listingKey, address indexed seller, bytes32 indexed contentHash, bytes32 localId, uint256 version, uint256 priceUnits, uint256 anchoredAt);
    event OrderFunded(bytes32 indexed orderKey, address indexed seller, address indexed buyer, bytes32 orderId, bytes32 listingKey, bytes32 listingHash, uint256 amount, uint256 feeBps, address feeRecipient, uint256 fundedAt);
    event OrderCompleted(bytes32 indexed orderKey, address indexed seller, address indexed buyer, OrderStatus status, uint256 sellerCredit, uint256 feeCredit, uint256 resolvedAt);
    event OrderRefunded(bytes32 indexed orderKey, address indexed seller, address indexed buyer, OrderStatus status, uint256 amount, uint256 resolvedAt);
    event DisputeOpened(bytes32 indexed orderKey, address indexed seller, address indexed buyer, address openedBy, uint256 disputedAt);
    event DisputeResolved(bytes32 indexed orderKey, address indexed seller, address indexed buyer, bool toSeller, bytes32 reasonHash, address resolver, uint256 resolvedAt);
    event ReviewAnchored(bytes32 indexed orderKey, address indexed seller, address indexed buyer, bytes32 reviewHash, uint8 rating);
    event Claimed(address indexed owner, address indexed to, uint256 amount);
    event FeeUpdated(uint256 oldFeeBps, uint256 newFeeBps);
    event FeeRecipientUpdated(address indexed oldRecipient, address indexed newRecipient);
    event PauserUpdated(address indexed oldPauser, address indexed newPauser);
    event AdminTransferProposed(address indexed admin, address indexed proposed);
    event AdminTransferred(address indexed oldAdmin, address indexed newAdmin);
    event Paused(address indexed account);
    event Unpaused(address indexed account);

    /// @param usdc_ ERC-20 USDC address, never the native gas-token interface.
    /// @param feeRecipient_ Wallet entitled to claim future fee credits.
    /// @param initialAdmin_ Explicit admin, independent of the deployment sender.
    /// @param feeBps_ Initial fee; pass DEFAULT_FEE_BPS (200) for the default.
    /// @param releaseTimeout_ Pass 14 days for default; allowed range 1..90 days.
    /// @param disputeTimeout_ Pass 7 days for default; allowed range 1..30 days.
    constructor(
        address usdc_,
        address feeRecipient_,
        address initialAdmin_,
        uint256 feeBps_,
        uint256 releaseTimeout_,
        uint256 disputeTimeout_
    ) ERC721("Ubiquitous Global Marketplace Seller", "UBQSELLER") {
        _checkWallet(feeRecipient_);
        _checkWallet(initialAdmin_);
        if (usdc_ == address(0)) revert ZeroAddress();
        if (usdc_ == address(this) || usdc_.code.length == 0) revert InvalidToken();
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh(feeBps_, MAX_FEE_BPS);
        if (
            releaseTimeout_ < MIN_RELEASE_TIMEOUT || releaseTimeout_ > MAX_RELEASE_TIMEOUT
                || disputeTimeout_ < MIN_DISPUTE_TIMEOUT || disputeTimeout_ > MAX_DISPUTE_TIMEOUT
        ) revert InvalidTimeout(releaseTimeout_, disputeTimeout_);
        usdc = IERC20(usdc_);
        feeRecipient = feeRecipient_;
        admin = initialAdmin_;
        pauser = initialAdmin_;
        feeBps = feeBps_;
        releaseTimeout = releaseTimeout_;
        disputeTimeout = disputeTimeout_;
        emit AdminTransferred(address(0), initialAdmin_);
        emit PauserUpdated(address(0), initialAdmin_);
        emit FeeRecipientUpdated(address(0), feeRecipient_);
        emit FeeUpdated(0, feeBps_);
    }

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    modifier whenActivityAllowed() {
        if (paused) revert ActivityPaused();
        _;
    }

    // Registry and listing proofs

    function registerSeller(bytes32 profileHash) external whenActivityAllowed {
        Seller storage seller = sellers[msg.sender];
        if (seller.registered) revert AlreadyRegistered();
        if (profileHash == bytes32(0)) revert EmptyHash();
        seller.registered = true;
        seller.profileHash = profileHash;
        seller.registeredAt = block.timestamp;
        uint256 tokenId = uint256(uint160(msg.sender));
        // Registration is initiated by the recipient itself. Use _mint rather than
        // _safeMint: this permanent badge needs no receiver callback or transfer support.
        _mint(msg.sender, tokenId);
        emit SellerRegistered(msg.sender, tokenId, profileHash, block.timestamp);
    }

    function updateProfile(bytes32 profileHash) external {
        Seller storage seller = sellers[msg.sender];
        if (!seller.registered) revert NotRegistered();
        if (profileHash == bytes32(0)) revert EmptyHash();
        bytes32 oldHash = seller.profileHash;
        seller.profileHash = profileHash;
        emit ProfileUpdated(msg.sender, oldHash, profileHash);
    }

    /// @notice Listing keys are seller-namespaced onchain. Previously anchored
    /// versions remain purchasable at their immutable price in raw USDC token units.
    function anchorListing(bytes32 localId, bytes32 contentHash, uint256 priceUnits) external whenActivityAllowed {
        if (!sellers[msg.sender].registered) revert NotRegistered();
        if (contentHash == bytes32(0)) revert EmptyHash();
        if (priceUnits == 0) revert ZeroAmount();
        bytes32 listingKey = listingKeyOf(msg.sender, localId);
        Listing storage listing = listings[listingKey];
        if (listing.seller == address(0)) {
            listing.seller = msg.sender;
            listing.firstAnchoredAt = block.timestamp;
        } else if (listing.seller != msg.sender) {
            revert NotListingSeller();
        }
        bytes32 proofKey = keccak256(abi.encode(listingKey, contentHash));
        if (anchoredAt[proofKey] != 0) revert HashAlreadyAnchored();
        anchoredAt[proofKey] = block.timestamp;
        anchoredPrice[proofKey] = priceUnits;
        listing.latestHash = contentHash;
        listing.version += 1;
        emit ListingAnchored(listingKey, msg.sender, contentHash, localId, listing.version, priceUnits, block.timestamp);
    }

    // Funding: both names share one guarded implementation; no external self-call.

    function deposit(bytes32 orderId, address seller, bytes32 localId, bytes32 listingHash, uint256 amount)
        external nonReentrant whenActivityAllowed
    {
        _fundOrder(orderId, seller, localId, listingHash, amount);
    }

    function fundOrder(bytes32 orderId, address seller, bytes32 localId, bytes32 listingHash, uint256 amount)
        external nonReentrant whenActivityAllowed
    {
        _fundOrder(orderId, seller, localId, listingHash, amount);
    }

    function _fundOrder(bytes32 orderId, address seller, bytes32 localId, bytes32 listingHash, uint256 amount)
        private
    {
        if (amount == 0) revert ZeroAmount();
        if (seller == msg.sender) revert SelfPurchase();
        if (!sellers[seller].registered) revert NotRegistered();
        if (listingHash == bytes32(0)) revert EmptyHash();
        bytes32 listingId = listingKeyOf(seller, localId);
        if (listings[listingId].seller != seller || verifyListing(seller, localId, listingHash) == 0) {
            revert ListingNotAnchored();
        }
        if (amount < anchoredPrice[keccak256(abi.encode(listingId, listingHash))]) revert BelowListingPrice();
        bytes32 key = orderKey(msg.sender, seller, orderId);
        Order storage order = _orders[key];
        if (order.status != OrderStatus.None) revert OrderAlreadyExists();
        order.buyer = msg.sender;
        order.seller = seller;
        order.orderId = orderId;
        order.listingId = listingId;
        order.listingHash = listingHash;
        order.amount = amount;
        order.feeBps = feeBps;
        // Snapshot the fee payee too: configuration cannot redirect existing fees.
        order.feeRecipient = feeRecipient;
        order.status = OrderStatus.Funded;
        order.fundedAt = block.timestamp;
        totalEscrowed += amount;

        uint256 balanceBefore = usdc.balanceOf(address(this));
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        uint256 balanceAfter = usdc.balanceOf(address(this));
        uint256 received = balanceAfter >= balanceBefore ? balanceAfter - balanceBefore : 0;
        if (received != amount) revert TokenAmountMismatch(amount, received);
        _emitOrderFunded(key, order);
    }

    function _emitOrderFunded(bytes32 key, Order storage order) private {
        emit OrderFunded(
            key, order.seller, order.buyer, order.orderId, order.listingId,
            order.listingHash, order.amount, order.feeBps, order.feeRecipient, order.fundedAt
        );
    }

    // Settlement never calls recipients or the token. Pause cannot block exits.

    function confirmDelivery(bytes32 orderId, address seller) external nonReentrant {
        bytes32 key = orderKey(msg.sender, seller, orderId);
        Order storage order = _orders[key];
        if (order.buyer != msg.sender) revert NotBuyer();
        _requireStatus(order, OrderStatus.Funded);
        _complete(key, order, OrderStatus.Released);
    }

    function refundBuyer(bytes32 orderId, address buyer) external nonReentrant {
        bytes32 key = orderKey(buyer, msg.sender, orderId);
        Order storage order = _orders[key];
        if (order.seller != msg.sender) revert NotSeller();
        _requireStatus(order, OrderStatus.Funded);
        _refund(key, order, OrderStatus.Refunded);
    }

    function collectAfterTimeout(bytes32 orderId, address buyer) external nonReentrant {
        bytes32 key = orderKey(buyer, msg.sender, orderId);
        Order storage order = _orders[key];
        if (order.seller != msg.sender) revert NotSeller();
        _requireStatus(order, OrderStatus.Funded);
        if (block.timestamp < order.fundedAt + releaseTimeout) revert TimeoutNotReached();
        _complete(key, order, OrderStatus.AutoReleased);
    }

    function openDispute(bytes32 orderId, address buyer, address seller) external nonReentrant {
        bytes32 key = orderKey(buyer, seller, orderId);
        Order storage order = _orders[key];
        if (msg.sender != order.buyer && msg.sender != order.seller) revert NotParty();
        _requireStatus(order, OrderStatus.Funded);
        order.status = OrderStatus.Disputed;
        order.disputedAt = block.timestamp;
        // Open disputes are pending activity, not adjudicated reputation.
        sellers[order.seller].openDisputes += 1;
        emit DisputeOpened(key, order.seller, order.buyer, msg.sender, block.timestamp);
    }

    /// @notice Binary adjudication only; no arbitrary payout recipient or split.
    /// @dev Admin authority expires at the buyer's reclaim deadline, avoiding a
    /// race in which a late admin decision defeats the promised timeout remedy.
    function resolveDispute(bytes32 key, bool toSeller, bytes32 reasonHash) external onlyAdmin nonReentrant {
        Order storage order = _orders[key];
        _requireStatus(order, OrderStatus.Disputed);
        if (reasonHash == bytes32(0)) revert EmptyHash();
        if (block.timestamp >= order.disputedAt + disputeTimeout) revert DisputeDeadlinePassed();
        order.reasonHash = reasonHash;
        order.resolver = msg.sender;
        sellers[order.seller].openDisputes -= 1;
        sellers[order.seller].disputesResolved += 1;
        if (toSeller) {
            sellers[order.seller].disputesWon += 1;
            _complete(key, order, OrderStatus.ResolvedToSeller);
        } else {
            sellers[order.seller].disputesLost += 1;
            _refund(key, order, OrderStatus.ResolvedToBuyer);
        }
        emit DisputeResolved(key, order.seller, order.buyer, toSeller, reasonHash, msg.sender, block.timestamp);
    }

    function reclaimAfterDisputeTimeout(bytes32 orderId, address seller) external nonReentrant {
        bytes32 key = orderKey(msg.sender, seller, orderId);
        Order storage order = _orders[key];
        if (order.buyer != msg.sender) revert NotBuyer();
        _requireStatus(order, OrderStatus.Disputed);
        if (block.timestamp < order.disputedAt + disputeTimeout) revert TimeoutNotReached();
        // A timeout is not an adjudication and cannot affect reviewed reputation.
        sellers[order.seller].openDisputes -= 1;
        _refund(key, order, OrderStatus.ReclaimedAfterDisputeTimeout);
    }

    function _complete(bytes32 key, Order storage order, OrderStatus finalStatus) private {
        uint256 fee = Math.mulDiv(order.amount, order.feeBps, BPS_DENOMINATOR);
        uint256 sellerCredit = order.amount - fee;
        order.status = finalStatus;
        order.resolvedAt = block.timestamp;
        totalEscrowed -= order.amount;
        _credit(order.seller, sellerCredit);
        _credit(order.feeRecipient, fee);
        Seller storage seller = sellers[order.seller];
        seller.completedSales += 1;
        seller.completedVolume += order.amount; // Gross USDC token units, before fees.
        emit OrderCompleted(key, order.seller, order.buyer, finalStatus, sellerCredit, fee, block.timestamp);
    }

    function _refund(bytes32 key, Order storage order, OrderStatus finalStatus) private {
        order.status = finalStatus;
        order.resolvedAt = block.timestamp;
        totalEscrowed -= order.amount;
        _credit(order.buyer, order.amount);
        emit OrderRefunded(key, order.seller, order.buyer, finalStatus, order.amount, block.timestamp);
    }

    function _credit(address recipient, uint256 amount) private {
        credits[recipient] += amount;
        totalCredits += amount;
    }

    /// @notice Withdraw only your own full credit, optionally to a different wallet.
    /// @dev Token failure rolls back both ledger updates. No admin redirect exists.
    /// @dev Alternate recipients help only if the recipient, not this contract, is USDC-blocklisted.
    function claim(address to) external nonReentrant {
        _checkWallet(to);
        uint256 amount = credits[msg.sender];
        if (amount == 0) revert NothingToClaim();
        credits[msg.sender] = 0;
        totalCredits -= amount;
        usdc.safeTransfer(to, amount);
        emit Claimed(msg.sender, to, amount);
    }

    /// @notice One immutable review on seller-paid, seller-refunded or admin-ruled outcomes.
    /// @dev Buyer reclaims after dispute timeout are final but never reviewable.
    function anchorReview(bytes32 key, bytes32 reviewHash, uint8 rating) external {
        Order storage order = _orders[key];
        if (order.buyer != msg.sender) revert NotBuyer();
        if (!isReviewableStatus(order.status)) revert InvalidStatus(order.status);
        if (order.reviewHash != bytes32(0)) revert AlreadyReviewed();
        if (reviewHash == bytes32(0)) revert EmptyHash();
        if (rating < 1 || rating > 5) revert InvalidRating();
        order.reviewHash = reviewHash;
        order.rating = rating;
        Seller storage seller = sellers[order.seller];
        seller.ratingSum += rating;
        seller.ratingCount += 1;
        emit ReviewAnchored(key, order.seller, order.buyer, reviewHash, rating);
    }

    // Configuration: no upgrades, renounce, signatures, rescues or fund movements.

    function setFee(uint256 newFeeBps) external onlyAdmin {
        if (newFeeBps > MAX_FEE_BPS) revert FeeTooHigh(newFeeBps, MAX_FEE_BPS);
        uint256 oldFeeBps = feeBps;
        feeBps = newFeeBps;
        emit FeeUpdated(oldFeeBps, newFeeBps);
    }

    function setFeeRecipient(address newRecipient) external onlyAdmin {
        _checkWallet(newRecipient);
        address oldRecipient = feeRecipient;
        feeRecipient = newRecipient;
        emit FeeRecipientUpdated(oldRecipient, newRecipient);
    }

    function setPauser(address newPauser) external onlyAdmin {
        _checkWallet(newPauser);
        address oldPauser = pauser;
        pauser = newPauser;
        emit PauserUpdated(oldPauser, newPauser);
    }

    function proposeAdmin(address proposed) external onlyAdmin {
        _checkWallet(proposed);
        if (proposed == admin) revert SameAdmin();
        pendingAdmin = proposed;
        emit AdminTransferProposed(admin, proposed);
    }

    /// @dev Handover deliberately does not change the separately managed pauser.
    function acceptAdmin() external {
        if (msg.sender != pendingAdmin) revert NotPendingAdmin();
        address oldAdmin = admin;
        admin = msg.sender;
        pendingAdmin = address(0);
        emit AdminTransferred(oldAdmin, msg.sender);
    }

    function pause() external {
        if (msg.sender != pauser) revert NotPauser();
        if (paused) revert AlreadyPaused();
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external {
        if (msg.sender != pauser) revert NotPauser();
        if (!paused) revert NotPaused();
        paused = false;
        emit Unpaused(msg.sender);
    }

    // Public verification helpers

    function orderKey(address buyer, address seller, bytes32 orderId) public pure returns (bytes32) {
        return keccak256(abi.encode(buyer, seller, orderId));
    }

    function listingKeyOf(address seller, bytes32 localId) public pure returns (bytes32) {
        return keccak256(abi.encode(seller, localId));
    }

    function verifyListing(address seller, bytes32 localId, bytes32 contentHash) public view returns (uint256) {
        return anchoredAt[keccak256(abi.encode(listingKeyOf(seller, localId), contentHash))];
    }

    function listingPriceOf(address seller, bytes32 localId, bytes32 contentHash) external view returns (uint256) {
        return anchoredPrice[keccak256(abi.encode(listingKeyOf(seller, localId), contentHash))];
    }

    function getSeller(address seller) external view returns (Seller memory) {
        return sellers[seller];
    }

    function getOrder(bytes32 key) external view returns (Order memory) {
        return _orders[key];
    }

    /// @notice Full receipt, including fee snapshot, final timestamps and proof hashes.
    function getReceipt(bytes32 key) external view returns (Order memory) {
        return _orders[key];
    }

    /// @notice Struct-returning getter avoids a large autogenerated tuple getter.
    function orders(bytes32 key) external view returns (Order memory) {
        return _orders[key];
    }

    function claimableOf(address account) external view returns (uint256) {
        return credits[account];
    }

    function isFinalStatus(OrderStatus status) public pure returns (bool) {
        return isReviewableStatus(status) || status == OrderStatus.ReclaimedAfterDisputeTimeout;
    }

    function isReviewableStatus(OrderStatus status) public pure returns (bool) {
        return status == OrderStatus.Released || status == OrderStatus.ResolvedToSeller
            || status == OrderStatus.ResolvedToBuyer || status == OrderStatus.Refunded
            || status == OrderStatus.AutoReleased;
    }

    // Soulbound ERC-721: mint only. No transfers, burns, approvals or callbacks.

    function approve(address, uint256) public pure override {
        revert Soulbound();
    }

    function setApprovalForAll(address, bool) public pure override {
        revert Soulbound();
    }

    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        if (to == address(0) || _ownerOf(tokenId) != address(0)) revert Soulbound();
        return super._update(to, tokenId, auth);
    }

    /// @notice Base64 JSON is generated exclusively from onchain seller state.
    /// @dev completedVolume uses raw USDC token units; no untrusted text enters JSON.
    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        address owner = _requireOwned(tokenId);
        Seller storage seller = sellers[owner];
        string memory identity = string.concat(
            '{"name":"Ubiquitous Global Marketplace Seller #', tokenId.toString(),
            '","description":"Non-transferable seller badge. Onchain records are not identity or authenticity guarantees.",',
            '"seller":"', Strings.toHexString(owner), '",',
            '"profileHash":"', Strings.toHexString(uint256(seller.profileHash), 32), '",',
            '"registeredAt":', seller.registeredAt.toString(), ','
        );
        string memory sales = string.concat(
            '"attributes":[',
            _attribute("completedSales", seller.completedSales), ',',
            _attribute("completedVolume", seller.completedVolume), ',',
            _attribute("disputesResolved", seller.disputesResolved), ','
        );
        string memory reputation = string.concat(
            _attribute("disputesLost", seller.disputesLost), ',',
            _attribute("disputesWon", seller.disputesWon), ',',
            _attribute("ratingSum", seller.ratingSum), ',',
            _attribute("ratingCount", seller.ratingCount), ']}'
        );
        return string.concat(
            "data:application/json;base64,", Base64.encode(bytes(string.concat(identity, sales, reputation)))
        );
    }

    function _attribute(string memory trait, uint256 value) private pure returns (string memory) {
        return string.concat('{"trait_type":"', trait, '","value":', value.toString(), '}');
    }

    function _requireStatus(Order storage order, OrderStatus expected) private view {
        if (order.status != expected) revert InvalidStatus(order.status);
    }

    function _checkWallet(address wallet) private view {
        if (wallet == address(0)) revert ZeroAddress();
        if (wallet == address(this)) revert InvalidAddress();
    }
}
