// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {ClonesUpgradeable} from "@openzeppelin-contracts-upgradeable/proxy/ClonesUpgradeable.sol";
import {TapLauncherFactory} from "src/tap/TapLauncherFactory.sol";
import {TapLauncher, TapConfig} from "src/tap/TapLauncher.sol";

interface IPortalLite {
    function SALT_LOCK_FEE() external view returns (uint256);
    function newLauncher(address factory, bytes calldata data) external payable returns (address);
    function launcherFactoryMultiplier(address factory) external view returns (bool enabled, uint16 multiplierBps);
}

address constant PORTAL = 0x000042108465206185A077Edc3F3fd2b49060000;
address constant TOKEN_IMPL = 0x7777c57ff7dc441c1715b2e36fa581c48B782222;
address constant GUARDIAN_TESTNET = 0x00004d58290854c5E9880F4b5B1993c6Ad8b0000;
address constant GUARDIAN_MAINNET = 0x9e27098dcD8844bcc6287a557E0b4D09C86B8a4b;
address constant X_VERIFIER_TESTNET = 0x236C4AF8e0674fB22a139DDE4C2A518CBA819932;
address constant X_VERIFIER_MAINNET = 0xcA8DBE6CAC4BFDc41226b0BaF2359fd99989b3E4;
address constant CHAINLINK_BNB_USD_MAINNET = 0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE;

/// @notice Step 1. Deploy the factory.
///   forge script script/TapFun.s.sol:DeployFactory --rpc-url $BSC_TESTNET_RPC_URL --account deployer --broadcast
/// Then send the factory address to Flap so they enable it on the Portal (setLauncherFactoryMultiplier).
contract DeployFactory is Script {
    function run() external returns (TapLauncherFactory f) {
        bool mainnet = block.chainid == 56;
        address feed = vm.envOr("PRICE_FEED", mainnet ? CHAINLINK_BNB_USD_MAINNET : address(0));
        uint256 fallbackUsd = vm.envOr("FALLBACK_BNB_USD", uint256(600 ether));
        vm.startBroadcast();
        f = new TapLauncherFactory(
            PORTAL,
            mainnet ? GUARDIAN_MAINNET : GUARDIAN_TESTNET,
            feed,
            fallbackUsd,
            1 hours,
            mainnet ? X_VERIFIER_MAINNET : X_VERIFIER_TESTNET
        );
        vm.stopBroadcast();
        console2.log("TapLauncherFactory", address(f));
        console2.log("BNB/USD now", f.bnbUsd());
    }
}

/// @notice Step 2 (after Flap enables the factory). Create a Tap Fun Live round.
///   FACTORY=0x... TARGET_RAISE=4000000000000000000 forge script script/TapFun.s.sol:CreateLauncher \
///     --rpc-url $BSC_TESTNET_RPC_URL --account deployer --broadcast
contract CreateLauncher is Script {
    function run() external returns (address launcher) {
        address factory = vm.envAddress("FACTORY");
        (bool enabled,) = IPortalLite(PORTAL).launcherFactoryMultiplier(factory);
        require(enabled, "factory not enabled on the Portal yet: ask Flap to open it");

        TapConfig memory c;
        c.name = vm.envOr("TOKEN_NAME", string("Tap Fun Live"));
        c.symbol = vm.envOr("TOKEN_SYMBOL", string("TAP"));
        c.meta = vm.envOr("TOKEN_META", string(""));
        c.salt = mineSalt(keccak256(abi.encode(msg.sender, block.timestamp)));
        c.targetRaise = vm.envOr("TARGET_RAISE", uint256(4 ether));
        c.saleDuration = vm.envOr("SALE_DURATION", uint256(3 days));
        c.tapsPerSecond = uint8(vm.envOr("TAPS_PER_SECOND", uint256(8)));
        c.maxWalletUsd = vm.envOr("MAX_WALLET_USD", uint256(500 ether));
        c.requireX = vm.envOr("REQUIRE_X", true);
        c.tgeBps = uint16(vm.envOr("TGE_BPS", uint256(2500)));
        c.vestDuration = uint32(vm.envOr("VEST_DURATION", uint256(7 days)));
        c.creatorFeeBps = uint16(vm.envOr("CREATOR_FEE_BPS", uint256(2500)));

        uint256 fee = IPortalLite(PORTAL).SALT_LOCK_FEE();
        vm.startBroadcast();
        launcher = IPortalLite(PORTAL).newLauncher{value: fee}(factory, abi.encode(c));
        vm.stopBroadcast();
        console2.log("TapLauncher", launcher);
        console2.log("token will be", TapLauncher(launcher).predictedToken());
    }

    function mineSalt(bytes32 seed) public pure returns (bytes32 salt) {
        for (uint256 i;; ++i) {
            salt = keccak256(abi.encode(seed, i));
            if (uint16(uint160(ClonesUpgradeable.predictDeterministicAddress(TOKEN_IMPL, salt, PORTAL))) == 0x7777) {
                return salt;
            }
        }
    }
}
