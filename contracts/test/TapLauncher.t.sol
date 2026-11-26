// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {TapLauncher, TapConfig, TapPoint} from "src/tap/TapLauncher.sol";
import {TapLauncherFactory, IXGeneralVerifier} from "src/tap/TapLauncherFactory.sol";
import {TapCurve} from "src/tap/TapCurve.sol";
import {MockPortal, MockTaxToken, MockFeed, MockXVerifier, TapBot} from "test/mocks/MockPortal.sol";

/// @notice Runs Tap Fun Live against a Portal stand-in that enforces the Launcher rules. The live-Portal fork test
///         is in `TapLauncher.BSCTest.fork.t.sol`.
contract TapLauncherTest is Test {
    MockPortal portal;
    MockFeed feed;
    MockXVerifier xv;
    TapLauncherFactory factory;
    address guardian = address(0xA11CE);
    address creator = address(0xC0DE0001);

    uint256 constant BNB_USD = 600; // $600 / BNB
    uint256 constant TARGET = 4 ether; // $2,400 raise

    function setUp() public {
        address impl = 0x7777c57ff7dc441c1715b2e36fa581c48B782222;
        vm.etch(impl, address(new MockTaxToken()).code);
        portal = new MockPortal(impl);
        feed = new MockFeed(int256(BNB_USD * 1e8));
        xv = new MockXVerifier();
        factory = new TapLauncherFactory(address(portal), guardian, address(feed), 600 ether, 1 days, address(xv));
        portal.enable(address(factory));
        vm.deal(creator, 1 ether);
    }

    function _cfg(bool requireX) internal pure returns (TapConfig memory c) {
        c.name = "Tap Fun";
        c.symbol = "TAP";
        c.meta = "bafy";
        c.salt = keccak256("tap");
        c.targetRaise = TARGET;
        c.saleDuration = 1 days;
        c.tapsPerSecond = 8;
        c.maxWalletUsd = 0;
        c.requireX = requireX;
        c.tgeBps = 2500;
        c.vestDuration = 7 days;
        c.creatorFeeBps = 2500;
    }

    function _new(TapConfig memory c) internal returns (TapLauncher l) {
        vm.prank(creator);
        l = TapLauncher(payable(portal.newLauncher{value: 0.01 ether}(address(factory), abi.encode(c))));
    }

    function _user(uint256 i) internal returns (address u) {
        u = address(uint160(0xBEEF0000 + i));
        vm.deal(u, 100 ether);
    }

    function _buy(TapLauncher l, address u, uint256 v) internal {
        vm.prank(u, u);
        l.tapBuy{value: v}();
    }

    function _sell(TapLauncher l, address u) internal {
        vm.prank(u, u);
        l.tapSell();
    }

    // ─── caps ────────────────────────────────────────────────────────────────

    function test_caps_followTheUsdPrice() public {
        TapLauncher l = _new(_cfg(false));
        assertEq(l.maxBuyBnb(), uint256(100 ether) * 1e18 / 600 ether, "$100 of BNB");
        assertEq(l.maxSellBnb(), uint256(20 ether) * 1e18 / 600 ether, "$20 of BNB");
        feed.set(int256(300 * 1e8));
        assertEq(l.maxBuyBnb(), uint256(100 ether) * 1e18 / 300 ether, "cap tracks the feed");
    }

    function test_buy_overCapReverts() public {
        TapLauncher l = _new(_cfg(false));
        address u = _user(1);
        uint256 cap = l.maxBuyBnb();
        vm.prank(u, u);
        vm.expectRevert(abi.encodeWithSelector(TapLauncher.BuyTooBig.selector, cap));
        l.tapBuy{value: cap + 1}();
    }

    function test_sell_neverPaysMoreThan20Usd_andExitTakesManyTaps() public {
        TapLauncher l = _new(_cfg(false));
        address u = _user(1);
        _buy(l, u, l.maxBuyBnb()); // $100 in
        uint256 cap = l.maxSellBnb();
        uint256 taps;
        while (l.balanceOf(u) > 0) {
            vm.warp(block.timestamp + 15);
            uint256 before_ = u.balance;
            _sell(l, u);
            uint256 got = u.balance - before_;
            assertLe(got, cap, "one S tap pays at most $20");
            ++taps;
        }
        assertEq(taps, 5, "a $100 tap takes 5 S taps to unwind");
    }

    function test_sell_alwaysLosesToTheRoundTrip() public {
        TapLauncher l = _new(_cfg(false));
        address u = _user(1);
        uint256 start = u.balance;
        _buy(l, u, l.maxBuyBnb());
        while (l.balanceOf(u) > 0) {
            vm.warp(block.timestamp + 15);
            _sell(l, u);
        }
        assertLt(u.balance, start, "buy -> sell is never free (3% exit fee)");
        assertGt(l.surplus(), 0, "the fee stays in the raise");
    }

    // ─── anti-bot ────────────────────────────────────────────────────────────

    /// 8 taps per wallet per second, B and S combined; the 9th in the same second reverts; next second resets.
    function test_eightTapsPerSecond() public {
        TapLauncher l = _new(_cfg(false));
        address u = _user(1);
        // several in one block
        for (uint256 k; k < 5; ++k) {
            _buy(l, u, 0.1 ether);
        }
        for (uint256 k; k < 3; ++k) {
            _sell(l, u);
        }
        assertEq(l.tapsLeft(u), 0);
        vm.prank(u, u);
        vm.expectRevert(abi.encodeWithSelector(TapLauncher.RateLimited.selector, block.timestamp + 1));
        l.tapBuy{value: 0.01 ether}();
        vm.prank(u, u);
        vm.expectRevert(abi.encodeWithSelector(TapLauncher.RateLimited.selector, block.timestamp + 1));
        l.tapSell();

        // another wallet is unaffected
        _buy(l, _user(2), 0.01 ether);

        vm.warp(block.timestamp + 1);
        assertEq(l.tapsLeft(u), 8);
        for (uint256 k; k < 8; ++k) {
            _buy(l, u, 0.01 ether);
        }
    }

    function test_slowerRoundsCanBeConfigured() public {
        TapConfig memory c = _cfg(false);
        c.tapsPerSecond = 2;
        TapLauncher l = _new(c);
        address u = _user(1);
        _buy(l, u, 0.01 ether);
        _buy(l, u, 0.01 ether);
        vm.prank(u, u);
        vm.expectRevert();
        l.tapBuy{value: 0.01 ether}();
    }

    function test_contractsCannotTap() public {
        TapLauncher l = _new(_cfg(false));
        TapBot bot = new TapBot();
        address u = _user(1);
        vm.prank(u, u);
        vm.expectRevert(TapLauncher.NoContracts.selector);
        bot.spam{value: 1 ether}(address(l), 10, 0.1 ether);
    }

    function test_walletCap() public {
        TapConfig memory c = _cfg(false);
        c.maxWalletUsd = 250 ether;
        c.tapsPerSecond = 8;
        TapLauncher l = _new(c);
        address u = _user(1);
        uint256 cap = l.maxBuyBnb();
        _buy(l, u, cap);
        vm.warp(block.timestamp + 1);
        _buy(l, u, cap);
        vm.warp(block.timestamp + 1);
        vm.prank(u, u);
        vm.expectRevert(TapLauncher.WalletCap.selector);
        l.tapBuy{value: cap}();
    }

    function test_requireX_oneAccountOneWallet() public {
        TapLauncher l = _new(_cfg(true));
        address u = _user(1);
        address u2 = _user(2);
        vm.prank(u, u);
        vm.expectRevert(TapLauncher.NotVerified.selector);
        l.tapBuy{value: 0.01 ether}();

        IXGeneralVerifier.XGeneralProof memory p =
            IXGeneralVerifier.XGeneralProof({tweetId: 1, xHandle: "honhon", xId: 42, substring: factory.xBindText(u)});
        // wrong text
        IXGeneralVerifier.XGeneralProof memory bad =
            IXGeneralVerifier.XGeneralProof({tweetId: 1, xHandle: "honhon", xId: 42, substring: "gm"});
        vm.prank(u);
        vm.expectRevert(TapLauncherFactory.XTextMismatch.selector);
        factory.bindX(bad, hex"01");
        // bad signature
        vm.prank(u);
        vm.expectRevert(TapLauncherFactory.XProofInvalid.selector);
        factory.bindX(p, hex"00");

        vm.prank(u);
        factory.bindX(p, hex"01");
        assertEq(factory.xIdOf(u), 42);
        assertEq(factory.xHandleOf(u), "honhon");
        _buy(l, u, 0.01 ether);

        // same X account, second wallet
        IXGeneralVerifier.XGeneralProof memory p2 =
            IXGeneralVerifier.XGeneralProof({tweetId: 2, xHandle: "honhon", xId: 42, substring: factory.xBindText(u2)});
        vm.prank(u2);
        vm.expectRevert(TapLauncherFactory.XAlreadyBound.selector);
        factory.bindX(p2, hex"01");

        // Guardian recovery
        vm.prank(guardian);
        factory.guardianUnbindX(u);
        vm.prank(u2);
        factory.bindX(p2, hex"01");
        assertEq(factory.walletOfX(42), u2);
    }

    // ─── full journey ────────────────────────────────────────────────────────

    function test_fullJourney_launchClaimVest() public {
        TapLauncher l = _new(_cfg(false));
        assertEq(l.creator(), creator);
        assertEq(factory.launcherCount(), 1);
        assertEq(factory.launchers(0), address(l));
        uint256 cap = l.maxBuyBnb();
        uint256 lastCurvePrice;
        uint256 i;
        // 40 tappers, some sell once, until the curve sells out.
        while (!l.launched()) {
            address u = _user(i % 40);
            vm.warp(block.timestamp + 3);
            if (i % 7 == 3 && l.balanceOf(u) > 0) {
                vm.warp(block.timestamp + 15);
                _sell(l, u);
            } else {
                lastCurvePrice = l.price();
                _buy(l, u, cap);
            }
            ++i;
            require(i < 500, "never launched");
        }
        assertEq(l.sold(), l.CURVE_SUPPLY(), "curve sold out");
        address token = l.token();
        assertEq(token, l.predictedToken(), "predicted token address");
        assertEq(portal.lastPoolQuote(), TARGET + l.surplus(), "raise + exit fees seed the pool");
        assertEq(address(l).balance, l.rewards(creator) + l.rewards(address(this)), "every BNB went to the pool except tap fees owed");
        assertEq(portal.lastMarketing(), creator, "creator reward goes to the creator");
        assertEq(portal.lastMarketingBps(), 2500, "25% of the tax");
        assertEq(portal.lastDividendBps(), 5000, "rest to holders");
        assertEq(MockTaxToken(token).balanceOf(address(l)), l.CURVE_SUPPLY(), "launcher holds the 60%");

        uint256 openPrice = l.launchPrice();
        assertGt(openPrice, lastCurvePrice * 1125 / 1000, "pool opens >=12.5% above the last curve price");

        // Sum of balances == supply on the curve.
        uint256 total;
        for (uint256 k; k < 40; ++k) {
            total += l.balanceOf(_user(k));
        }
        assertEq(total, l.CURVE_SUPPLY(), "balances add up");

        // Vesting: 25% at launch, the rest over 7 days.
        address a = _user(0);
        uint256 bal = l.balanceOf(a);
        vm.prank(a);
        l.claim();
        assertEq(MockTaxToken(token).balanceOf(a), bal / 4, "25% at TGE");
        vm.warp(block.timestamp + 3.5 days);
        vm.prank(a);
        l.claim();
        assertApproxEqAbs(MockTaxToken(token).balanceOf(a), bal * 625 / 1000, 1e6, "62.5% at half vest");
        vm.warp(block.timestamp + 4 days);
        vm.prank(a);
        l.claim();
        assertEq(MockTaxToken(token).balanceOf(a), bal, "all vested");

        // No more taps.
        vm.prank(a, a);
        vm.expectRevert(TapLauncher.NotLive.selector);
        l.tapBuy{value: 0.01 ether}();
    }

    function test_lastTap_getsChange() public {
        TapConfig memory c = _cfg(false);
        c.targetRaise = 0.25 ether;
        c.tapsPerSecond = 8;
        TapLauncher l = _new(c);
        address u = _user(1);
        _buy(l, u, 0.15 ether);
        uint256 left = 0.25 ether - l.raised();
        vm.warp(block.timestamp + 1);
        uint256 before_ = u.balance;
        _buy(l, u, 0.15 ether);
        assertTrue(l.launched());
        assertEq(before_ - u.balance, left + (left * 200) / 9800, "paid only what was left, plus the 2% tap fee");
    }

    // ─── refunds ─────────────────────────────────────────────────────────────

    function test_refund_proRataAfterTimeout() public {
        TapLauncher l = _new(_cfg(false));
        for (uint256 k; k < 5; ++k) {
            _buy(l, _user(k), l.maxBuyBnb() / (k + 1));
        }
        vm.warp(block.timestamp + 20);
        _sell(l, _user(0));
        vm.warp(block.timestamp + 1 days);
        assertEq(l.status(), 2);
        uint256 pot = address(l).balance - l.rewards(creator) - l.rewards(address(this));
        uint256 paid;
        for (uint256 k; k < 5; ++k) {
            address u = _user(k);
            uint256 b = u.balance;
            vm.prank(u);
            l.refund();
            paid += u.balance - b;
        }
        assertLe(paid, pot);
        assertLt(pot - paid, 10, "only wei dust left");
    }

    function test_cancel_rules() public {
        TapLauncher l = _new(_cfg(false));
        _buy(l, _user(1), 0.01 ether);
        vm.prank(creator);
        vm.expectRevert(TapLauncher.NotCreatorOrGuardian.selector);
        l.cancel();
        vm.prank(guardian);
        l.cancel();
        vm.prank(_user(1));
        l.refund();
    }

    function test_tapRateOutOfRangeRejected() public {
        TapConfig memory c = _cfg(false);
        c.tapsPerSecond = 0;
        vm.prank(creator);
        vm.expectRevert();
        portal.newLauncher{value: 0.01 ether}(address(factory), abi.encode(c));
        c.tapsPerSecond = 9;
        vm.prank(creator);
        vm.expectRevert();
        portal.newLauncher{value: 0.01 ether}(address(factory), abi.encode(c));
    }

    function test_creatorFee_boundsAndZero() public {
        TapConfig memory c = _cfg(false);
        c.creatorFeeBps = 5001;
        vm.prank(creator);
        vm.expectRevert();
        portal.newLauncher{value: 0.01 ether}(address(factory), abi.encode(c));

        // 0% creator fee: no MARKETING slot at all, 75% to holders
        c.creatorFeeBps = 0;
        c.targetRaise = 0.1 ether;
        c.salt = keccak256("zero-fee");
        TapLauncher l = _new(c);
        _buy(l, _user(1), 0.11 ether);
        assertTrue(l.launched());
        assertEq(portal.lastMarketing(), address(0));
        assertEq(portal.lastDividendBps(), 7500);
    }

    function test_onlyGuardianUpgrades() public {
        address impl = address(new TapLauncher());
        vm.expectRevert();
        factory.upgradeVaultImplementation(impl);
        vm.prank(guardian);
        factory.upgradeVaultImplementation(impl);
        assertEq(factory.beaconImplementation(), impl);
    }

    function test_description_isV1Json() public {
        TapLauncher l = _new(_cfg(false));
        string memory d = l.description();
        assertTrue(bytes(d).length < 4096);
        assertEq(bytes(d)[0], "{");
    }

    // ─── curve math ──────────────────────────────────────────────────────────

    function testFuzz_curveInverse(uint256 r, uint256 T) public pure {
        T = bound(T, 0.01 ether, 100_000 ether);
        r = bound(r, 0, T);
        uint256 S = 600_000_000 ether;
        uint256 s = TapCurve.soldAt(r, S, T);
        assertLe(TapCurve.reserveAt(s, S, T), r, "never sells more than paid for");
        // and tight: the BNB left unspent by rounding is negligible
        assertGe(TapCurve.reserveAt(s, S, T) + T / 1e12 + 1, r, "tight");
    }

    /// @dev Random tap sequences: the launcher always holds exactly R(sold) + surplus.
    function testFuzz_solvency(uint256 seed) public {
        TapConfig memory c = _cfg(false);
        c.tapsPerSecond = 8;
        TapLauncher l = _new(c);
        for (uint256 k; k < 60 && !l.launched(); ++k) {
            uint256 rnd = uint256(keccak256(abi.encode(seed, k)));
            address u = _user(rnd % 6);
            vm.warp(block.timestamp + 1);
            if (rnd % 3 == 0 && l.balanceOf(u) > 0) _sell(l, u);
            else _buy(l, u, 1 + (rnd >> 8) % l.maxBuyBnb());
            if (!l.launched()) {
                assertEq(
                    address(l).balance,
                    l.raised() + l.surplus() + l.creatorRewardsTotal() + l.referralRewardsTotal() + l.houseRewardsTotal(),
                    "solvent"
                );
            }
        }
    }

    // ─── tap fees, creator rewards, referrals ────────────────────────────────

    function test_tapFee_split_withoutReferrer() public {
        TapLauncher l = _new(_cfg(false));
        address u = _user(1);
        _buy(l, u, 0.1 ether);
        // 2% of what the curve used: 0.5% creator, 1.5% House when there is no referrer
        assertApproxEqAbs(l.rewards(creator), 0.0005 ether, 2, "0.5% to the creator");
        assertApproxEqAbs(l.rewards(address(this)), 0.0015 ether, 4, "the House takes the referrer's share too");
        assertEq(factory.house(), address(this));
        assertEq(l.referralRewardsTotal(), 0);
        vm.warp(block.timestamp + 1);
        uint256 before_ = l.rewards(creator);
        _sell(l, u);
        assertGt(l.rewards(creator), before_, "S taps pay the fee too");
    }

    function test_referrer_getsHalf_andAnyoneCanTriggerPayout() public {
        TapLauncher l = _new(_cfg(false));
        address u = _user(1);
        address ref = _user(9);
        vm.prank(u);
        factory.setReferrer(ref);
        assertEq(factory.referrerOf(u), ref);
        assertEq(factory.referralCount(ref), 1);
        _buy(l, u, 0.1 ether);
        assertApproxEqAbs(l.rewards(ref), l.rewards(creator), 1, "a quarter each");
        assertApproxEqAbs(l.rewards(address(this)), 2 * l.rewards(ref), 4, "half to the House");
        assertEq(l.referralRewardsTotal(), l.rewards(ref));

        uint256 owed = l.rewards(ref);
        uint256 b = ref.balance;
        vm.prank(_user(5)); // a stranger (e.g. the ref's tap wallet) pays the gas; the BNB goes to ref
        l.claimRewards(ref);
        assertEq(ref.balance - b, owed);
        assertEq(l.rewards(ref), 0);
        assertEq(l.rewardsEarned(ref), owed, "lifetime total kept");
        vm.expectRevert(TapLauncher.NoRewards.selector);
        l.claimRewards(ref);
    }

    function test_setReferrer_rules() public {
        address a = _user(1);
        address b = _user(2);
        vm.startPrank(a);
        vm.expectRevert(TapLauncherFactory.BadReferrer.selector);
        factory.setReferrer(a);
        vm.expectRevert(TapLauncherFactory.BadReferrer.selector);
        factory.setReferrer(address(0));
        factory.setReferrer(b);
        vm.expectRevert(TapLauncherFactory.BadReferrer.selector);
        factory.setReferrer(_user(3)); // once only
        vm.stopPrank();
        vm.prank(b);
        vm.expectRevert(TapLauncherFactory.BadReferrer.selector);
        factory.setReferrer(a); // no two-wallet loop
    }

    function test_rewards_survive_refunds() public {
        TapLauncher l = _new(_cfg(false));
        _buy(l, _user(1), 0.1 ether);
        vm.warp(block.timestamp + 4 days);
        vm.prank(_user(1));
        l.refund();
        uint256 owed = l.rewards(creator);
        assertGt(owed, 0);
        assertGe(address(l).balance, owed, "refunds never touch rewards");
        uint256 b = creator.balance;
        l.claimRewards(creator);
        assertEq(creator.balance - b, owed);
    }

    function test_history_readableWithoutLogs() public {
        TapLauncher l = _new(_cfg(false));
        assertEq(l.startBlock(), block.number);
        address a = _user(1);
        address b = _user(2);
        _buy(l, a, 0.1 ether);
        _buy(l, b, 0.05 ether);
        vm.warp(block.timestamp + 1);
        _sell(l, a);
        assertEq(l.pointCount(), 3);
        assertEq(l.pointCount(), l.tapCount());
        TapPoint[] memory p = l.getPoints(0, 10);
        assertEq(p.length, 3);
        assertTrue(p[0].isBuy && !p[2].isBuy);
        assertEq(p[0].user, a);
        assertEq(p[1].user, b);
        assertGt(p[1].price, p[0].price, "price climbs on buys");
        assertLt(p[2].price, p[1].price, "and drops on sells");
        assertEq(uint256(p[0].tokens) + uint256(p[1].tokens) - uint256(p[2].tokens), l.sold());
        uint32[] memory ids = l.userTapIds(a);
        assertEq(ids.length, 2);
        assertEq(ids[0], 0);
        assertEq(ids[1], 2);
        assertEq(l.getPoints(2, 10).length, 1);
        assertEq(l.getPoints(5, 10).length, 0);
    }

    function test_house_movableByDeployerOnly() public {
        vm.prank(_user(1));
        vm.expectRevert(TapLauncherFactory.NotDeployer.selector);
        factory.setHouse(_user(1));
        factory.setHouse(address(0xA0A0));
        assertEq(factory.house(), address(0xA0A0));
        TapLauncher l = _new(_cfg(false));
        _buy(l, _user(2), 0.1 ether);
        assertGt(l.rewards(address(0xA0A0)), 0);
        assertEq(l.houseRewardsTotal(), l.rewards(address(0xA0A0)));
    }

    function test_names_uniqueIgnoringCase() public {
        address a = _user(1);
        address b = _user(2);
        vm.prank(a);
        factory.setName("HonHon");
        assertEq(factory.nameOf(a), "HonHon");
        assertEq(factory.nameTakenBy("honhon"), a);
        vm.prank(b);
        vm.expectRevert(TapLauncherFactory.NameTaken.selector);
        factory.setName("HONHON");
        vm.startPrank(a);
        vm.expectRevert(TapLauncherFactory.BadName.selector);
        factory.setName("this name is far too long to fit");
        vm.expectRevert(TapLauncherFactory.BadName.selector);
        factory.setName("no!");
        factory.setName("Hon Hon 2"); // renaming frees the old name
        vm.stopPrank();
        vm.prank(b);
        factory.setName("honhon");
        assertEq(factory.nameTakenBy("HonHon"), b);
        vm.prank(a);
        factory.setName("");
        assertEq(factory.nameTakenBy("hon hon 2"), address(0));
    }
}
