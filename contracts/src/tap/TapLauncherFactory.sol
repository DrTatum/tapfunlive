// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {LibClone} from "solady/utils/LibClone.sol";
import {LibString} from "solady/utils/LibString.sol";
import {UpgradeableBeacon} from "solady/utils/UpgradeableBeacon.sol";
import {LauncherFactoryBase} from "src/flap/LauncherFactoryBase.sol";
import {LauncherDataSchema, FieldDescriptor} from "src/flap/IVaultSchemas.sol";
import {TapLauncher, TapConfig} from "./TapLauncher.sol";
import {IPortalTypes} from "src/flap/IPortal.sol";

interface IHouseVaultFactoryFee {
    function HOUSE_TAX_BPS() external view returns (uint16);
}

/// @notice Chainlink-style price feed (BNB / USD).
interface IAggregatorV3 {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/// @notice Flap X Verifier (XGeneralVerifier). Stateless EIP-712 check of an oracle-signed tweet proof.
interface IXGeneralVerifier {
    struct XGeneralProof {
        uint128 tweetId;
        string xHandle;
        uint128 xId;
        string substring;
    }

    function verify(XGeneralProof calldata proof, bytes calldata signature) external view returns (bool);
}

/// @title TapLauncherFactory
/// @notice Deploys Tap Fun Live Launchers through the Flap Pool Launch Portal, and holds the two things every
///         Launcher of this factory shares:
///
///           1. the BNB/USD price that turns the $100 buy cap and the $20 sell cap into BNB, and
///           2. the X (Twitter) identity registry: one X account binds to one wallet, proven on-chain with the
///              Flap X Verifier. A Launcher created with `requireX` only lets bound wallets tap.
///
///         Binding once covers every Tap Fun Live round, so a user logs in with X a single time.
///         The only privileged functions are Guardian-only: the Launcher upgrade and an X unbind for recovery.
contract TapLauncherFactory is LauncherFactoryBase {
    // ─── immutables ──────────────────────────────────────────────────────────
    address public immutable hub;
    address public immutable guardian;
    address public immutable beacon;
    /// @notice BNB/USD feed (Chainlink AggregatorV3). `address(0)` = use `fallbackBnbUsd` only.
    address public immutable priceFeed;
    /// @notice USD per BNB (WAD) used when the feed is unset, reverts, is non-positive or stale.
    uint256 public immutable fallbackBnbUsd;
    /// @notice A feed answer older than this is treated as stale.
    uint256 public immutable maxPriceAge;
    /// @notice Flap XGeneralVerifier. `address(0)` disables X binding (and so `requireX` launches).
    address public immutable xVerifier;

    // ─── X registry ──────────────────────────────────────────────────────────
    struct XAccount {
        uint128 xId;
        uint128 tweetId;
        string handle;
    }

    /// @notice Every Launcher this factory created, oldest first (for the site's round list).
    address[] public launchers;

    mapping(address wallet => XAccount) internal _xOf;
    mapping(uint128 xId => address wallet) public walletOfX;

    // ─── referrals ───────────────────────────────────────────────────────────
    /// @notice Who referred a wallet. Set once by the wallet itself; it earns half of that wallet's tap fees in
    ///         every round of this factory, and the TapRouter's site fee after launch.
    mapping(address wallet => address referrer) public referrerOf;
    mapping(address referrer => uint256) public referralCount;
    /// @notice True for every Launcher this factory created.
    mapping(address => bool) public isLauncher;

    /// @notice The wallet that deployed this factory; it may register the TapRouter once.
    address public immutable deployer;
    /// @notice Site router for post-launch B/S on PancakeSwap (0.5%: half to the referrer, the rest to the House).
    address public tapRouter;
    /// @notice House Vault factory: when set, launches put a House Vault in the VAULT fee slot (creator share +
    ///         the House's 15% of the tax). Set once, by the vault factory's constructor.
    address public vaultFactory;
    /// @notice The House treasury: half of every tap fee, half of the site fee. Starts as the deployer.
    address public house;
    /// @notice Display names, set by each wallet for itself (1–24 bytes). Shown on profiles and the live tape.
    mapping(address wallet => string) public nameOf;
    mapping(bytes32 nameKey => address wallet) internal nameOwner;

    event TapLauncherCreated(address indexed launcher, address indexed creator, bytes32 salt);
    event FlapLauncherImplementationUpgraded(address implementation);
    event XBound(address indexed wallet, uint128 indexed xId, string handle, uint128 tweetId);
    event XUnbound(address indexed wallet, uint128 indexed xId);
    event ReferrerSet(address indexed wallet, address indexed referrer);
    event TapRouterSet(address router);
    event HouseSet(address house);
    event NameSet(address indexed wallet, string name);

    error ZeroAddress();
    error PriceUnavailable();
    error XDisabled();
    error XAlreadyBound();
    error XTextMismatch();
    error XProofInvalid();
    error XNotBound();
    error BadReferrer();
    error RouterSet();
    error VaultFactorySet();
    error NotDeployer();
    error BadName();
    error NameTaken();

    constructor(
        address hub_,
        address guardian_,
        address priceFeed_,
        uint256 fallbackBnbUsd_,
        uint256 maxPriceAge_,
        address xVerifier_
    ) {
        if (hub_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        if (priceFeed_ == address(0) && fallbackBnbUsd_ == 0) revert PriceUnavailable();
        hub = hub_;
        guardian = guardian_;
        priceFeed = priceFeed_;
        fallbackBnbUsd = fallbackBnbUsd_;
        maxPriceAge = maxPriceAge_;
        xVerifier = xVerifier_;
        deployer = msg.sender;
        house = msg.sender;
        beacon = address(new UpgradeableBeacon(address(this), address(new TapLauncher())));
    }

    function _getHub() internal view override returns (address) {
        return hub;
    }

    function _getGuardian() internal view override returns (address) {
        return guardian;
    }

    // ─── Launchers ───────────────────────────────────────────────────────────

    function _newLauncher(address creator, bytes calldata data) internal override returns (address launcher) {
        TapConfig memory c = abi.decode(data, (TapConfig));
        if (c.requireX && xVerifier == address(0)) revert XDisabled();
        launcher = LibClone.deployDeterministicERC1967BeaconProxy(beacon, c.salt);
        TapLauncher(payable(launcher)).initialize{value: msg.value}(hub, creator, c);
        launchers.push(launcher);
        isLauncher[launcher] = true;
        emit TapLauncherCreated(launcher, creator, c.salt);
    }

    function upgradeVaultImplementation(address newImplementation) external override onlyGuardian {
        UpgradeableBeacon(beacon).upgradeTo(newImplementation);
        emit FlapLauncherImplementationUpgraded(newImplementation);
    }

    // ─── Referrals ───────────────────────────────────────────────────────────

    /// @notice Record who referred the caller. Once per wallet, no self-referral, no two-wallet loop.
    function setReferrer(address referrer) external {
        if (
            referrer == address(0) || referrer == msg.sender || referrerOf[msg.sender] != address(0)
                || referrerOf[referrer] == msg.sender
        ) revert BadReferrer();
        referrerOf[msg.sender] = referrer;
        unchecked {
            ++referralCount[referrer];
        }
        emit ReferrerSet(msg.sender, referrer);
    }

    /// @notice Called once by the TapRouter's constructor, in a transaction sent by this factory's deployer.
    function registerTapRouter() external {
        if (tapRouter != address(0)) revert RouterSet();
        if (tx.origin != deployer) revert NotDeployer();
        tapRouter = msg.sender;
        emit TapRouterSet(msg.sender);
    }

    /// @notice Called once by the HouseVaultFactory's constructor, in a transaction sent by this factory's deployer.
    function registerVaultFactory() external {
        if (vaultFactory != address(0)) revert VaultFactorySet();
        if (tx.origin != deployer) revert NotDeployer();
        vaultFactory = msg.sender;
    }

    /// @notice The tax split a launch uses, in bps of the tax. Always 10% burned and 15% to liquidity.
    ///         With the vault: the House Vault gets `creatorBps` + the House's 15%, and holders the rest as BNB
    ///         dividends. Without it (no vault factory, or `useVault` false): `creatorBps` to the creator's wallet
    ///         and the rest to holders. Returns an empty list when the vault is asked for but not configured.
    function feeConfigs(address creator_, uint16 creatorBps, bool useVault)
        external
        view
        returns (IPortalTypes.FeeConfig[] memory fees)
    {
        if (useVault && vaultFactory == address(0)) return fees;
        uint16 slot = creatorBps;
        if (useVault) slot += IHouseVaultFactoryFee(vaultFactory).HOUSE_TAX_BPS();
        fees = new IPortalTypes.FeeConfig[](slot == 0 ? 3 : 4);
        fees[0] = IPortalTypes.FeeConfig({feeType: IPortalTypes.FeeSlotType.DEFLATION, bps: 1000, configData: ""});
        fees[1] = IPortalTypes.FeeConfig({feeType: IPortalTypes.FeeSlotType.LP_BPS, bps: 1500, configData: ""});
        fees[2] = IPortalTypes.FeeConfig({
            feeType: IPortalTypes.FeeSlotType.DIVIDEND,
            bps: 7500 - slot,
            configData: abi.encode(
                IPortalTypes.FeeConfigDividend({dividendToken: address(0), minimumShareBalance: 1_000_000 ether})
            )
        });
        if (slot != 0) {
            fees[3] = useVault
                ? IPortalTypes.FeeConfig({
                    feeType: IPortalTypes.FeeSlotType.VAULT,
                    bps: slot,
                    configData: abi.encode(
                        IPortalTypes.FeeConfigVault({
                            vaultFactory: vaultFactory, vaultData: abi.encode(creator_, creatorBps)
                        })
                    )
                })
                : IPortalTypes.FeeConfig({
                    feeType: IPortalTypes.FeeSlotType.MARKETING,
                    bps: slot,
                    configData: abi.encode(IPortalTypes.FeeConfigMarket({marketingAddress: creator_}))
                });
        }
    }

    /// @notice Set the caller's display name: 3–24 characters of letters, digits, space, `_`, `-` or `.`.
    ///         Unique across the site, ignoring upper/lower case. An empty name releases the caller's name.
    function setName(string calldata name_) external {
        bytes calldata b = bytes(name_);
        string memory old = nameOf[msg.sender];
        if (bytes(old).length != 0) delete nameOwner[_nameKey(bytes(old))];
        if (b.length == 0) {
            delete nameOf[msg.sender];
            emit NameSet(msg.sender, "");
            return;
        }
        if (b.length < 3 || b.length > 24 || b[0] == 0x20 || b[b.length - 1] == 0x20) revert BadName();
        for (uint256 i; i < b.length; ++i) {
            bytes1 c = b[i];
            bool ok = (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c == 0x20
                || c == 0x5f || c == 0x2d || c == 0x2e;
            if (!ok) revert BadName();
        }
        bytes32 key = _nameKey(b);
        if (nameOwner[key] != address(0)) revert NameTaken();
        nameOwner[key] = msg.sender;
        nameOf[msg.sender] = name_;
        emit NameSet(msg.sender, name_);
    }

    /// @notice Who holds a name (any case), or address(0) if it's free.
    function nameTakenBy(string calldata name_) external view returns (address) {
        return nameOwner[_nameKey(bytes(name_))];
    }

    function _nameKey(bytes memory b) private pure returns (bytes32) {
        bytes memory l = new bytes(b.length);
        for (uint256 i; i < b.length; ++i) {
            bytes1 c = b[i];
            l[i] = c >= 0x41 && c <= 0x5a ? bytes1(uint8(c) + 32) : c;
        }
        return keccak256(l);
    }

    /// @notice Move the House treasury (deployer only). Rewards already credited stay with the old address.
    function setHouse(address house_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (house_ == address(0)) revert ZeroAddress();
        house = house_;
        emit HouseSet(house_);
    }

    function launcherCount() external view returns (uint256) {
        return launchers.length;
    }

    function beaconImplementation() external view returns (address) {
        return UpgradeableBeacon(beacon).implementation();
    }

    // ─── Price ───────────────────────────────────────────────────────────────

    /// @notice USD per BNB, WAD.
    function bnbUsd() public view returns (uint256) {
        if (priceFeed.code.length != 0) {
            try IAggregatorV3(priceFeed).latestRoundData() returns (
                uint80, int256 answer, uint256, uint256 updatedAt, uint80
            ) {
                if (answer > 0 && updatedAt + maxPriceAge >= block.timestamp) {
                    try IAggregatorV3(priceFeed).decimals() returns (uint8 dec) {
                        if (dec <= 18) return uint256(answer) * 10 ** (18 - dec);
                    } catch {}
                }
            } catch {}
        }
        if (fallbackBnbUsd == 0) revert PriceUnavailable();
        return fallbackBnbUsd;
    }

    // ─── X identity ──────────────────────────────────────────────────────────

    /// @notice The exact text a wallet's tweet must contain to bind it.
    function xBindText(address wallet) public pure returns (string memory) {
        return string.concat("Tapping on Tap Fun Live ", LibString.toHexString(wallet));
    }

    /// @notice Bind the caller's wallet to the X account that posted `xBindText(msg.sender)`.
    /// @dev Get `proof` and `signature` from `POST https://verifyx.taxed.fun/prove?chain_id=97`.
    ///      One X account ↔ one wallet, for good: a second wallet for the same X id is refused.
    function bindX(IXGeneralVerifier.XGeneralProof calldata proof, bytes calldata signature) external {
        if (xVerifier == address(0)) revert XDisabled();
        if (_xOf[msg.sender].xId != 0 || walletOfX[proof.xId] != address(0) || proof.xId == 0) {
            revert XAlreadyBound();
        }
        if (keccak256(bytes(proof.substring)) != keccak256(bytes(xBindText(msg.sender)))) revert XTextMismatch();
        if (!IXGeneralVerifier(xVerifier).verify(proof, signature)) revert XProofInvalid();

        _xOf[msg.sender] = XAccount({xId: proof.xId, tweetId: proof.tweetId, handle: proof.xHandle});
        walletOfX[proof.xId] = msg.sender;
        emit XBound(msg.sender, proof.xId, proof.xHandle, proof.tweetId);
    }

    /// @notice Recovery only: the Flap Guardian frees a binding (e.g. a user lost the wallet key).
    function guardianUnbindX(address wallet) external onlyGuardian {
        uint128 xId = _xOf[wallet].xId;
        if (xId == 0) revert XNotBound();
        delete walletOfX[xId];
        delete _xOf[wallet];
        emit XUnbound(wallet, xId);
    }

    function xIdOf(address wallet) external view returns (uint128) {
        return _xOf[wallet].xId;
    }

    function xHandleOf(address wallet) external view returns (string memory) {
        return _xOf[wallet].handle;
    }

    // ─── Schema ──────────────────────────────────────────────────────────────

    function launcherDataSchema() external pure override returns (LauncherDataSchema memory schema) {
        schema.description =
            "Tap Fun Live: a tap-to-trade pre-launch curve. Press B to buy (max $100 per tap), press S to sell (max $20 per tap). When the curve sells out, the raise and 40% of supply seed the pool and tappers claim the 60% they hold, part at launch and the rest vesting.";
        FieldDescriptor[] memory f = new FieldDescriptor[](12);
        f[0] = FieldDescriptor("name", "string", "Token name", 0);
        f[1] = FieldDescriptor("symbol", "string", "Token symbol", 0);
        f[2] = FieldDescriptor("meta", "string", "Metadata CID", 0);
        f[3] = FieldDescriptor("salt", "bytes32", "CREATE2 salt; token address must end in 0x7777", 0);
        f[4] = FieldDescriptor("targetRaise", "uint256", "BNB the curve raises; becomes the pool's BNB side", 18);
        f[5] = FieldDescriptor("saleDuration", "uint256", "Tap window in seconds (1 hour to 30 days)", 0);
        f[6] = FieldDescriptor("tapsPerSecond", "uint8", "Max B+S taps per wallet per second (1-8)", 0);
        f[7] = FieldDescriptor("maxWalletUsd", "uint256", "Max net USD a wallet can hold in the curve (0 = none)", 18);
        f[8] = FieldDescriptor("requireX", "bool", "Only X-verified wallets can tap", 0);
        f[9] = FieldDescriptor("tgeBps", "uint16", "Share claimable at launch, bps (1000-10000)", 0);
        f[10] = FieldDescriptor("vestDuration", "uint32", "Seconds over which the rest vests linearly", 0);
        f[11] = FieldDescriptor("creatorFeeBps", "uint16", "Creator's share of the trading tax, bps (0-5000)", 0);
        schema.fields = f;
    }
}
