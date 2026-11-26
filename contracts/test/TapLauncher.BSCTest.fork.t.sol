// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/token/ERC20/IERC20.sol";
import {ForkBase} from "test/ForkBase.sol";
import {ForkAddresses} from "test/ForkAddresses.sol";
import {TapLauncher, TapConfig} from "src/tap/TapLauncher.sol";
import {TapLauncherFactory} from "src/tap/TapLauncherFactory.sol";

/// @notice Tap Fun Live against the LIVE Flap Portal on BNB Testnet (nothing mocked). Needs BSC_TESTNET_RPC_URL.
///   forge test --match-path test/TapLauncher.BSCTest.fork.t.sol -vv
contract TapLauncherBSCTestForkTest is ForkBase {
    function _addrs() internal pure override returns (ForkAddresses.Addrs memory) {
        return ForkAddresses.bscTest();
    }

    function test_tap_fullJourneyOnTheLivePortal() public {
        TapLauncherFactory factory = new TapLauncherFactory(
            portalAddr, guardian, address(0), 600 ether, 1 hours, 0x236C4AF8e0674fB22a139DDE4C2A518CBA819932
        );
        _openLauncherFactory(address(factory));

        TapConfig memory c;
        c.name = "Tap Fun Live";
        c.symbol = "TAP";
        c.meta = "bafkreig4y5nwb4izyilbbmiydumvkld446d4k7j4ohg3x3q2lfel3fo4yq";
        c.salt = _mineSalt("tapfun");
        c.targetRaise = 10 ether; // comfortably above the liquidity floor
        c.saleDuration = 1 days;
        c.tapsPerSecond = 8;
        c.tgeBps = 2500;
        c.vestDuration = 7 days;
        c.creatorFeeBps = 2500;
        TapLauncher l = TapLauncher(payable(_newLauncher(address(factory), abi.encode(c))));

        uint256 cap = l.maxBuyBnb();
        uint256 n;
        while (!l.launched()) {
            address u = address(uint160(0xC0DE1000 + (n % 50)));
            vm.deal(u, 10 ether);
            vm.warp(block.timestamp + 1);
            vm.prank(u, u);
            l.tapBuy{value: cap}();
            if (n % 9 == 4) {
                vm.prank(u, u);
                l.tapSell();
            }
            ++n;
        }
        address token = l.token();
        assertEq(token, l.predictedToken(), "predicted token");
        assertEq(uint16(uint160(token)), 0x7777);
        assertEq(IERC20(token).balanceOf(address(l)), l.CURVE_SUPPLY());

        address first = address(uint160(0xC0DE1000));
        vm.prank(first);
        l.claim();
        assertEq(IERC20(token).balanceOf(first), l.balanceOf(first) / 4);

        _generateTaxAndDispatch(token);
    }
}
