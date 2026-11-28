// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {UbqMarketplaceTestBase} from "./UbqMarketplace.Base.t.sol";
import {UbqMarketplace} from "../UbqMarketplace.sol";

contract UbqMarketplaceRegistryTest is UbqMarketplaceTestBase {
    // ---------- constructor ----------

    function test_ConstructorSetsState() public view {
        assertEq(address(m.usdc()), address(usdc));
        assertEq(m.admin(), admin);
        assertEq(m.pauser(), admin);
        assertEq(m.feeRecipient(), feeRecipient);
        assertEq(m.feeBps(), FEE);
        assertEq(m.releaseTimeout(), REL);
        assertEq(m.disputeTimeout(), DIS);
        assertFalse(m.paused());
        assertEq(m.pendingAdmin(), address(0));
        assertEq(m.totalEscrowed(), 0);
        assertEq(m.totalCredits(), 0);
    }

    function test_ConstructorEmitsEvents() public {
        vm.expectEmit(true, true, false, true);
        emit UbqMarketplace.AdminTransferred(address(0), admin);
        vm.expectEmit(true, true, false, true);
        emit UbqMarketplace.PauserUpdated(address(0), admin);
        vm.expectEmit(true, true, false, true);
        emit UbqMarketplace.FeeRecipientUpdated(address(0), feeRecipient);
        vm.expectEmit(false, false, false, true);
        emit UbqMarketplace.FeeUpdated(0, 300);
        new UbqMarketplace(address(usdc), feeRecipient, admin, 300, REL, DIS);
    }

    function test_ConstructorAcceptsBoundaryValues() public {
        new UbqMarketplace(address(usdc), feeRecipient, admin, 500, 1 days, 1 days);
        new UbqMarketplace(address(usdc), feeRecipient, admin, 0, 90 days, 30 days);
    }

    function test_RevertConstructorZeroAddresses() public {
        vm.expectRevert(UbqMarketplace.ZeroAddress.selector);
        new UbqMarketplace(address(0), feeRecipient, admin, FEE, REL, DIS);
        vm.expectRevert(UbqMarketplace.ZeroAddress.selector);
        new UbqMarketplace(address(usdc), address(0), admin, FEE, REL, DIS);
        vm.expectRevert(UbqMarketplace.ZeroAddress.selector);
        new UbqMarketplace(address(usdc), feeRecipient, address(0), FEE, REL, DIS);
    }

    function test_RevertConstructorTokenWithoutCode() public {
        vm.expectRevert(UbqMarketplace.InvalidToken.selector);
        new UbqMarketplace(makeAddr("eoa"), feeRecipient, admin, FEE, REL, DIS);
    }

    function test_RevertConstructorFeeAboveCap() public {
        vm.expectRevert(abi.encodeWithSelector(UbqMarketplace.FeeTooHigh.selector, 501, 500));
        new UbqMarketplace(address(usdc), feeRecipient, admin, 501, REL, DIS);
    }

    function test_RevertConstructorInvalidTimeouts() public {
        uint256[4] memory rels = [uint256(1 days - 1), 90 days + 1, REL, REL];
        uint256[4] memory diss = [DIS, DIS, uint256(1 days - 1), 30 days + 1];
        for (uint256 i = 0; i < 4; i++) {
            vm.expectRevert(abi.encodeWithSelector(UbqMarketplace.InvalidTimeout.selector, rels[i], diss[i]));
            new UbqMarketplace(address(usdc), feeRecipient, admin, FEE, rels[i], diss[i]);
        }
    }

    // ---------- registerSeller / badge ----------

    function test_RegisterSellerMintsBadgeAndStoresProfile() public {
        vm.warp(1_000_000);
        _register(seller);
        uint256 id = uint256(uint160(seller));
        assertEq(m.ownerOf(id), seller);
        assertEq(m.balanceOf(seller), 1);
        UbqMarketplace.Seller memory s = m.getSeller(seller);
        assertTrue(s.registered);
        assertEq(s.profileHash, PROFILE);
        assertEq(s.registeredAt, 1_000_000);
        assertEq(s.completedSales, 0);
    }

    function test_RegisterSellerEmitsEvent() public {
        vm.expectEmit(true, true, false, true, address(m));
        emit UbqMarketplace.SellerRegistered(seller, uint256(uint160(seller)), PROFILE, block.timestamp);
        _register(seller);
    }

    function test_RevertRegisterTwice() public {
        _register(seller);
        vm.prank(seller);
        vm.expectRevert(UbqMarketplace.AlreadyRegistered.selector);
        m.registerSeller(PROFILE);
    }

    function test_RevertRegisterEmptyHash() public {
        vm.prank(seller);
        vm.expectRevert(UbqMarketplace.EmptyHash.selector);
        m.registerSeller(bytes32(0));
    }

    function test_UpdateProfileHappyAndEvent() public {
        _register(seller);
        bytes32 np = keccak256("new");
        vm.expectEmit(true, false, false, true, address(m));
        emit UbqMarketplace.ProfileUpdated(seller, PROFILE, np);
        vm.prank(seller);
        m.updateProfile(np);
        assertEq(m.getSeller(seller).profileHash, np);
    }

    function test_RevertUpdateProfile() public {
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.NotRegistered.selector);
        m.updateProfile(PROFILE);
        _register(seller);
        vm.prank(seller);
        vm.expectRevert(UbqMarketplace.EmptyHash.selector);
        m.updateProfile(bytes32(0));
    }

    function test_BadgeTransfersRevert() public {
        _register(seller);
        uint256 id = uint256(uint160(seller));
        vm.startPrank(seller);
        vm.expectRevert(UbqMarketplace.Soulbound.selector);
        m.transferFrom(seller, other, id);
        vm.expectRevert(UbqMarketplace.Soulbound.selector);
        m.safeTransferFrom(seller, other, id);
        vm.expectRevert(UbqMarketplace.Soulbound.selector);
        m.safeTransferFrom(seller, other, id, "");
        vm.stopPrank();
        assertEq(m.ownerOf(id), seller);
    }

    function test_BadgeApprovalsRevert() public {
        _register(seller);
        uint256 id = uint256(uint160(seller));
        vm.startPrank(seller);
        vm.expectRevert(UbqMarketplace.Soulbound.selector);
        m.approve(other, id);
        vm.expectRevert(UbqMarketplace.Soulbound.selector);
        m.setApprovalForAll(other, true);
        vm.stopPrank();
    }

    function test_BadgeCannotBeTransferredByThirdParty() public {
        _register(seller);
        vm.prank(other);
        vm.expectRevert(UbqMarketplace.Soulbound.selector);
        m.transferFrom(seller, other, uint256(uint160(seller)));
    }

    // ---------- tokenURI ----------

    function _json(
        address owner_,
        uint256 regAt,
        uint256 sales,
        uint256 vol,
        uint256 resolved,
        uint256 lost,
        uint256 won,
        uint256 rSum,
        uint256 rCnt
    ) internal pure returns (string memory) {
        string memory a = string.concat(
            '{"name":"Ubiquitous Global Marketplace Seller #', Strings.toString(uint256(uint160(owner_))),
            '","description":"Non-transferable seller badge. Onchain records are not identity or authenticity guarantees.",',
            '"seller":"', Strings.toHexString(owner_), '",'
        );
        string memory b = string.concat(
            '"profileHash":"', Strings.toHexString(uint256(PROFILE), 32), '",',
            '"registeredAt":', Strings.toString(regAt), ',',
            '"attributes":[', _a("completedSales", sales), ',', _a("completedVolume", vol), ','
        );
        string memory c = string.concat(
            _a("disputesResolved", resolved), ',', _a("disputesLost", lost), ',', _a("disputesWon", won), ','
        );
        string memory d = string.concat(_a("ratingSum", rSum), ',', _a("ratingCount", rCnt), ']}');
        return string.concat(a, b, c, d);
    }

    function _a(string memory t, uint256 v) private pure returns (string memory) {
        return string.concat('{"trait_type":"', t, '","value":', Strings.toString(v), '}');
    }

    function _uri(string memory json) internal pure returns (string memory) {
        return string.concat("data:application/json;base64,", Base64.encode(bytes(json)));
    }

    function test_TokenURIFreshSeller() public {
        vm.warp(5_000);
        _register(seller);
        assertEq(m.tokenURI(uint256(uint160(seller))), _uri(_json(seller, 5_000, 0, 0, 0, 0, 0, 0, 0)));
    }

    function test_TokenURIReflectsStats() public {
        vm.warp(5_000);
        _prepSeller();
        bytes32 key = _fund(buyer, OID, 250e6);
        vm.prank(buyer);
        m.confirmDelivery(OID, seller);
        vm.prank(buyer);
        m.anchorReview(key, REVIEW, 4);
        assertEq(m.tokenURI(uint256(uint160(seller))), _uri(_json(seller, 5_000, 1, 250e6, 0, 0, 0, 4, 1)));
    }

    function test_RevertTokenURIUnknownToken() public {
        vm.expectRevert();
        m.tokenURI(123);
    }

    // ---------- anchorListing ----------

    function test_AnchorListingStoresPriceAndVersion() public {
        _register(seller);
        vm.warp(777);
        bytes32 lk = m.listingKeyOf(seller, LOCAL);
        vm.expectEmit(true, true, true, true, address(m));
        emit UbqMarketplace.ListingAnchored(lk, seller, HASH1, LOCAL, 1, PRICE, 777);
        _anchor(seller, LOCAL, HASH1, PRICE);
        assertEq(m.verifyListing(seller, LOCAL, HASH1), 777);
        assertEq(m.listingPriceOf(seller, LOCAL, HASH1), PRICE);
        (address ls, bytes32 latest, uint256 ver, uint256 first) = m.listings(lk);
        assertEq(ls, seller);
        assertEq(latest, HASH1);
        assertEq(ver, 1);
        assertEq(first, 777);

        vm.warp(900);
        _anchor(seller, LOCAL, HASH2, PRICE * 2);
        (, latest, ver, first) = m.listings(lk);
        assertEq(latest, HASH2);
        assertEq(ver, 2);
        assertEq(first, 777);
        // old version remains verifiable at its original price
        assertEq(m.verifyListing(seller, LOCAL, HASH1), 777);
        assertEq(m.listingPriceOf(seller, LOCAL, HASH1), PRICE);
        assertEq(m.listingPriceOf(seller, LOCAL, HASH2), PRICE * 2);
    }

    function test_AnchorListingReverts() public {
        vm.prank(seller);
        vm.expectRevert(UbqMarketplace.NotRegistered.selector);
        m.anchorListing(LOCAL, HASH1, PRICE);
        _register(seller);
        vm.startPrank(seller);
        vm.expectRevert(UbqMarketplace.EmptyHash.selector);
        m.anchorListing(LOCAL, bytes32(0), PRICE);
        vm.expectRevert(UbqMarketplace.ZeroAmount.selector);
        m.anchorListing(LOCAL, HASH1, 0);
        m.anchorListing(LOCAL, HASH1, PRICE);
        vm.expectRevert(UbqMarketplace.HashAlreadyAnchored.selector);
        m.anchorListing(LOCAL, HASH1, PRICE * 5); // price is immutable per hash
        vm.stopPrank();
        assertEq(m.listingPriceOf(seller, LOCAL, HASH1), PRICE);
    }

    function test_ListingKeyDerivation() public view {
        assertEq(m.listingKeyOf(seller, LOCAL), keccak256(abi.encode(seller, LOCAL)));
        assertNotEq(m.listingKeyOf(seller, LOCAL), m.listingKeyOf(seller2, LOCAL));
        assertEq(m.orderKey(buyer, seller, OID), keccak256(abi.encode(buyer, seller, OID)));
    }

    function test_FrontRunnerCannotTakeAnothersLocalId() public {
        _register(seller);
        _register(seller2);
        // attacker (seller2) anchors the same localId first with the victim's intended hash
        _anchor(seller2, LOCAL, HASH1, 1);
        // victim can still anchor the same localId and same hash under their own namespace
        _anchor(seller, LOCAL, HASH1, PRICE);
        assertEq(m.listingPriceOf(seller, LOCAL, HASH1), PRICE);
        assertEq(m.listingPriceOf(seller2, LOCAL, HASH1), 1);
        (address ls,,,) = m.listings(m.listingKeyOf(seller, LOCAL));
        assertEq(ls, seller);
        (address ls2,,,) = m.listings(m.listingKeyOf(seller2, LOCAL));
        assertEq(ls2, seller2);
        // a buyer paying seller is bound to seller's price, not the attacker's
        vm.prank(buyer);
        vm.expectRevert(UbqMarketplace.BelowListingPrice.selector);
        m.deposit(OID, seller, LOCAL, HASH1, 1);
    }

    function test_AttackerCannotFundAgainstVictimListingViaOwnAccount() public {
        _prepSeller();
        _register(seller2);
        // seller2 never anchored LOCAL/HASH1 -> not anchored under seller2
        vm.prank(buyer);
        vm.expectRevert(UbqMarketplace.ListingNotAnchored.selector);
        m.deposit(OID, seller2, LOCAL, HASH1, PRICE);
    }
}
