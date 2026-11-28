// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {UbqMarketplace} from "../UbqMarketplace.sol";
import {MockERC20} from "../test-helpers/MockERC20.sol";

abstract contract UbqMarketplaceTestBase is Test {
    UbqMarketplace internal m;
    MockERC20 internal usdc;

    address internal admin = makeAddr("admin");
    address internal feeRecipient = makeAddr("feeRecipient");
    address internal seller = makeAddr("seller");
    address internal seller2 = makeAddr("seller2");
    address internal buyer = makeAddr("buyer");
    address internal buyer2 = makeAddr("buyer2");
    address internal other = makeAddr("other");

    uint256 internal constant FEE = 200; // 2%
    uint256 internal constant REL = 14 days;
    uint256 internal constant DIS = 7 days;
    uint256 internal constant PRICE = 100e6;

    bytes32 internal constant PROFILE = keccak256("profile");
    bytes32 internal constant LOCAL = keccak256("local-1");
    bytes32 internal constant HASH1 = keccak256("content-1");
    bytes32 internal constant HASH2 = keccak256("content-2");
    bytes32 internal constant OID = keccak256("order-1");
    bytes32 internal constant REASON = keccak256("reason");
    bytes32 internal constant REVIEW = keccak256("review");

    function setUp() public virtual {
        usdc = new MockERC20("Mock USDC", "mUSDC", 6);
        m = new UbqMarketplace(address(usdc), feeRecipient, admin, FEE, REL, DIS);
        usdc.mint(buyer, 1_000_000e6);
        usdc.mint(buyer2, 1_000_000e6);
        vm.prank(buyer);
        usdc.approve(address(m), type(uint256).max);
        vm.prank(buyer2);
        usdc.approve(address(m), type(uint256).max);
    }

    function _register(address who) internal {
        vm.prank(who);
        m.registerSeller(PROFILE);
    }

    function _anchor(address who, bytes32 localId, bytes32 h, uint256 price) internal {
        vm.prank(who);
        m.anchorListing(localId, h, price);
    }

    /// Registers `seller` and anchors LOCAL/HASH1 at PRICE.
    function _prepSeller() internal {
        _register(seller);
        _anchor(seller, LOCAL, HASH1, PRICE);
    }

    function _fund(address by, bytes32 orderId, uint256 amount) internal returns (bytes32 key) {
        vm.prank(by);
        m.deposit(orderId, seller, LOCAL, HASH1, amount);
        key = m.orderKey(by, seller, orderId);
    }

    /// Prepares seller and funds an order from `buyer` for `amount`.
    function _funded(uint256 amount) internal returns (bytes32 key) {
        _prepSeller();
        key = _fund(buyer, OID, amount);
    }

    function _dispute(bytes32 key) internal {
        vm.prank(buyer);
        m.openDispute(OID, buyer, seller);
        key; // silence
    }

    function _status(bytes32 key) internal view returns (UbqMarketplace.OrderStatus) {
        return m.getOrder(key).status;
    }

    function _fee(uint256 amount) internal pure returns (uint256) {
        return amount * FEE / 10_000;
    }
}
