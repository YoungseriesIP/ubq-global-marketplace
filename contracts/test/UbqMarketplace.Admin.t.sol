// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {UbqMarketplaceTestBase} from "./UbqMarketplace.Base.t.sol";
import {UbqMarketplace} from "../UbqMarketplace.sol";

contract UbqMarketplaceAdminTest is UbqMarketplaceTestBase {
    // ---------- setFee ----------

    function test_SetFeeHappyAndEvent() public {
        vm.expectEmit(false, false, false, true, address(m));
        emit UbqMarketplace.FeeUpdated(FEE, 500);
        vm.prank(admin);
        m.setFee(500);
        assertEq(m.feeBps(), 500);
        vm.prank(admin);
        m.setFee(0);
        assertEq(m.feeBps(), 0);
    }

    function test_RevertSetFee() public {
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(UbqMarketplace.FeeTooHigh.selector, 501, 500));
        m.setFee(501);
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotAdmin.selector);
        m.setFee(100);
    }

    // ---------- setFeeRecipient ----------

    function test_SetFeeRecipient() public {
        address nr = makeAddr("nr");
        vm.expectEmit(true, true, false, true, address(m));
        emit UbqMarketplace.FeeRecipientUpdated(feeRecipient, nr);
        vm.prank(admin);
        m.setFeeRecipient(nr);
        assertEq(m.feeRecipient(), nr);
    }

    function test_RevertSetFeeRecipient() public {
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.ZeroAddress.selector);
        m.setFeeRecipient(address(0));
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.InvalidAddress.selector);
        m.setFeeRecipient(address(m));
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotAdmin.selector);
        m.setFeeRecipient(other);
    }

    // ---------- setPauser ----------

    function test_SetPauser() public {
        address np = makeAddr("np");
        vm.expectEmit(true, true, false, true, address(m));
        emit UbqMarketplace.PauserUpdated(admin, np);
        vm.prank(admin);
        m.setPauser(np);
        assertEq(m.pauser(), np);
        // old pauser (admin) can no longer pause
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.NotPauser.selector);
        m.pause();
        vm.prank(np);
        m.pause();
        assertTrue(m.paused());
    }

    function test_RevertSetPauser() public {
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.ZeroAddress.selector);
        m.setPauser(address(0));
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.InvalidAddress.selector);
        m.setPauser(address(m));
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotAdmin.selector);
        m.setPauser(other);
    }

    // ---------- two-step admin ----------

    function test_TwoStepAdminTransfer() public {
        address na = makeAddr("newAdmin");
        vm.expectEmit(true, true, false, true, address(m));
        emit UbqMarketplace.AdminTransferProposed(admin, na);
        vm.prank(admin);
        m.proposeAdmin(na);
        assertEq(m.pendingAdmin(), na);
        assertEq(m.admin(), admin); // not yet
        vm.expectEmit(true, true, false, true, address(m));
        emit UbqMarketplace.AdminTransferred(admin, na);
        vm.prank(na);
        m.acceptAdmin();
        assertEq(m.admin(), na);
        assertEq(m.pendingAdmin(), address(0));
        assertEq(m.pauser(), admin); // pauser unchanged by handover
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.NotAdmin.selector);
        m.setFee(1);
        vm.prank(na);
        m.setFee(1);
    }

    function test_RevertAdminTransfer() public {
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.ZeroAddress.selector);
        m.proposeAdmin(address(0));
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.InvalidAddress.selector);
        m.proposeAdmin(address(m));
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.SameAdmin.selector);
        m.proposeAdmin(admin);
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotAdmin.selector);
        m.proposeAdmin(other);
        // accept without proposal / by wrong address
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotPendingAdmin.selector);
        m.acceptAdmin();
        vm.prank(admin);
        m.proposeAdmin(makeAddr("na"));
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotPendingAdmin.selector);
        m.acceptAdmin();
        // pendingAdmin = 0 must not let address(0)... accept by anyone else still reverts; old admin cannot accept
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.NotPendingAdmin.selector);
        m.acceptAdmin();
    }

    function test_ProposalCanBeOverwrittenAndOldProposeeCannotAccept() public {
        address a1 = makeAddr("a1");
        address a2 = makeAddr("a2");
        vm.startPrank(admin);
        m.proposeAdmin(a1);
        m.proposeAdmin(a2);
        vm.stopPrank();
        vm.prank(a1);
        vm.expectRevert(UbqMarketplace.NotPendingAdmin.selector);
        m.acceptAdmin();
        vm.prank(a2);
        m.acceptAdmin();
        assertEq(m.admin(), a2);
    }

    function test_AcceptAdminWithNoPendingCannotBeCalledByZeroLikeCaller() public {
        // with pendingAdmin == 0 nobody (non-zero msg.sender) can accept
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.NotPendingAdmin.selector);
        m.acceptAdmin();
    }

    // ---------- pause ----------

    function test_PauseUnpauseAndEvents() public {
        vm.expectEmit(true, false, false, true, address(m));
        emit UbqMarketplace.Paused(admin);
        vm.prank(admin);
        m.pause();
        assertTrue(m.paused());
        vm.expectEmit(true, false, false, true, address(m));
        emit UbqMarketplace.Unpaused(admin);
        vm.prank(admin);
        m.unpause();
        assertFalse(m.paused());
    }

    function test_RevertPauseUnpause() public {
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotPauser.selector);
        m.pause();
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.NotPaused.selector);
        m.unpause();
        vm.startPrank(admin);
        m.pause();
        vm.expectRevert(UbqMarketplace.AlreadyPaused.selector);
        m.pause();
        vm.stopPrank();
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotPauser.selector);
        m.unpause();
    }

    function test_PauseBlocksNewActivityOnly() public {
        _prepSeller();
        vm.prank(admin);
        m.pause();

        vm.prank(seller2);
        vm.expectRevert(UbqMarketplace.ActivityPaused.selector);
        m.registerSeller(PROFILE);

        vm.prank(seller);
        vm.expectRevert(UbqMarketplace.ActivityPaused.selector);
        m.anchorListing(keccak256("l2"), HASH2, PRICE);

        vm.prank(buyer);
        vm.expectRevert(UbqMarketplace.ActivityPaused.selector);
        m.deposit(OID, seller, LOCAL, HASH1, PRICE);

        vm.prank(buyer);
        vm.expectRevert(UbqMarketplace.ActivityPaused.selector);
        m.fundOrder(OID, seller, LOCAL, HASH1, PRICE);

        // unpause restores
        vm.prank(admin);
        m.unpause();
        _fund(buyer, OID, PRICE);
    }

    function test_PauseDoesNotBlockExits() public {
        _prepSeller();
        bytes32 kConfirm = _fund(buyer, keccak256("confirm"), PRICE);
        bytes32 kRefund = _fund(buyer, keccak256("refund"), PRICE);
        bytes32 kCollect = _fund(buyer, keccak256("collect"), PRICE);
        bytes32 kRes = _fund(buyer, keccak256("res"), PRICE);
        bytes32 kRecl = _fund(buyer, keccak256("recl"), PRICE);

        vm.prank(admin);
        m.pause();

        vm.startPrank(buyer);
        m.confirmDelivery(keccak256("confirm"), seller);
        m.openDispute(keccak256("res"), buyer, seller);
        m.openDispute(keccak256("recl"), buyer, seller);
        vm.stopPrank();

        vm.prank(seller);
        m.refundBuyer(keccak256("refund"), buyer);

        vm.prank(admin);
        m.resolveDispute(kRes, false, REASON);

        // review while paused
        vm.prank(buyer);
        m.anchorReview(kConfirm, REVIEW, 5);
        vm.prank(buyer);
        m.anchorReview(kRefund, REVIEW, 2);

        skip(REL > DIS ? REL : DIS);
        vm.prank(seller);
        m.collectAfterTimeout(keccak256("collect"), buyer);
        vm.prank(buyer);
        m.reclaimAfterDisputeTimeout(keccak256("recl"), seller);

        // claim while paused
        vm.prank(seller);
        m.claim(seller);
        vm.prank(buyer);
        m.claim(buyer);
        vm.prank(feeRecipient);
        m.claim(feeRecipient);
        assertEq(m.totalCredits(), 0);
        assertEq(m.totalEscrowed(), 0);
        assertEq(usdc.balanceOf(address(m)), 0);
        kCollect;
        kRecl;
    }

    function test_UpdateProfileWorksWhilePaused() public {
        _register(seller);
        vm.prank(admin);
        m.pause();
        vm.prank(seller);
        m.updateProfile(keccak256("x"));
        assertEq(m.getSeller(seller).profileHash, keccak256("x"));
    }

    // ---------- S2: admin cannot move user funds ----------

    function test_AdminHasNoAccessToCredits() public {
        _funded(PRICE);
        vm.prank(admin);
        vm.expectRevert(UbqMarketplace.NothingToClaim.selector);
        m.claim(admin);
        assertEq(usdc.balanceOf(admin), 0);
        assertEq(m.totalEscrowed(), PRICE);
    }

    function test_ReentrancyGuardDoesNotBreakSequentialCalls() public {
        _funded(PRICE);
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);
        vm.prank(seller);
        m.claim(seller);
        _fund(buyer, keccak256("again"), PRICE);
        assertEq(m.totalEscrowed(), PRICE);
    }
}
