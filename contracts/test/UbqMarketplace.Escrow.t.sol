// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {UbqMarketplaceTestBase} from "./UbqMarketplace.Base.t.sol";
import {UbqMarketplace} from "../UbqMarketplace.sol";

/// Standalone ERC-20 that skims 1 unit on transferFrom, to hit the balance-delta check.
contract SkimmingToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount - 1;
        return true;
    }
}

contract UbqMarketplaceEscrowTest is UbqMarketplaceTestBase {
    UbqMarketplace.OrderStatus internal constant S_FUNDED = UbqMarketplace.OrderStatus.Funded;

    // ---------- deposit / fundOrder ----------

    function test_DepositStoresOrderAndPullsUsdc() public {
        _prepSeller();
        vm.warp(1234);
        uint256 balBefore = usdc.balanceOf(buyer);
        bytes32 key = _fund(buyer, OID, 150e6);
        UbqMarketplace.Order memory o = m.getOrder(key);
        assertEq(o.buyer, buyer);
        assertEq(o.seller, seller);
        assertEq(o.orderId, OID);
        assertEq(o.listingId, m.listingKeyOf(seller, LOCAL));
        assertEq(o.listingHash, HASH1);
        assertEq(o.amount, 150e6);
        assertEq(o.feeBps, FEE);
        assertEq(o.feeRecipient, feeRecipient);
        assertEq(uint8(o.status), uint8(S_FUNDED));
        assertEq(o.fundedAt, 1234);
        assertEq(usdc.balanceOf(address(m)), 150e6);
        assertEq(usdc.balanceOf(buyer), balBefore - 150e6);
        assertEq(m.totalEscrowed(), 150e6);
        // all three views agree
        assertEq(m.getReceipt(key).amount, 150e6);
        assertEq(m.orders(key).amount, 150e6);
    }

    function test_DepositEmitsOrderFunded() public {
        _prepSeller();
        bytes32 key = m.orderKey(buyer, seller, OID);
        vm.expectEmit(true, true, true, true, address(m));
        emit UbqMarketplace.OrderFunded(
            key, seller, buyer, OID, m.listingKeyOf(seller, LOCAL), HASH1, PRICE, FEE, feeRecipient, block.timestamp
        );
        _fund(buyer, OID, PRICE);
    }

    function test_FundOrderAliasWorks() public {
        _prepSeller();
        vm.prank(buyer);
        m.fundOrder(OID, seller, LOCAL, HASH1, PRICE);
        assertEq(m.totalEscrowed(), PRICE);
        assertEq(_status(m.orderKey(buyer, seller, OID)) == S_FUNDED ? 1 : 0, 1);
    }

    function test_DepositExactMinimumPriceAccepted() public {
        _prepSeller();
        _fund(buyer, OID, PRICE);
        assertEq(m.totalEscrowed(), PRICE);
    }

    function test_RevertDepositBelowAnchoredPrice() public {
        _prepSeller();
        vm.prank(buyer);
        vm.expectRevert(UbqMarketplace.BelowListingPrice.selector);
        m.deposit(OID, seller, LOCAL, HASH1, PRICE - 1);
    }

    function test_OldVersionPurchasableAtOldPrice() public {
        _prepSeller();
        _anchor(seller, LOCAL, HASH2, PRICE * 10);
        _fund(buyer, OID, PRICE); // HASH1 still at PRICE
        vm.prank(buyer);
        vm.expectRevert(UbqMarketplace.BelowListingPrice.selector);
        m.deposit(keccak256("o2"), seller, LOCAL, HASH2, PRICE);
    }

    function test_RevertDepositValidation() public {
        _prepSeller();
        vm.startPrank(buyer);
        vm.expectRevert(UbqMarketplace.ZeroAmount.selector);
        m.deposit(OID, seller, LOCAL, HASH1, 0);
        vm.expectRevert(UbqMarketplace.NotRegistered.selector);
        m.deposit(OID, seller2, LOCAL, HASH1, PRICE);
        vm.expectRevert(UbqMarketplace.EmptyHash.selector);
        m.deposit(OID, seller, LOCAL, bytes32(0), PRICE);
        vm.expectRevert(UbqMarketplace.ListingNotAnchored.selector);
        m.deposit(OID, seller, LOCAL, HASH2, PRICE);
        vm.expectRevert(UbqMarketplace.ListingNotAnchored.selector);
        m.deposit(OID, seller, keccak256("unknown"), HASH1, PRICE);
        vm.stopPrank();
    }

    function test_RevertDepositSelfPurchase() public {
        _prepSeller();
        usdc.mint(seller, PRICE);
        vm.startPrank(seller);
        usdc.approve(address(m), PRICE);
        vm.expectRevert(UbqMarketplace.SelfPurchase.selector);
        m.deposit(OID, seller, LOCAL, HASH1, PRICE);
        vm.stopPrank();
    }

    function test_RevertDepositDuplicateOrder() public {
        _prepSeller();
        _fund(buyer, OID, PRICE);
        vm.prank(buyer);
        vm.expectRevert(UbqMarketplace.OrderAlreadyExists.selector);
        m.deposit(OID, seller, LOCAL, HASH1, PRICE);
    }

    function test_ThirdPartyCannotBlockOrderIdOfAnotherBuyer() public {
        _prepSeller();
        _fund(buyer2, OID, PRICE); // buyer2 uses same orderId first
        _fund(buyer, OID, PRICE); // buyer still can
        assertEq(m.totalEscrowed(), 2 * PRICE);
    }

    function test_RevertDepositWithoutAllowanceOrBalance() public {
        _prepSeller();
        vm.prank(other);
        vm.expectRevert();
        m.deposit(OID, seller, LOCAL, HASH1, PRICE);
    }

    function test_RevertDepositFeeOnTransferToken() public {
        SkimmingToken sk = new SkimmingToken();
        UbqMarketplace m2 = new UbqMarketplace(address(sk), feeRecipient, admin, FEE, REL, DIS);
        vm.startPrank(seller);
        m2.registerSeller(PROFILE);
        m2.anchorListing(LOCAL, HASH1, PRICE);
        vm.stopPrank();
        sk.mint(buyer, PRICE);
        vm.startPrank(buyer);
        sk.approve(address(m2), PRICE);
        vm.expectRevert(abi.encodeWithSelector(UbqMarketplace.TokenAmountMismatch.selector, PRICE, PRICE - 1));
        m2.deposit(OID, seller, LOCAL, HASH1, PRICE);
        vm.stopPrank();
        assertEq(m2.totalEscrowed(), 0);
    }

    // ---------- confirmDelivery ----------

    function test_ConfirmDeliveryCreditsSellerAndFee() public {
        bytes32 key = _funded(PRICE);
        vm.warp(block.timestamp + 1 days);
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);
        UbqMarketplace.Order memory o = m.getOrder(key);
        assertEq(uint8(o.status), uint8(UbqMarketplace.OrderStatus.Released));
        assertEq(o.resolvedAt, block.timestamp);
        assertEq(m.claimableOf(seller), 98e6);
        assertEq(m.claimableOf(feeRecipient), 2e6);
        assertEq(m.credits(seller), 98e6);
        assertEq(m.totalEscrowed(), 0);
        assertEq(m.totalCredits(), PRICE);
        UbqMarketplace.Seller memory s = m.getSeller(seller);
        assertEq(s.completedSales, 1);
        assertEq(s.completedVolume, PRICE);
        // USDC has not moved yet (pull payments)
        assertEq(usdc.balanceOf(address(m)), PRICE);
    }

    function test_ConfirmDeliveryEmitsEvent() public {
        bytes32 key = _funded(PRICE);
        vm.expectEmit(true, true, true, true, address(m));
        emit UbqMarketplace.OrderCompleted(
            key, seller, buyer, UbqMarketplace.OrderStatus.Released, 98e6, 2e6, block.timestamp
        );
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);
    }

    function test_RevertConfirmDeliveryWrongCaller() public {
        _funded(PRICE);
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotBuyer.selector);
        m.confirmDelivery(OID, seller);
        vm.prank(seller); // seller is not the buyer
        vm.expectRevert(UbqMarketplace.NotBuyer.selector);
        m.confirmDelivery(OID, seller);
    }

    function test_RevertConfirmDeliveryWrongStatus() public {
        _funded(PRICE);
        vm.startPrank(buyer);
        m.confirmDelivery(OID, seller);
        vm.expectRevert(
            abi.encodeWithSelector(UbqMarketplace.InvalidStatus.selector, UbqMarketplace.OrderStatus.Released)
        );
        m.confirmDelivery(OID, seller);
        vm.stopPrank();
    }

    // ---------- refundBuyer ----------

    function test_RefundBuyerCreditsBuyerNoFee() public {
        bytes32 key = _funded(PRICE);
        vm.expectEmit(true, true, true, true, address(m));
        emit UbqMarketplace.OrderRefunded(key, seller, buyer, UbqMarketplace.OrderStatus.Refunded, PRICE, block.timestamp);
        vm.prank(seller);
        m.refundBuyer(OID, buyer);
        assertEq(uint8(_status(key)), uint8(UbqMarketplace.OrderStatus.Refunded));
        assertEq(m.claimableOf(buyer), PRICE);
        assertEq(m.claimableOf(feeRecipient), 0);
        assertEq(m.totalEscrowed(), 0);
        assertEq(m.totalCredits(), PRICE);
        UbqMarketplace.Seller memory s = m.getSeller(seller);
        assertEq(s.completedSales, 0);
        assertEq(s.completedVolume, 0);
    }

    function test_RevertRefundBuyerWrongCallerAndStatus() public {
        _funded(PRICE);
        vm.prank(buyer);
        vm.expectRevert(UbqMarketplace.NotSeller.selector);
        m.refundBuyer(OID, buyer);
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotSeller.selector);
        m.refundBuyer(OID, buyer);
        vm.startPrank(seller);
        m.refundBuyer(OID, buyer);
        vm.expectRevert(
            abi.encodeWithSelector(UbqMarketplace.InvalidStatus.selector, UbqMarketplace.OrderStatus.Refunded)
        );
        m.refundBuyer(OID, buyer);
        vm.stopPrank();
    }

    // ---------- collectAfterTimeout ----------

    function test_CollectAfterTimeoutBoundary() public {
        bytes32 key = _funded(PRICE);
        uint256 t0 = block.timestamp;
        vm.warp(t0 + REL - 1);
        vm.prank(seller);
        vm.expectRevert(UbqMarketplace.TimeoutNotReached.selector);
        m.collectAfterTimeout(OID, buyer);
        vm.warp(t0 + REL);
        vm.expectEmit(true, true, true, true, address(m));
        emit UbqMarketplace.OrderCompleted(
            key, seller, buyer, UbqMarketplace.OrderStatus.AutoReleased, 98e6, 2e6, t0 + REL
        );
        vm.prank(seller);
        m.collectAfterTimeout(OID, buyer);
        assertEq(uint8(_status(key)), uint8(UbqMarketplace.OrderStatus.AutoReleased));
        assertEq(m.claimableOf(seller), 98e6);
        assertEq(m.claimableOf(feeRecipient), 2e6);
        assertEq(m.getSeller(seller).completedSales, 1);
    }

    function test_RevertCollectAfterTimeoutWrongCallerAndStatus() public {
        _funded(PRICE);
        skip(REL);
        vm.prank(buyer);
        vm.expectRevert(UbqMarketplace.NotSeller.selector);
        m.collectAfterTimeout(OID, buyer);
        vm.startPrank(seller);
        m.collectAfterTimeout(OID, buyer);
        vm.expectRevert(
            abi.encodeWithSelector(UbqMarketplace.InvalidStatus.selector, UbqMarketplace.OrderStatus.AutoReleased)
        );
        m.collectAfterTimeout(OID, buyer);
        vm.stopPrank();
    }

    function test_CannotCollectDisputedOrder() public {
        _funded(PRICE);
        vm.prank(buyer);
        m.openDispute(OID, buyer, seller);
        skip(REL);
        vm.prank(seller);
        vm.expectRevert(
            abi.encodeWithSelector(UbqMarketplace.InvalidStatus.selector, UbqMarketplace.OrderStatus.Disputed)
        );
        m.collectAfterTimeout(OID, buyer);
    }

    // ---------- claim ----------

    function test_ClaimToOtherAddressZeroesCredit() public {
        _funded(PRICE);
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);
        address dest = makeAddr("dest");
        vm.expectEmit(true, true, false, true, address(m));
        emit UbqMarketplace.Claimed(seller, dest, 98e6);
        vm.prank(seller);
        m.claim(dest);
        assertEq(usdc.balanceOf(dest), 98e6);
        assertEq(m.claimableOf(seller), 0);
        assertEq(m.totalCredits(), 2e6);
        vm.prank(feeRecipient);
        m.claim(feeRecipient);
        assertEq(usdc.balanceOf(feeRecipient), 2e6);
        assertEq(m.totalCredits(), 0);
        assertEq(usdc.balanceOf(address(m)), 0);
    }

    function test_BuyerClaimsRefund() public {
        uint256 before_ = usdc.balanceOf(buyer);
        _funded(PRICE);
        vm.prank(seller);
        m.refundBuyer(OID, buyer);
        vm.prank(buyer);
        m.claim(buyer);
        assertEq(usdc.balanceOf(buyer), before_);
    }

    function test_RevertClaimNothingZeroAndSelf() public {
        vm.prank(seller);
        vm.expectRevert(UbqMarketplace.NothingToClaim.selector);
        m.claim(seller);
        vm.prank(seller);
        vm.expectRevert(UbqMarketplace.ZeroAddress.selector);
        m.claim(address(0));
        vm.prank(seller);
        vm.expectRevert(UbqMarketplace.InvalidAddress.selector);
        m.claim(address(m));
    }

    function test_RevertClaimTwice() public {
        _funded(PRICE);
        vm.prank(seller);
        m.refundBuyer(OID, buyer);
        vm.startPrank(buyer);
        m.claim(buyer);
        vm.expectRevert(UbqMarketplace.NothingToClaim.selector);
        m.claim(buyer);
        vm.stopPrank();
    }

    function test_OnlyOwnCreditCanBeClaimed() public {
        _funded(PRICE);
        vm.prank(seller);
        m.refundBuyer(OID, buyer);
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NothingToClaim.selector);
        m.claim(other);
        assertEq(m.claimableOf(buyer), PRICE);
    }

    // ---------- fee snapshot ----------

    function test_FeeSnapshotUnaffectedByLaterSetFee() public {
        bytes32 key = _funded(PRICE);
        vm.prank(admin);
        m.setFee(500);
        vm.prank(admin);
        m.setFeeRecipient(makeAddr("newRecipient"));
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);
        assertEq(m.getOrder(key).feeBps, FEE);
        assertEq(m.claimableOf(seller), 98e6);
        assertEq(m.claimableOf(feeRecipient), 2e6); // old recipient still paid
        assertEq(m.claimableOf(makeAddr("newRecipient")), 0);
        // a new order picks up the new fee
        bytes32 key2 = _fund(buyer, keccak256("o2"), PRICE);
        assertEq(m.getOrder(key2).feeBps, 500);
    }

    function test_ZeroFeeCreditsAllToSeller() public {
        vm.prank(admin);
        m.setFee(0);
        _funded(PRICE);
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);
        assertEq(m.claimableOf(seller), PRICE);
        assertEq(m.claimableOf(feeRecipient), 0);
    }
}
