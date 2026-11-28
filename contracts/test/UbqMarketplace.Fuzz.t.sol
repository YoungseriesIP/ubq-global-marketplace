// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {UbqMarketplaceTestBase} from "./UbqMarketplace.Base.t.sol";
import {UbqMarketplace} from "../UbqMarketplace.sol";

contract UbqMarketplaceFuzzTest is UbqMarketplaceTestBase {
    function testFuzz_CompletionSplitsAmountExactly(uint256 amount, uint256 feeBps) public {
        amount = bound(amount, PRICE, 1e15 * 1e6);
        feeBps = bound(feeBps, 0, 500);
        vm.prank(admin);
        m.setFee(feeBps);
        usdc.mint(buyer, amount);
        _prepSeller();
        bytes32 key = _fund(buyer, OID, amount);
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);

        uint256 expectedFee = amount * feeBps / 10_000;
        assertEq(m.claimableOf(feeRecipient), expectedFee);
        assertEq(m.claimableOf(seller), amount - expectedFee);
        assertEq(m.claimableOf(seller) + m.claimableOf(feeRecipient), amount);
        assertLe(expectedFee, amount * 500 / 10_000);
        assertEq(m.getOrder(key).feeBps, feeBps);
        assertEq(m.getSeller(seller).completedVolume, amount);
        assertEq(usdc.balanceOf(address(m)), m.totalEscrowed() + m.totalCredits());
    }

    function testFuzz_FeeSnapshotIgnoresLaterFee(uint256 feeAtFund, uint256 laterFee, uint256 amount) public {
        feeAtFund = bound(feeAtFund, 0, 500);
        laterFee = bound(laterFee, 0, 500);
        amount = bound(amount, PRICE, 1e18);
        usdc.mint(buyer, amount);
        vm.prank(admin);
        m.setFee(feeAtFund);
        _prepSeller();
        _fund(buyer, OID, amount);
        vm.prank(admin);
        m.setFee(laterFee);
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);
        assertEq(m.claimableOf(feeRecipient), amount * feeAtFund / 10_000);
    }

    function testFuzz_DepositEnforcesAnchoredMinimum(uint256 price, uint256 amount) public {
        price = bound(price, 1, 1e12 * 1e6);
        amount = bound(amount, 1, 2e12 * 1e6);
        usdc.mint(buyer, 2e12 * 1e6);
        _register(seller);
        _anchor(seller, LOCAL, HASH1, price);
        vm.prank(buyer);
        if (amount < price) {
            vm.expectRevert(UbqMarketplace.BelowListingPrice.selector);
            m.deposit(OID, seller, LOCAL, HASH1, amount);
        } else {
            m.deposit(OID, seller, LOCAL, HASH1, amount);
            assertEq(m.totalEscrowed(), amount);
            assertEq(usdc.balanceOf(address(m)), amount);
        }
    }

    function testFuzz_RefundReturnsExactAmount(uint256 amount) public {
        amount = bound(amount, PRICE, 1e18);
        usdc.mint(buyer, amount);
        _prepSeller();
        uint256 before_ = usdc.balanceOf(buyer);
        _fund(buyer, OID, amount);
        vm.prank(seller);
        m.refundBuyer(OID, buyer);
        vm.prank(buyer);
        m.claim(buyer);
        assertEq(usdc.balanceOf(buyer), before_);
        assertEq(usdc.balanceOf(address(m)), 0);
    }

    function testFuzz_CollectAfterTimeoutBoundary(uint256 elapsed) public {
        elapsed = bound(elapsed, 0, 200 days);
        _funded(PRICE);
        skip(elapsed);
        vm.prank(seller);
        if (elapsed < REL) {
            vm.expectRevert(UbqMarketplace.TimeoutNotReached.selector);
        }
        m.collectAfterTimeout(OID, buyer);
    }

    function testFuzz_ReclaimAndResolveAreMutuallyExclusiveByTime(uint256 elapsed) public {
        elapsed = bound(elapsed, 0, 60 days);
        bytes32 key = _funded(PRICE);
        vm.prank(seller);
        m.openDispute(OID, buyer, seller);
        skip(elapsed);
        if (elapsed < DIS) {
            vm.prank(buyer);
            vm.expectRevert(UbqMarketplace.TimeoutNotReached.selector);
            m.reclaimAfterDisputeTimeout(OID, seller);
            vm.prank(admin);
            m.resolveDispute(key, elapsed % 2 == 0, REASON);
        } else {
            vm.prank(admin);
            vm.expectRevert(UbqMarketplace.DisputeDeadlinePassed.selector);
            m.resolveDispute(key, true, REASON);
            vm.prank(buyer);
            m.reclaimAfterDisputeTimeout(OID, seller);
        }
        assertEq(m.totalEscrowed(), 0);
        assertEq(m.totalCredits(), PRICE);
    }

    function testFuzz_RatingRange(uint8 rating) public {
        bytes32 key = _funded(PRICE);
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);
        vm.prank(buyer);
        if (rating < 1 || rating > 5) {
            vm.expectRevert(UbqMarketplace.InvalidRating.selector);
            m.anchorReview(key, REVIEW, rating);
        } else {
            m.anchorReview(key, REVIEW, rating);
            assertEq(m.getSeller(seller).ratingSum, rating);
        }
    }

    function testFuzz_ConstructorFeeCap(uint256 feeBps) public {
        feeBps = bound(feeBps, 0, 100_000);
        if (feeBps > 500) {
            vm.expectRevert(abi.encodeWithSelector(UbqMarketplace.FeeTooHigh.selector, feeBps, 500));
        }
        new UbqMarketplace(address(usdc), feeRecipient, admin, feeBps, REL, DIS);
    }

    function testFuzz_SetFeeCap(uint256 feeBps) public {
        vm.prank(admin);
        if (feeBps > 500) {
            vm.expectRevert(abi.encodeWithSelector(UbqMarketplace.FeeTooHigh.selector, feeBps, 500));
        }
        m.setFee(feeBps);
    }

    function testFuzz_ConstructorTimeouts(uint256 rel, uint256 dis) public {
        rel = bound(rel, 0, 200 days);
        dis = bound(dis, 0, 100 days);
        bool ok = rel >= 1 days && rel <= 90 days && dis >= 1 days && dis <= 30 days;
        if (!ok) {
            vm.expectRevert(abi.encodeWithSelector(UbqMarketplace.InvalidTimeout.selector, rel, dis));
        }
        new UbqMarketplace(address(usdc), feeRecipient, admin, FEE, rel, dis);
    }

    function testFuzz_ListingNamespaceIsolation(address a, address b, bytes32 localId) public {
        vm.assume(a != b && a != address(0) && b != address(0));
        assertNotEq(m.listingKeyOf(a, localId), m.listingKeyOf(b, localId));
    }

    function testFuzz_AnotherSellerCannotHijackLocalId(bytes32 localId, uint256 p1, uint256 p2) public {
        p1 = bound(p1, 1, 1e12);
        p2 = bound(p2, 1, 1e12);
        _register(seller);
        _register(seller2);
        _anchor(seller2, localId, HASH1, p2);
        _anchor(seller, localId, HASH1, p1);
        assertEq(m.listingPriceOf(seller, localId, HASH1), p1);
        assertEq(m.listingPriceOf(seller2, localId, HASH1), p2);
    }
}
