// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {TapLauncher, TapConfig} from "src/tap/TapLauncher.sol";
import {TapLauncherFactory} from "src/tap/TapLauncherFactory.sol";
import {HouseVault, HouseVaultFactory} from "src/tap/HouseVault.sol";
import {HouseVote} from "src/tap/HouseVote.sol";
import {DirectLaunchVaultFactoryBase} from "src/flap/DirectLaunchVaultFactoryBase.sol";
import {MockPortal, MockTaxToken, MockFeed, MockXVerifier, MockPancake} from "test/mocks/MockPortal.sol";

contract HouseVaultTest is Test {
    MockPortal portal;
    TapLauncherFactory factory;
    HouseVaultFactory vaults;
    HouseVote vote;
    MockPancake pancake;
    address guardian = address(0xA11CE);
    address creator = address(0xC0DE0001);
    address houseWallet = address(0x4005E);
    address wbnb = address(0xBB);

    function setUp() public {
        address impl = 0x7777c57ff7dc441c1715b2e36fa581c48B782222;
        vm.etch(impl, address(new MockTaxToken()).code);
        portal = new MockPortal(impl);
        MockFeed feed = new MockFeed(int256(600 * 1e8));
        factory = new TapLauncherFactory(
            address(portal), guardian, address(feed), 600 ether, 1 days, address(new MockXVerifier())
        );
        portal.enable(address(factory));
        pancake = new MockPancake();
        // The vault factory registers itself with the tap factory: only the tap factory's deployer may deploy it.
        vm.prank(address(this), address(this));
        vaults = new HouseVaultFactory(address(factory), address(pancake), wbnb, address(portal), guardian);
        vm.prank(address(this), address(this));
        vote = new HouseVote(address(vaults));
        assertEq(vaults.vote(), address(vote));
        factory.setHouse(houseWallet);
        vm.deal(creator, 1 ether);
    }

    function _cfg(bytes32 salt) internal pure returns (TapConfig memory c) {
        c.name = "Tap Fun";
        c.symbol = "TAP";
        c.salt = salt;
        c.targetRaise = 1 ether;
        c.saleDuration = 1 days;
        c.tapsPerSecond = 8;
        c.tgeBps = 10_000;
        c.creatorFeeBps = 2500;
    }

    /// @dev Launch a round by buying the whole curve.
    function _launched(bytes32 salt) internal returns (TapLauncher l) {
        vm.prank(creator);
        l = TapLauncher(payable(portal.newLauncher{value: 0.01 ether}(address(factory), abi.encode(_cfg(salt)))));
        uint256 i;
        while (!l.launched()) {
            address u = address(uint160(0xBEEF0000 + i));
            vm.deal(u, 10 ether);
            vm.warp(block.timestamp + 1);
            uint256 cap = l.maxBuyBnb();
            vm.prank(u, u);
            l.tapBuy{value: cap}();
            ++i;
        }
    }

    function test_registerOnlyOnce() public {
        vm.prank(address(this), address(this));
        vm.expectRevert(TapLauncherFactory.VaultFactorySet.selector);
        new HouseVaultFactory(address(factory), address(pancake), wbnb, address(portal), guardian);
    }

    function test_launch_putsHouseVaultInTheVaultSlot() public {
        TapLauncher l = _launched(keccak256("a"));
        address token = l.token();
        HouseVault v = HouseVault(payable(vaults.vaultOf(token)));
        assertEq(portal.lastVault(), address(v), "portal got our vault");
        assertEq(portal.lastMarketing(), address(0), "no marketing slot next to a vault");
        assertEq(portal.lastDividendBps(), 7500 - 2500 - 1500, "holders get the rest");
        assertTrue(vaults.isVault(address(v)));
        assertEq(v.taxToken(), token);
        assertEq(v.creator(), creator);
        assertEq(v.launcher(), address(l));
        assertEq(v.creatorTaxBps(), 2500);
        assertEq(v.houseTaxBps(), 1500);
        assertEq(vaults.vaultCount(), 1);
    }

    function test_fallsBackToMarketing_whenThePortalRefusesTheVault() public {
        portal.setRejectVaults(true);
        TapLauncher l = _launched(keccak256("b"));
        assertTrue(l.launched());
        assertEq(portal.lastMarketing(), creator);
        assertEq(portal.lastMarketingBps(), 2500);
        assertEq(portal.lastDividendBps(), 5000);
        assertEq(vaults.vaultCount(), 0);
    }

    function test_tax_splitsBetweenCreatorAndHouse() public {
        TapLauncher l = _launched(keccak256("c"));
        HouseVault v = HouseVault(payable(vaults.vaultOf(l.token())));
        // 4 BNB of tax arrives: 2500 / 4000 to the creator, 1500 / 4000 to the House.
        vm.deal(address(this), 4 ether);
        (bool ok,) = address(v).call{value: 4 ether}("");
        assertTrue(ok);
        assertEq(v.unsplit(), 4 ether);
        v.sweep();
        assertEq(houseWallet.balance, 1.5 ether, "House gets 15/40");
        assertEq(v.creatorOwed(), 2.5 ether);
        address stranger = address(0x5157);
        vm.prank(stranger);
        v.payCreator();
        assertEq(creator.balance, 1 ether - 0.01 ether + 2.5 ether, "creator paid, whoever triggered it");
        assertEq(v.taxReceived(), 4 ether);
        vm.expectRevert(HouseVault.NothingToSend.selector);
        v.sweep();
        assertGt(bytes(v.description()).length, 100);
        assertEq(v.vaultUISchema().methods.length, 11);
    }

    function test_fund_andBuybacks_burnInSmallSteps() public {
        TapLauncher l = _launched(keccak256("d"));
        address token = l.token();
        HouseVault v = HouseVault(payable(vaults.vaultOf(token)));
        // Give the mock router tokens to sell.
        address holder = address(0xBEEF0000);
        vm.prank(holder);
        l.claim();
        uint256 bal = MockTaxToken(token).balanceOf(holder);
        vm.prank(holder);
        MockTaxToken(token).transfer(address(pancake), bal);

        vm.deal(address(this), 1 ether);
        v.fund{value: 1 ether}();
        assertEq(v.creatorOwed(), 0.1 ether, "10% to the creator");
        assertEq(v.buybackPool(), 0.9 ether);

        (uint256 spent, uint256 bought) = v.buyback();
        assertEq(spent, 0.09 ether, "a tenth of the pool");
        assertEq(bought, 0.09 ether * pancake.RATE());
        assertEq(MockTaxToken(token).balanceOf(v.DEAD()), bought, "sent to dead");
        vm.expectRevert();
        v.buyback();
        vm.warp(block.timestamp + 10 minutes);
        v.buyback();
        assertEq(v.buybackCount(), 2);
        assertEq(v.buybackPool(), 0.9 ether - 0.09 ether - 0.081 ether);
    }

    function test_vote_splitsThePotByVotes_andVotesBuyTheToken() public {
        HouseVault a = HouseVault(payable(vaults.vaultOf(_launched(keccak256("e")).token())));
        HouseVault b = HouseVault(payable(vaults.vaultOf(_launched(keccak256("f")).token())));
        vm.deal(address(this), 20 ether);
        vote.deposit{value: 10 ether}();

        address alice = address(0xA1);
        address bob = address(0xB0);
        vm.deal(alice, 1 ether);
        vm.deal(bob, 1 ether);
        vm.prank(alice);
        vote.vote{value: 0.3 ether}(address(a));
        vm.prank(bob);
        vote.vote{value: 0.1 ether}(address(b));
        assertEq(a.buybackFunded(), 0.3 ether, "the vote's BNB went into a's buybacks");

        vm.expectRevert(HouseVote.EpochNotOver.selector);
        vote.payout(0, address(a));
        vm.warp(block.timestamp + 7 days);
        vote.payoutAll(0);
        assertEq(a.buybackFunded(), 0.3 ether + 7.5 ether, "3/4 of the pot");
        assertEq(b.buybackFunded(), 0.1 ether + 2.5 ether, "1/4 of the pot");
        vm.expectRevert(HouseVote.AlreadyPaid.selector);
        vote.payout(0, address(a));
        (address[] memory list, uint256[] memory v) = vote.standings(0);
        assertEq(list.length, 2);
        assertEq(v[0], 0.3 ether);

        vm.expectRevert(HouseVote.NotAVault.selector);
        vote.vote{value: 0.1 ether}(address(0xDEAD));
    }

    function test_vote_emptyWeekRollsOver() public {
        vm.deal(address(this), 5 ether);
        vote.deposit{value: 5 ether}();
        vm.warp(block.timestamp + 7 days);
        vote.rollover(0);
        assertEq(vote.pot(1), 5 ether);
        assertEq(vote.pot(0), 0);
    }

    function test_newVault_onlyHub_onlyTapLaunchers() public {
        vm.expectRevert(abi.encodeWithSelector(DirectLaunchVaultFactoryBase.NotHub.selector, address(this)));
        vaults.newVault(address(1), address(2), 0, "");
    }

    function test_upgrade_guardianOnly() public {
        address impl = address(new HouseVault());
        vm.expectRevert(abi.encodeWithSelector(DirectLaunchVaultFactoryBase.NotGuardian.selector, address(this)));
        vaults.upgradeVaultImplementation(impl);
        vm.prank(guardian);
        vaults.upgradeVaultImplementation(impl);
    }
}
