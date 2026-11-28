// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {UbqMarketplaceTestBase} from "./UbqMarketplace.Base.t.sol";
import {UbqMarketplace} from "../UbqMarketplace.sol";

contract UbqMarketplaceDisputeTest is UbqMarketplaceTestBase {
    bytes32 internal key;

    function _openByBuyer() internal {
        key = _funded(PRICE);
        vm.prank(buyer);
        m.openDispute(OID, buyer, seller);
    }

    function _expectStatusRevert(UbqMarketplace.OrderStatus st) internal {
        vm.expectRevert(abi.encodeWithSelector(UbqMarketplace.InvalidStatus.selector, st));
    }

    // ---------- openDispute ----------

    function test_OpenDisputeByBuyer() public {
        key = _funded(PRICE);
        vm.warp(block.timestamp + 3 days);
        vm.expectEmit(true, true, true, true, address(m));
        emit UbqMarketplace.DisputeOpened(key, seller, buyer, buyer, block.timestamp);
        vm.prank(buyer);
        m.openDispute(OID, buyer, seller);
        UbqMarketplace.Order memory o = m.getOrder(key);
        assertEq(uint8(o.status), uint8(UbqMarketplace.OrderStatus.Disputed));
        assertEq(o.disputedAt, block.timestamp);
        assertEq(m.getSeller(seller).openDisputes, 1);
        // funds stay in escrow
        assertEq(m.totalEscrowed(), PRICE);
    }

    function test_OpenDisputeBySeller() public {
        key = _funded(PRICE);
        vm.expectEmit(true, true, true, true, address(m));
        emit UbqMarketplace.DisputeOpened(key, seller, buyer, seller, block.timestamp);
        vm.prank(seller);
        m.openDispute(OID, buyer, seller);
        assertEq(uint8(_status(key)), uint8(UbqMarketplace.OrderStatus.Disputed));
    }

    function test_RevertOpenDisputeNotPartyOrWrongStatus() public {
        key = _funded(PRICE);
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotParty.selector);
        m.openDispute(OID, buyer, seller);
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotParty.selector);
        m.openDispute(keccak256("nonexistent"), buyer, seller);
        vm.startPrank(buyer);
        m.openDispute(OID, buyer, seller);
        _expectStatusRevert(UbqMarketplace.OrderStatus.Disputed);
        m.openDispute(OID, buyer, seller);
        vm.stopPrank();
    }

    function test_RevertOpenDisputeAfterCompletion() public {
        key = _funded(PRICE);
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);
        vm.prank(buyer);
        _expectStatusRevert(UbqMarketplace.OrderStatus.Released);
        m.openDispute(OID, buyer, seller);
    }

    // ---------- resolveDispute ----------

    function test_ResolveToSellerCreditsSellerAndFee() public {
        _openByBuyer();
        vm.expectEmit(true, true, true, true, address(m));
        emit UbqMarketplace.OrderCompleted(
            key, seller, buyer, UbqMarketplace.OrderStatus.ResolvedToSeller, 98e6, 2e6, block.timestamp
        );
        vm.expectEmit(true, true, true, true, address(m));
        emit UbqMarketplace.DisputeResolved(key, seller, buyer, true, REASON, admin, block.timestamp);
        vm.prank(admin);
        m.resolveDispute(key, true, REASON);
        UbqMarketplace.Order memory o = m.getOrder(key);
        assertEq(uint8(o.status), uint8(UbqMarketplace.OrderStatus.ResolvedToSeller));
        assertEq(o.reasonHash, REASON);
        assertEq(o.resolver, admin);
        assertEq(o.resolvedAt, block.timestamp);
        assertEq(m.claimableOf(seller), 98e6);
        assertEq(m.claimableOf(feeRecipient), 2e6);
        UbqMarketplace.Seller memory s = m.getSeller(seller);
        assertEq(s.completedSales, 1);
        assertEq(s.completedVolume, PRICE);
        assertEq(s.disputesResolved, 1);
        assertEq(s.disputesWon, 1);
        assertEq(s.disputesLost, 0);
        assertEq(s.openDisputes, 0);
        assertEq(m.totalEscrowed(), 0);
    }

    function test_ResolveToBuyerRefundsBuyerAndCountsLoss() public {
        _openByBuyer();
        vm.expectEmit(true, true, true, true, address(m));
        emit UbqMarketplace.OrderRefunded(
            key, seller, buyer, UbqMarketplace.OrderStatus.ResolvedToBuyer, PRICE, block.timestamp
        );
        vm.expectEmit(true, true, true, true, address(m));
        emit UbqMarketplace.DisputeResolved(key, seller, buyer, false, REASON, admin, block.timestamp);
        vm.prank(admin);
        m.resolveDispute(key, false, REASON);
        UbqMarketplace.Order memory o = m.getOrder(key);
        assertEq(uint8(o.status), uint8(UbqMarketplace.OrderStatus.ResolvedToBuyer));
        assertEq(o.reasonHash, REASON);
        assertEq(o.resolver, admin);
        assertEq(m.claimableOf(buyer), PRICE);
        assertEq(m.claimableOf(feeRecipient), 0);
        UbqMarketplace.Seller memory s = m.getSeller(seller);
        assertEq(s.completedSales, 0);
        assertEq(s.completedVolume, 0);
        assertEq(s.disputesResolved, 1);
        assertEq(s.disputesLost, 1);
        assertEq(s.disputesWon, 0);
        assertEq(s.openDisputes, 0);
    }

    function test_RevertResolveNotAdmin() public {
        _openByBuyer();
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotAdmin.selector);
        m.resolveDispute(key, true, REASON);
        vm.prank(seller);
        vm.expectRevert(UbqMarketplace.NotAdmin.selector);
        m.resolveDispute(key, true, REASON);
        vm.prank(buyer);
        vm.expectRevert(UbqMarketplace.NotAdmin.selector);
        m.resolveDispute(key, false, REASON);
    }

    function test_RevertResolveWrongStatus() public {
        key = _funded(PRICE);
        vm.prank(admin);
        _expectStatusRevert(UbqMarketplace.OrderStatus.Funded);
        m.resolveDispute(key, true, REASON);
        vm.prank(admin);
        _expectStatusRevert(UbqMarketplace.OrderStatus.None);
        m.resolveDispute(keccak256("nope"), true, REASON);
    }

    function test_RevertResolveTwice() public {
        _openByBuyer();
        vm.startPrank(admin);
        m.resolveDispute(key, true, REASON);
        _expectStatusRevert(UbqMarketplace.OrderStatus.ResolvedToSeller);
        m.resolveDispute(key, false, REASON);
        vm.stopPrank();
    }

    function test_RevertResolveEmptyReason() public {
        _openByBuyer();
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.EmptyHash.selector);
        m.resolveDispute(key, true, bytes32(0));
    }

    function test_ResolveDeadlineBoundary() public {
        _openByBuyer();
        uint256 t0 = block.timestamp;
        vm.warp(t0 + DIS - 1);
        vm.prank(admin);
        m.resolveDispute(key, true, REASON); // last valid second
        assertEq(uint8(_status(key)), uint8(UbqMarketplace.OrderStatus.ResolvedToSeller));
    }

    function test_RevertResolveAtDeadline() public {
        _openByBuyer();
        vm.warp(block.timestamp + DIS);
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.DisputeDeadlinePassed.selector);
        m.resolveDispute(key, true, REASON);
    }

    // ---------- reclaimAfterDisputeTimeout (admin silent) ----------

    function test_ReclaimAfterDisputeTimeoutBoundary() public {
        _openByBuyer();
        uint256 t0 = block.timestamp;
        vm.warp(t0 + DIS - 1);
        vm.prank(buyer);
        vm.expectRevert(UbqMarketplace.TimeoutNotReached.selector);
        m.reclaimAfterDisputeTimeout(OID, seller);
        vm.warp(t0 + DIS);
        vm.expectEmit(true, true, true, true, address(m));
        emit UbqMarketplace.OrderRefunded(
            key, seller, buyer, UbqMarketplace.OrderStatus.ReclaimedAfterDisputeTimeout, PRICE, t0 + DIS
        );
        vm.prank(buyer);
        m.reclaimAfterDisputeTimeout(OID, seller);
        assertEq(uint8(_status(key)), uint8(UbqMarketplace.OrderStatus.ReclaimedAfterDisputeTimeout));
        assertEq(m.claimableOf(buyer), PRICE);
        assertEq(m.totalEscrowed(), 0);
    }

    function test_ReclaimDoesNotTouchAdjudicatedStats() public {
        _openByBuyer();
        skip(DIS);
        vm.prank(buyer);
        m.reclaimAfterDisputeTimeout(OID, seller);
        UbqMarketplace.Seller memory s = m.getSeller(seller);
        assertEq(s.openDisputes, 0);
        assertEq(s.disputesResolved, 0);
        assertEq(s.disputesLost, 0);
        assertEq(s.disputesWon, 0);
        assertEq(s.completedSales, 0);
    }

    function test_RevertReclaimWrongCallerAndStatus() public {
        key = _funded(PRICE);
        vm.prank(buyer);
        _expectStatusRevert(UbqMarketplace.OrderStatus.Funded);
        m.reclaimAfterDisputeTimeout(OID, seller);
        vm.prank(buyer);
        m.openDispute(OID, buyer, seller);
        skip(DIS);
        vm.prank(seller);
        vm.expectRevert(UbqMarketplace.NotBuyer.selector);
        m.reclaimAfterDisputeTimeout(OID, seller);
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotBuyer.selector);
        m.reclaimAfterDisputeTimeout(OID, seller);
    }

    function test_AdminCannotResolveAfterReclaim() public {
        _openByBuyer();
        skip(DIS);
        vm.prank(buyer);
        m.reclaimAfterDisputeTimeout(OID, seller);
        vm.prank(admin);
        _expectStatusRevert(UbqMarketplace.OrderStatus.ReclaimedAfterDisputeTimeout);
        m.resolveDispute(key, true, REASON);
        vm.prank(buyer);
        _expectStatusRevert(UbqMarketplace.OrderStatus.ReclaimedAfterDisputeTimeout);
        m.reclaimAfterDisputeTimeout(OID, seller);
    }

    // ---------- stats only change on admin rulings ----------

    function test_DisputeStatsUnchangedByNonAdminOutcomes() public {
        _prepSeller();
        bytes32 k1 = _fund(buyer, keccak256("a"), PRICE);
        bytes32 k2 = _fund(buyer, keccak256("b"), PRICE);
        bytes32 k3 = _fund(buyer, keccak256("c"), PRICE);
        vm.prank(buyer);
        m.confirmDelivery(keccak256("a"), seller);
        vm.prank(seller);
        m.refundBuyer(keccak256("b"), buyer);
        skip(REL);
        vm.prank(seller);
        m.collectAfterTimeout(keccak256("c"), buyer);
        UbqMarketplace.Seller memory s = m.getSeller(seller);
        assertEq(s.disputesResolved, 0);
        assertEq(s.disputesLost, 0);
        assertEq(s.disputesWon, 0);
        assertEq(s.openDisputes, 0);
        assertEq(s.completedSales, 2);
        k1;
        k2;
        k3;
    }

    function test_OpenDisputesTrackedThenResolved() public {
        _prepSeller();
        _fund(buyer, keccak256("a"), PRICE);
        bytes32 k2 = _fund(buyer, keccak256("b"), PRICE);
        vm.startPrank(buyer);
        m.openDispute(keccak256("a"), buyer, seller);
        m.openDispute(keccak256("b"), buyer, seller);
        vm.stopPrank();
        assertEq(m.getSeller(seller).openDisputes, 2);
        assertEq(m.getSeller(seller).disputesResolved, 0);
        vm.prank(admin);
        m.resolveDispute(k2, false, REASON);
        assertEq(m.getSeller(seller).openDisputes, 1);
        assertEq(m.getSeller(seller).disputesResolved, 1);
        assertEq(m.getSeller(seller).disputesLost, 1);
    }

    // ---------- anchorReview ----------

    function _review(uint8 r) internal {
        vm.prank(buyer);
        m.anchorReview(key, REVIEW, r);
    }

    function test_ReviewAfterRelease() public {
        key = _funded(PRICE);
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);
        vm.expectEmit(true, true, true, true, address(m));
        emit UbqMarketplace.ReviewAnchored(key, seller, buyer, REVIEW, 5);
        _review(5);
        UbqMarketplace.Order memory o = m.getOrder(key);
        assertEq(o.reviewHash, REVIEW);
        assertEq(o.rating, 5);
        assertEq(m.getSeller(seller).ratingSum, 5);
        assertEq(m.getSeller(seller).ratingCount, 1);
    }

    function test_ReviewAllowedAfterEachReviewableOutcome() public {
        _prepSeller();
        // AutoReleased
        bytes32 kAuto = _fund(buyer, keccak256("auto"), PRICE);
        // Refunded
        bytes32 kRef = _fund(buyer, keccak256("ref"), PRICE);
        // ResolvedToSeller / ResolvedToBuyer
        bytes32 kRs = _fund(buyer, keccak256("rs"), PRICE);
        bytes32 kRb = _fund(buyer, keccak256("rb"), PRICE);
        vm.prank(seller);
        m.refundBuyer(keccak256("ref"), buyer);
        vm.startPrank(buyer);
        m.openDispute(keccak256("rs"), buyer, seller);
        m.openDispute(keccak256("rb"), buyer, seller);
        vm.stopPrank();
        vm.startPrank(admin);
        m.resolveDispute(kRs, true, REASON);
        m.resolveDispute(kRb, false, REASON);
        vm.stopPrank();
        skip(REL);
        vm.prank(seller);
        m.collectAfterTimeout(keccak256("auto"), buyer);
        bytes32[4] memory ks = [kAuto, kRef, kRs, kRb];
        for (uint256 i = 0; i < 4; i++) {
            vm.prank(buyer);
            m.anchorReview(ks[i], REVIEW, uint8(i + 1));
        }
        assertEq(m.getSeller(seller).ratingCount, 4);
        assertEq(m.getSeller(seller).ratingSum, 1 + 2 + 3 + 4);
    }

    function test_RevertReviewAfterDisputeTimeoutReclaim() public {
        _openByBuyer();
        skip(DIS);
        vm.prank(buyer);
        m.reclaimAfterDisputeTimeout(OID, seller);
        vm.prank(buyer);
        _expectStatusRevert(UbqMarketplace.OrderStatus.ReclaimedAfterDisputeTimeout);
        m.anchorReview(key, REVIEW, 1);
        assertEq(m.getSeller(seller).ratingCount, 0);
    }

    function test_RevertReviewWhileFundedOrDisputed() public {
        key = _funded(PRICE);
        vm.prank(buyer);
        _expectStatusRevert(UbqMarketplace.OrderStatus.Funded);
        m.anchorReview(key, REVIEW, 3);
        vm.prank(buyer);
        m.openDispute(OID, buyer, seller);
        vm.prank(buyer);
        _expectStatusRevert(UbqMarketplace.OrderStatus.Disputed);
        m.anchorReview(key, REVIEW, 3);
    }

    function test_RevertReviewOnlyOncePerOrder() public {
        key = _funded(PRICE);
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);
        _review(4);
        vm.prank(buyer);
        vm.expectRevert(UbqMarketplace.AlreadyReviewed.selector);
        m.anchorReview(key, keccak256("other"), 1);
        assertEq(m.getSeller(seller).ratingSum, 4);
        assertEq(m.getSeller(seller).ratingCount, 1);
    }

    function test_RevertReviewNotBuyer() public {
        key = _funded(PRICE);
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);
        vm.prank(seller);
        vm.expectRevert(UbqMarketplace.NotBuyer.selector);
        m.anchorReview(key, REVIEW, 5);
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotBuyer.selector);
        m.anchorReview(key, REVIEW, 5);
        vm.prank(buyer);
        vm.expectRevert(UbqMarketplace.NotBuyer.selector);
        m.anchorReview(keccak256("nonexistent"), REVIEW, 5);
    }

    function test_RevertReviewInvalidRatingAndEmptyHash() public {
        key = _funded(PRICE);
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);
        vm.startPrank(buyer);
        vm.expectRevert(UbqMarketplace.InvalidRating.selector);
        m.anchorReview(key, REVIEW, 0);
        vm.expectRevert(UbqMarketplace.InvalidRating.selector);
        m.anchorReview(key, REVIEW, 6);
        vm.expectRevert(UbqMarketplace.EmptyHash.selector);
        m.anchorReview(key, bytes32(0), 3);
        m.anchorReview(key, REVIEW, 1); // boundary still valid after failed attempts
        vm.stopPrank();
        assertEq(m.getOrder(key).rating, 1);
    }

    function test_IsReviewableAndFinalStatus() public view {
        assertTrue(m.isReviewableStatus(UbqMarketplace.OrderStatus.Released));
        assertTrue(m.isReviewableStatus(UbqMarketplace.OrderStatus.Refunded));
        assertFalse(m.isReviewableStatus(UbqMarketplace.OrderStatus.ReclaimedAfterDisputeTimeout));
        assertTrue(m.isFinalStatus(UbqMarketplace.OrderStatus.ReclaimedAfterDisputeTimeout));
        assertFalse(m.isFinalStatus(UbqMarketplace.OrderStatus.Funded));
        assertFalse(m.isFinalStatus(UbqMarketplace.OrderStatus.Disputed));
        assertFalse(m.isFinalStatus(UbqMarketplace.OrderStatus.None));
    }
}
