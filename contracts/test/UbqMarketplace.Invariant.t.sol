// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {UbqMarketplaceTestBase} from "./UbqMarketplace.Base.t.sol";
import {UbqMarketplace} from "../UbqMarketplace.sol";
import {MockERC20} from "../test-helpers/MockERC20.sol";

contract UbqMarketplaceHandler is Test {
    UbqMarketplace public m;
    MockERC20 public usdc;
    address public admin;
    address[] public buyers;
    address[] public sellers;

    struct Rec {
        address buyer;
        address seller;
        bytes32 orderId;
    }

    Rec[] public recs;
    uint256 public nonce;
    uint256 public donated;

    bytes32 internal constant LOCAL = keccak256("local");
    bytes32 internal constant HASH = keccak256("hash");

    constructor(UbqMarketplace _m, MockERC20 _usdc, address _admin) {
        m = _m;
        usdc = _usdc;
        admin = _admin;
        for (uint256 i = 0; i < 3; i++) {
            address b = makeAddr(string.concat("hb", vm.toString(i)));
            buyers.push(b);
            usdc.mint(b, 1e15);
            vm.prank(b);
            usdc.approve(address(m), type(uint256).max);
        }
        for (uint256 i = 0; i < 2; i++) {
            address s = makeAddr(string.concat("hs", vm.toString(i)));
            sellers.push(s);
            vm.startPrank(s);
            m.registerSeller(keccak256("p"));
            m.anchorListing(LOCAL, HASH, 1);
            vm.stopPrank();
        }
    }

    function recCount() external view returns (uint256) {
        return recs.length;
    }

    function _pick(uint256 seed) internal view returns (Rec memory r, bool ok) {
        if (recs.length == 0) return (r, false);
        return (recs[seed % recs.length], true);
    }

    function _st(Rec memory r) internal view returns (UbqMarketplace.OrderStatus) {
        return m.getOrder(m.orderKey(r.buyer, r.seller, r.orderId)).status;
    }

    function fund(uint256 bSeed, uint256 sSeed, uint256 amount) external {
        address b = buyers[bSeed % buyers.length];
        address s = sellers[sSeed % sellers.length];
        amount = bound(amount, 1, 1e9);
        bytes32 id = bytes32(++nonce);
        vm.prank(b);
        m.deposit(id, s, LOCAL, HASH, amount);
        recs.push(Rec(b, s, id));
    }

    function confirm(uint256 seed) external {
        (Rec memory r, bool ok) = _pick(seed);
        if (!ok || _st(r) != UbqMarketplace.OrderStatus.Funded) return;
        vm.prank(r.buyer);
        m.confirmDelivery(r.orderId, r.seller);
    }

    function refund(uint256 seed) external {
        (Rec memory r, bool ok) = _pick(seed);
        if (!ok || _st(r) != UbqMarketplace.OrderStatus.Funded) return;
        vm.prank(r.seller);
        m.refundBuyer(r.orderId, r.buyer);
    }

    function collect(uint256 seed) external {
        (Rec memory r, bool ok) = _pick(seed);
        if (!ok || _st(r) != UbqMarketplace.OrderStatus.Funded) return;
        skip(m.releaseTimeout());
        vm.prank(r.seller);
        m.collectAfterTimeout(r.orderId, r.buyer);
    }

    function dispute(uint256 seed, bool bySeller) external {
        (Rec memory r, bool ok) = _pick(seed);
        if (!ok || _st(r) != UbqMarketplace.OrderStatus.Funded) return;
        vm.prank(bySeller ? r.seller : r.buyer);
        m.openDispute(r.orderId, r.buyer, r.seller);
    }

    function resolve(uint256 seed, bool toSeller) external {
        (Rec memory r, bool ok) = _pick(seed);
        if (!ok || _st(r) != UbqMarketplace.OrderStatus.Disputed) return;
        bytes32 key = m.orderKey(r.buyer, r.seller, r.orderId);
        if (block.timestamp >= m.getOrder(key).disputedAt + m.disputeTimeout()) return;
        vm.prank(admin);
        m.resolveDispute(key, toSeller, keccak256("r"));
    }

    function reclaim(uint256 seed) external {
        (Rec memory r, bool ok) = _pick(seed);
        if (!ok || _st(r) != UbqMarketplace.OrderStatus.Disputed) return;
        bytes32 key = m.orderKey(r.buyer, r.seller, r.orderId);
        uint256 t = m.getOrder(key).disputedAt + m.disputeTimeout();
        if (block.timestamp < t) vm.warp(t);
        vm.prank(r.buyer);
        m.reclaimAfterDisputeTimeout(r.orderId, r.seller);
    }

    function claim(uint256 seed, uint256 who) external {
        address[] memory all = _everyone();
        address a = all[who % all.length];
        if (m.credits(a) == 0) return;
        vm.prank(a);
        m.claim(a);
    }

    function setFee(uint256 f) external {
        vm.prank(admin);
        m.setFee(bound(f, 0, 500));
    }

    function warp(uint256 dt) external {
        skip(bound(dt, 0, 20 days));
    }

    function donate(uint256 amount) external {
        amount = bound(amount, 1, 1e6);
        usdc.mint(address(m), amount);
        donated += amount;
    }

    function _everyone() internal view returns (address[] memory all) {
        all = new address[](buyers.length + sellers.length + 1);
        for (uint256 i = 0; i < buyers.length; i++) all[i] = buyers[i];
        for (uint256 i = 0; i < sellers.length; i++) all[buyers.length + i] = sellers[i];
        all[all.length - 1] = m.feeRecipient();
    }

    // ---- views for invariants ----
    function sumOpenEscrow() external view returns (uint256 sum) {
        for (uint256 i = 0; i < recs.length; i++) {
            Rec memory r = recs[i];
            UbqMarketplace.Order memory o = m.getOrder(m.orderKey(r.buyer, r.seller, r.orderId));
            if (o.status == UbqMarketplace.OrderStatus.Funded || o.status == UbqMarketplace.OrderStatus.Disputed) {
                sum += o.amount;
            }
        }
    }

    function sumCredits() external view returns (uint256 sum) {
        address[] memory all = _everyone();
        for (uint256 i = 0; i < all.length; i++) sum += m.credits(all[i]);
    }

    function disputedCount(address s) external view returns (uint256 n) {
        for (uint256 i = 0; i < recs.length; i++) {
            Rec memory r = recs[i];
            if (r.seller == s && _st(r) == UbqMarketplace.OrderStatus.Disputed) n++;
        }
    }

    function sellerAt(uint256 i) external view returns (address) {
        return sellers[i];
    }
}

contract UbqMarketplaceInvariantTest is UbqMarketplaceTestBase {
    UbqMarketplaceHandler internal h;

    function setUp() public override {
        super.setUp();
        h = new UbqMarketplaceHandler(m, usdc, admin);
        targetContract(address(h));
        bytes4[] memory sel = new bytes4[](11);
        sel[0] = h.fund.selector;
        sel[1] = h.confirm.selector;
        sel[2] = h.refund.selector;
        sel[3] = h.collect.selector;
        sel[4] = h.dispute.selector;
        sel[5] = h.resolve.selector;
        sel[6] = h.reclaim.selector;
        sel[7] = h.claim.selector;
        sel[8] = h.setFee.selector;
        sel[9] = h.warp.selector;
        sel[10] = h.donate.selector;
        targetSelector(FuzzSelector({addr: address(h), selectors: sel}));
    }

    /// USDC balance == escrow + credits (+ unsolicited donations)
    function invariant_BalanceEqualsEscrowPlusCredits() public view {
        assertEq(usdc.balanceOf(address(m)), m.totalEscrowed() + m.totalCredits() + h.donated());
    }

    function invariant_TotalEscrowedMatchesOpenOrders() public view {
        assertEq(m.totalEscrowed(), h.sumOpenEscrow());
    }

    function invariant_TotalCreditsMatchesAccountCredits() public view {
        assertEq(m.totalCredits(), h.sumCredits());
    }

    function invariant_OpenDisputesMatchDisputedOrders() public view {
        for (uint256 i = 0; i < 2; i++) {
            address s = h.sellerAt(i);
            assertEq(m.getSeller(s).openDisputes, h.disputedCount(s));
        }
    }

    function invariant_DisputeStatsConsistent() public view {
        for (uint256 i = 0; i < 2; i++) {
            UbqMarketplace.Seller memory s = m.getSeller(h.sellerAt(i));
            assertEq(s.disputesResolved, s.disputesWon + s.disputesLost);
        }
    }
}
