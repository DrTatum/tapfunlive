// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {TapLauncher, TapConfig, TapPoint} from "src/tap/TapLauncher.sol";
import {TapLauncherFactory} from "src/tap/TapLauncherFactory.sol";
import {TapRouter} from "src/tap/TapRouter.sol";
import {MockPortal, MockTaxToken, MockFeed, MockXVerifier} from "test/mocks/MockPortal.sol";

/// @dev Stand-in for PancakeSwap V2: fixed 1 BNB = 1,000,000 tokens both ways.
contract MockPancake {
    uint256 constant RATE = 1_000_000;

    function swapExactETHForTokensSupportingFeeOnTransferTokens(
        uint256 minOut,
        address[] calldata path,
        address to,
        uint256
    ) external payable {
        uint256 out = msg.value * RATE;
        require(out >= minOut, "min");
        MockTaxToken(path[1]).transfer(to, out);
    }

    function swapExactTokensForETHSupportingFeeOnTransferTokens(
        uint256 amountIn,
        uint256 minOut,
        address[] calldata path,
        address to,
        uint256
    ) external {
        MockTaxToken(path[0]).transferFrom(msg.sender, address(this), amountIn);
        uint256 out = amountIn / RATE;
        require(out >= minOut, "min");
        (bool ok,) = to.call{value: out}("");
        require(ok);
    }

    receive() external payable {}
}

contract TapRouterTest is Test {
    MockPortal portal;
    TapLauncherFactory factory;
    TapRouter router;
    MockPancake pancake;
    address creator = address(0xC0FFEE);

    function setUp() public {
        address impl = 0x7777c57ff7dc441c1715b2e36fa581c48B782222;
        vm.etch(impl, address(new MockTaxToken()).code);
        portal = new MockPortal(impl);
        MockFeed feed = new MockFeed(int256(600 * 1e8));
        factory = new TapLauncherFactory(
            address(portal), address(0x6A), address(feed), 600 ether, 1 days, address(new MockXVerifier())
        );
        portal.enable(address(factory));
        pancake = new MockPancake();
        vm.deal(address(pancake), 100 ether);
        vm.prank(address(this), address(this)); // the factory's deployer sends the router deploy
        router = new TapRouter(address(factory), address(pancake), address(0xB0B));
        vm.deal(creator, 1 ether);
    }

    function _launched() internal returns (TapLauncher l) {
        TapConfig memory c;
        c.name = "Tap";
        c.symbol = "TAP";
        c.salt = keccak256("r");
        c.targetRaise = 0.1 ether;
        c.saleDuration = 1 days;
        c.tapsPerSecond = 8;
        c.tgeBps = 10_000;
        vm.prank(creator);
        l = TapLauncher(payable(portal.newLauncher{value: 0.01 ether}(address(factory), abi.encode(c))));
        address u = address(0xA1);
        vm.deal(u, 1 ether);
        vm.prank(u, u);
        l.tapBuy{value: 0.15 ether}();
        assertTrue(l.launched());
        // seed the fake DEX with tokens
        vm.prank(u, u);
        l.claim();
        MockTaxToken tk = MockTaxToken(l.token());
        uint256 bal = tk.balanceOf(u);
        vm.prank(u);
        tk.transfer(address(pancake), bal);
    }

    function test_registeredOnce_byDeployerOnly() public {
        assertEq(factory.tapRouter(), address(router));
        vm.expectRevert(TapLauncherFactory.RouterSet.selector);
        vm.prank(address(this), address(this));
        new TapRouter(address(factory), address(pancake), address(0xB0B));
    }

    function test_buySell_feeToReferrerElseCreator_andRecorded() public {
        TapLauncher l = _launched();
        address t = address(0xA2);
        address ref = address(0xEEF);
        vm.deal(t, 1 ether);

        // no referrer: the whole 0.5% to the House (the factory's deployer here)
        vm.prank(t);
        router.buy{value: 0.1 ether}(address(l), 0, block.timestamp);
        assertEq(router.rewards(address(this)), 0.0005 ether);
        assertEq(router.rewards(creator), 0);
        MockTaxToken tk = MockTaxToken(l.token());
        assertEq(tk.balanceOf(t), 0.0995 ether * 1_000_000);

        // with a referrer: 0.5% to the referrer
        vm.prank(t);
        factory.setReferrer(ref);
        uint256 sellAmt = 0.05 ether * 1_000_000;
        vm.startPrank(t);
        tk.approve(address(router), type(uint256).max);
        uint256 b = t.balance;
        router.sell(address(l), sellAmt, 0, block.timestamp);
        vm.stopPrank();
        assertEq(t.balance - b, 0.05 ether - 0.00025 ether, "proceeds minus 0.5%");
        assertEq(router.rewards(ref), 0.000125 ether, "half the fee to the referrer");
        assertEq(router.rewards(address(this)), 0.0005 ether + 0.000125 ether, "the rest to the House");

        assertEq(router.pointCount(address(l)), 2);
        TapPoint[] memory p = router.getPoints(address(l), 0, 5);
        assertTrue(p[0].isBuy && !p[1].isBuy);
        assertEq(p[0].user, t);
        assertEq(router.userTapIds(address(l), t).length, 2);

        uint256 rb = ref.balance;
        router.claimRewards(ref);
        assertEq(ref.balance - rb, 0.000125 ether);
    }

    function test_onlyLaunchedLaunchers() public {
        vm.expectRevert(TapRouter.NotALauncher.selector);
        router.buy{value: 1}(address(0x1234), 0, block.timestamp);
    }
}
