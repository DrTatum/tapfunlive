// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Initializable} from "@openzeppelin-contracts-upgradeable/proxy/utils/Initializable.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {FixedPointMathLib} from "solady/utils/FixedPointMathLib.sol";
import {ClonesUpgradeable} from "@openzeppelin-contracts-upgradeable/proxy/ClonesUpgradeable.sol";
import {IPortalTypes, IPortal} from "src/flap/IPortal.sol";
import {LauncherBase} from "src/flap/LauncherBase.sol";
import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {IStrategy} from "src/flap/IStrategy.sol";
import {LaunchExtensionHelper} from "src/flap/LaunchExtensionHelper.sol";
import {LauncherDescription} from "src/flap/LauncherHelper.sol";
import {TapCurve} from "./TapCurve.sol";

interface ITapFactory {
    function bnbUsd() external view returns (uint256);
    function guardian() external view returns (address);
    function xIdOf(address wallet) external view returns (uint128);
    function referrerOf(address wallet) external view returns (address);
    function house() external view returns (address);
    function feeConfigs(address creator, uint16 creatorBps, bool useVault)
        external
        view
        returns (IPortalTypes.FeeConfig[] memory);
}

string constant TAP_TITLE_ZH = unicode"点击交易发射";
string constant TAP_TITLE_EN = "Tap Fun Live";
string constant TAP_SUMMARY_ZH =
    unicode"按 B 买入（每次最多 100 美元），按 S 卖出（每次最多 20 美元）。价格沿曲线上涨，曲线售罄即发射：募集的 BNB 与 40% 的供应注入流动性池，持有者领取曲线上的 60%。未售罄则按比例退款。";
string constant TAP_SUMMARY_EN =
    "Press B to buy (max 100 USD per tap) and S to sell (max 20 USD per tap). Price climbs along the curve; when it sells out the token launches: the raise and 40% of supply seed the pool and tappers claim the 60% they hold. The creator earns a share of the trading tax. If it does not sell out, everyone is refunded pro rata.";

/// @notice Payload for `Portal.newLauncher(factory, abi.encode(TapConfig))`.
/// @notice One tap, as the site's chart and tape read it (two storage slots).
struct TapPoint {
    uint40 time;
    bool isBuy;
    uint96 bnb; // B: paid incl. the tap fee · S: received after fees
    uint112 price; // curve price after the tap, BNB-wei per whole token
    address user;
    uint96 tokens;
}

struct TapConfig {
    string name;
    string symbol;
    string meta;
    bytes32 salt;
    uint256 targetRaise;
    uint256 saleDuration;
    /// @dev Max taps (B and S combined) one wallet may land per second, 1..8.
    uint8 tapsPerSecond;
    uint256 maxWalletUsd;
    bool requireX;
    uint16 tgeBps;
    uint32 vestDuration;
    /// @dev Share of the token's trading tax paid to the creator's wallet, bps of the tax (0..5000).
    uint16 creatorFeeBps;
}

/// @title TapLauncher
/// @notice Tap Fun Live: a pre-launch market you play with two keys.
///
///           B  → `tapBuy()`  buys along the curve with at most $100 of BNB per tap.
///           S  → `tapSell()` sells back at most $20 of BNB per tap (a 3% exit fee stays in the raise).
///
///         Both are zero-argument calls, so they map one-to-one onto a key press and onto the Flap host's
///         action bridge. The 5:1 asymmetry is the game: getting in is fast, getting out is a grind, and every
///         exit fee deepens launch liquidity.
///
///         When the curve's 60% is sold, the tap that sold it launches the token in the same transaction:
///         `poolQuote = targetRaise + exit fees`, `poolToken = 40%` of supply. The pool opens ≥12.5% above the
///         last curve price, so every tapper starts in profit at launch. Holdings are claimed `tgeBps` at launch
///         and the rest linearly over `vestDuration`, so no one can one-click dump the whole presale.
///
///         If the round times out, every holder takes a pro-rata share of the BNB the curve holds.
contract TapLauncher is LauncherBase, Initializable, IStrategy {
    using SafeTransferLib for address;

    // ─── supply shape ────────────────────────────────────────────────────────
    uint256 public constant TOTAL_SUPPLY = 1_000_000_000 ether;
    /// @notice Sold on the tap curve, claimed by tappers.
    uint256 public constant CURVE_SUPPLY = (TOTAL_SUPPLY * 60) / 100;
    /// @notice Seeded into the DEX pool at launch.
    uint256 public constant POOL_TOKEN = TOTAL_SUPPLY - CURVE_SUPPLY;

    // ─── the two keys ────────────────────────────────────────────────────────
    uint256 public constant MAX_BUY_USD = 100 ether;
    uint256 public constant MAX_SELL_USD = 20 ether;
    /// @notice Hard ceiling on taps per wallet per second (B and S combined).
    uint8 public constant MAX_TAPS_PER_SECOND = 8;
    /// @notice Exit fee on S taps, kept in the raise and added to launch liquidity.
    uint16 public constant SELL_FEE_BPS = 300;
    /// @notice Fee on every B and S tap (2%): a quarter to the creator, a quarter to the tapper's referrer, half to
    ///         the House (the referrer's quarter too when there is none). On top of the curve cost for B, out of the
    ///         proceeds for S.
    uint16 public constant TAP_FEE_BPS = 200;

    address public constant TOKEN_IMPL = 0x7777c57ff7dc441c1715b2e36fa581c48B782222;

    // ─── config ──────────────────────────────────────────────────────────────
    address public hub;
    address public factory;
    address public creator;
    bytes32 public launchSalt;
    uint256 public targetRaise;
    uint256 public saleDeadline;
    uint8 public tapsPerSecond;
    uint256 public maxWalletUsd;
    bool public requireX;
    uint16 public tgeBps;
    /// @notice Share of every trade's tax that Flap pays to `creator` after launch (bps of the tax).
    uint16 public creatorFeeBps;
    uint16 public constant MAX_CREATOR_FEE_BPS = 5000;
    uint32 public vestDuration;
    string public name;
    string public symbol;
    string public meta;

    // ─── curve state ─────────────────────────────────────────────────────────
    /// @notice Curve tokens currently held by tappers (Σ balanceOf).
    uint256 public sold;
    /// @notice BNB held above the curve's own reserve: exit fees and rounding dust.
    uint256 public surplus;
    mapping(address => uint256) public balanceOf;
    /// @notice Net BNB a wallet has put in (buys minus gross sells, floored at 0). Drives `maxWalletUsd`.
    mapping(address => uint256) public netPaid;
    /// @dev Per-wallet rate limiter: the second of the last tap, and how many taps landed in it.
    mapping(address => uint64) public tapSecond;
    mapping(address => uint8) public tapsInSecond;

    uint256 public tapCount;
    uint256 public buyTaps;
    uint256 public sellTaps;
    uint256 public tappers;
    mapping(address => bool) internal _seen;

    // ─── launch / claim / refund ─────────────────────────────────────────────
    bool public launched;
    bool internal launching;
    bool internal distributionInitialized;
    bool public cancelled;
    uint256 internal _lock;
    address public token;
    address public pool;
    uint256 public launchedAt;
    mapping(address => uint256) public claimed;

    // ─── history: every tap, readable in one call (no log scanning) ─────────────
    TapPoint[] internal _points;
    mapping(address => uint32[]) internal _userTaps;
    /// @notice Block the round opened in.
    uint256 public startBlock;

    // ─── creator & referral rewards (BNB, pull) ──────────────────────────────
    /// @notice Unclaimed rewards. Kept apart from the curve: never part of the raise, the pool or refunds.
    mapping(address => uint256) public rewards;
    /// @notice All rewards ever credited to an address in this round.
    mapping(address => uint256) public rewardsEarned;
    uint256 public creatorRewardsTotal;
    uint256 public referralRewardsTotal;
    uint256 public houseRewardsTotal;

    bool internal refundSnapshotTaken;
    uint256 internal refundPot;
    uint256 internal refundSold;
    mapping(address => bool) public refunded;

    event Tapped(
        address indexed user,
        bool indexed isBuy,
        uint256 bnb,
        uint256 tokens,
        uint256 soldAfter,
        uint256 priceAfter,
        uint256 bnbUsd
    );
    event Launched(address indexed token, address indexed pool, uint256 poolQuote, uint256 poolToken);
    event Claimed(address indexed user, uint256 amount);
    event Refunded(address indexed user, uint256 amount);
    event Cancelled();
    event RewardCredited(address indexed to, address indexed tapper, uint256 amount, bool referral);
    event RewardsClaimed(address indexed to, uint256 amount);

    error InvalidConfig();
    error NotLive();
    error Locked();
    error NoContracts();
    error NotVerified();
    error BuyTooBig(uint256 maxBnb);
    error ZeroTap();
    error RateLimited(uint256 retryAt);
    error WalletCap();
    error NothingToSell();
    error UnauthorizedDistribution();
    error NotLaunched();
    error NothingToClaim();
    error RefundUnavailable();
    error NothingToRefund();
    error NotCreatorOrGuardian();
    error NoRewards();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    modifier nonReentrant() {
        if (_lock == 1) revert Locked();
        _lock = 1;
        _;
        _lock = 0;
    }

    function initialize(address hub_, address creator_, TapConfig calldata c) external payable initializer {
        if (hub_ == address(0) || creator_ == address(0) || c.salt == bytes32(0)) revert InvalidConfig();
        if (c.targetRaise < 0.01 ether || c.targetRaise > 100_000 ether) revert InvalidConfig();
        if (c.saleDuration < 1 hours || c.saleDuration > 30 days) revert InvalidConfig();
        if (c.tapsPerSecond == 0 || c.tapsPerSecond > MAX_TAPS_PER_SECOND) revert InvalidConfig();
        if (c.maxWalletUsd != 0 && c.maxWalletUsd < MAX_BUY_USD) revert InvalidConfig();
        if (c.tgeBps < 1000 || c.tgeBps > 10_000) revert InvalidConfig();
        if (c.vestDuration > 90 days || (c.tgeBps < 10_000 && c.vestDuration == 0)) revert InvalidConfig();
        if (c.creatorFeeBps > MAX_CREATOR_FEE_BPS) revert InvalidConfig();
        if (bytes(c.name).length == 0 || bytes(c.name).length > 64) revert InvalidConfig();
        if (bytes(c.symbol).length == 0 || bytes(c.symbol).length > 16) revert InvalidConfig();

        hub = hub_;
        factory = msg.sender;
        creator = creator_;
        launchSalt = c.salt;
        targetRaise = c.targetRaise;
        saleDeadline = block.timestamp + c.saleDuration;
        tapsPerSecond = c.tapsPerSecond;
        maxWalletUsd = c.maxWalletUsd;
        requireX = c.requireX;
        tgeBps = c.tgeBps;
        creatorFeeBps = c.creatorFeeBps;
        vestDuration = c.vestDuration;
        name = c.name;
        symbol = c.symbol;
        meta = c.meta;
        startBlock = block.number;

        uint256 fee = IPortal(hub_).SALT_LOCK_FEE();
        if (msg.value != fee) revert InvalidConfig();
        IPortal(hub_).lockSalt{value: fee}(c.salt, uint8(IPortalTypes.LaunchKind.DIRECT_V2_POOL_TAX));
    }

    function _getHub() internal view override returns (address) {
        return hub;
    }

    /// @dev The Guardian the factory was deployed with (the Flap Guardian of this chain).
    function _getGuardian() internal view override returns (address) {
        return ITapFactory(factory).guardian();
    }

    function _description() internal view override returns (LauncherDescription memory d) {
        d.name = name;
        d.symbol = symbol;
        d.quoteToken = address(0);
        d.targetRaise = targetRaise;
        d.poolTokenRatio = (POOL_TOKEN * 1e18) / TOTAL_SUPPLY;
        d.titleZh = TAP_TITLE_ZH;
        d.titleEn = TAP_TITLE_EN;
        d.summaryZh = TAP_SUMMARY_ZH;
        d.summaryEn = TAP_SUMMARY_EN;
    }

    // ═════════════════════════════════════════════════════════════════════════
    // The two keys
    // ═════════════════════════════════════════════════════════════════════════

    /// @notice B. Buy along the curve with `msg.value` (at most `maxBuyBnb()`). The tap that sells the curve
    ///         out launches the token; any BNB beyond the last token is returned.
    function tapBuy() external payable nonReentrant {
        _gate();
        uint256 maxIn = maxBuyBnb();
        if (msg.value == 0) revert ZeroTap();
        if (msg.value > maxIn) revert BuyTooBig(maxIn);
        _rateLimit();

        // 1% of the tap is the fee; the rest buys on the curve. The fee is charged only on what the curve used.
        uint256 spend = msg.value - (msg.value * TAP_FEE_BPS) / 10_000;
        (uint256 newSold, uint256 cost, uint256 change) = _buyQuote(spend);
        uint256 tokens = newSold - sold;
        if (tokens == 0) revert ZeroTap();
        uint256 fee = (cost * TAP_FEE_BPS) / (10_000 - TAP_FEE_BPS);
        uint256 extra = msg.value - spend - fee; // fee not owed on unspent BNB
        surplus += spend - cost - change; // rounding dust only
        if (change == 0) {
            surplus += extra;
            extra = 0;
        }

        uint256 paid = netPaid[msg.sender] + cost;
        uint256 usd = _bnbUsd();
        if (maxWalletUsd != 0 && FixedPointMathLib.mulWad(paid, usd) > maxWalletUsd) revert WalletCap();

        netPaid[msg.sender] = paid;
        sold = newSold;
        balanceOf[msg.sender] += tokens;
        _count(true);
        _payFee(fee);
        uint256 pAfter = TapCurve.priceAt(newSold, CURVE_SUPPLY, targetRaise);
        _record(true, cost + fee, pAfter, tokens);
        emit Tapped(msg.sender, true, cost + fee, tokens, newSold, pAfter, usd);

        if (newSold == CURVE_SUPPLY) _launch();
        if (change + extra > 0) msg.sender.safeTransferETH(change + extra);
    }

    /// @notice S. Sell back up to `maxSellBnb()` worth of the caller's curve tokens (or all of them, if worth
    ///         less). 3% of the proceeds stays in the raise.
    function tapSell() external nonReentrant {
        _gate();
        uint256 bal = balanceOf[msg.sender];
        if (bal == 0) revert NothingToSell();
        _rateLimit();

        uint256 price = _bnbUsd();
        (uint256 amount, uint256 gross, uint256 dust) = _sellQuote(bal, price);
        if (amount == 0 || gross == 0) revert ZeroTap();

        uint256 fee = (gross * SELL_FEE_BPS) / 10_000;
        uint256 tapFee = (gross * TAP_FEE_BPS) / 10_000;
        uint256 net = gross - fee - tapFee;
        surplus += fee + dust;
        sold -= amount;
        balanceOf[msg.sender] = bal - amount;
        uint256 paid = netPaid[msg.sender];
        netPaid[msg.sender] = paid > gross ? paid - gross : 0;
        _count(false);
        _payFee(tapFee);
        uint256 pAfter = TapCurve.priceAt(sold, CURVE_SUPPLY, targetRaise);
        _record(false, net, pAfter, amount);
        emit Tapped(msg.sender, false, net, amount, sold, pAfter, price);

        msg.sender.safeTransferETH(net);
    }

    /// @dev newSold after spending up to `value`; cost: curve BNB used; change: BNB returned past sell-out.
    function _buyQuote(uint256 value) internal view returns (uint256 newSold, uint256 cost, uint256 change) {
        uint256 T = targetRaise;
        uint256 r0 = TapCurve.reserveAt(sold, CURVE_SUPPLY, T);
        uint256 remaining = T - r0;
        if (value >= remaining) return (CURVE_SUPPLY, remaining, value - remaining);
        newSold = TapCurve.soldAt(r0 + value, CURVE_SUPPLY, T);
        cost = TapCurve.reserveAt(newSold, CURVE_SUPPLY, T) - r0;
    }

    /// @dev amount: tokens sold; gross: BNB paid before the fee (≤ cap); dust: curve BNB freed above the cap
    ///      by rounding, kept as surplus.
    function _sellQuote(uint256 bal, uint256 price)
        internal
        view
        returns (uint256 amount, uint256 gross, uint256 dust)
    {
        uint256 T = targetRaise;
        uint256 s = sold;
        uint256 r0 = TapCurve.reserveAt(s, CURVE_SUPPLY, T);
        uint256 cap = FixedPointMathLib.divWad(MAX_SELL_USD, price);
        uint256 fullValue = r0 - TapCurve.reserveAt(s - bal, CURVE_SUPPLY, T);
        uint256 newSold;
        if (fullValue <= cap) {
            newSold = s - bal;
        } else {
            newSold = TapCurve.soldAt(r0 - cap, CURVE_SUPPLY, T);
            if (s - newSold > bal) newSold = s - bal;
        }
        amount = s - newSold;
        uint256 freed = r0 - TapCurve.reserveAt(newSold, CURVE_SUPPLY, T);
        gross = freed > cap ? cap : freed;
        dust = freed - gross;
    }

    function _gate() internal view {
        if (launched || launching || cancelled || block.timestamp >= saleDeadline) revert NotLive();
        // One tap per transaction per wallet: a contract cannot loop taps to dodge the per-tap caps.
        if (msg.sender != tx.origin) revert NoContracts();
        if (requireX && ITapFactory(factory).xIdOf(msg.sender) == 0) revert NotVerified();
    }

    /// @dev At most `tapsPerSecond` taps per wallet per second, B and S combined. With ~0.45s blocks that is
    ///      3-4 taps per block at the 8/s ceiling; batching inside one transaction (e.g. an EIP-7702 wallet)
    ///      gets no more than clicking fast does.
    function _rateLimit() internal {
        uint64 nowSec = uint64(block.timestamp);
        if (tapSecond[msg.sender] != nowSec) {
            tapSecond[msg.sender] = nowSec;
            tapsInSecond[msg.sender] = 1;
            return;
        }
        uint8 n = tapsInSecond[msg.sender];
        if (n >= tapsPerSecond) revert RateLimited(nowSec + 1);
        tapsInSecond[msg.sender] = n + 1;
    }

    function _count(bool isBuy) internal {
        unchecked {
            ++tapCount;
            if (isBuy) ++buyTaps;
            else ++sellTaps;
            if (!_seen[msg.sender]) {
                _seen[msg.sender] = true;
                ++tappers;
            }
        }
    }

    function _record(bool isBuy, uint256 bnb, uint256 price_, uint256 tokens) internal {
        _userTaps[msg.sender].push(uint32(_points.length));
        _points.push(
            TapPoint({
                time: uint40(block.timestamp),
                isBuy: isBuy,
                bnb: uint96(bnb),
                price: uint112(price_),
                user: msg.sender,
                tokens: uint96(tokens)
            })
        );
    }

    /// @notice Number of taps recorded (same as `tapCount`).
    function pointCount() external view returns (uint256) {
        return _points.length;
    }

    /// @notice Taps `[start, start + n)`, clipped to what exists.
    function getPoints(uint256 start, uint256 n) external view returns (TapPoint[] memory out) {
        uint256 len = _points.length;
        if (start >= len) return out;
        if (n > len - start) n = len - start;
        out = new TapPoint[](n);
        for (uint256 i; i < n; ++i) {
            out[i] = _points[start + i];
        }
    }

    /// @notice Indexes into `getPoints` of every tap `user` made in this round.
    function userTapIds(address user) external view returns (uint32[] memory) {
        return _userTaps[user];
    }

    /// @dev Credit a tap fee: half to the tapper's referrer, the rest to the creator.
    function _payFee(uint256 fee) internal {
        if (fee == 0) return;
        address ref = ITapFactory(factory).referrerOf(msg.sender);
        uint256 quarter = fee / 4;
        if (ref != address(0)) {
            _credit(ref, quarter);
            referralRewardsTotal += quarter;
            emit RewardCredited(ref, msg.sender, quarter, true);
        }
        address c = creator;
        _credit(c, quarter);
        creatorRewardsTotal += quarter;
        emit RewardCredited(c, msg.sender, quarter, false);
        uint256 toHouse = fee - quarter - (ref == address(0) ? 0 : quarter);
        _credit(ITapFactory(factory).house(), toHouse);
        houseRewardsTotal += toHouse;
    }

    function _credit(address to, uint256 amount) private {
        rewards[to] += amount;
        rewardsEarned[to] += amount;
    }

    /// @notice Pay out `who`'s creator/referral rewards to `who`. Anyone may trigger it; the BNB only goes to `who`.
    function claimRewards(address who) external nonReentrant {
        uint256 amount = rewards[who];
        if (amount == 0) revert NoRewards();
        rewards[who] = 0;
        emit RewardsClaimed(who, amount);
        who.safeTransferETH(amount);
    }

    function _bnbUsd() internal view returns (uint256) {
        return ITapFactory(factory).bnbUsd();
    }

    // ═════════════════════════════════════════════════════════════════════════
    // Launch
    // ═════════════════════════════════════════════════════════════════════════

    function _launch() private {
        uint256 poolQuote = targetRaise + surplus;
        IPortalTypes.CreateTaxTokenParams memory p = _buildParams(poolQuote);
        Distribution memory dist = Distribution({
            target: DistributionTarget.EXPLICIT, strategy: address(this), amount: uint128(CURVE_SUPPLY), configData: ""
        });
        IPortalTypes.CreatorBuyParams memory creatorBuy;

        // First try with the House Vault in the VAULT slot (creator share + House share of the tax). If the
        // factory has no vault factory, or the Portal refuses it, launch with the creator in the MARKETING slot.
        ITapFactory f = ITapFactory(factory);
        IPortalTypes.FeeConfig[] memory withVault = f.feeConfigs(creator, creatorFeeBps, true);
        address token_;
        address pool_;
        launching = true;
        if (withVault.length != 0) {
            p.feeConfigs = withVault;
            try IPortal(hub).launchTaxTokenV2{value: poolQuote}(p, dist, creatorBuy) returns (address t, address pl) {
                (token_, pool_) = (t, pl);
            } catch {}
        }
        if (token_ == address(0)) {
            p.feeConfigs = f.feeConfigs(creator, creatorFeeBps, false);
            (token_, pool_) = IPortal(hub).launchTaxTokenV2{value: poolQuote}(p, dist, creatorBuy);
        }
        launching = false;

        launched = true;
        launchedAt = block.timestamp;
        token = token_;
        pool = pool_;
        emit Launched(token_, pool_, poolQuote, POOL_TOKEN);
    }

    /// @inheritdoc IStrategy
    function initializeDistribution(address token_, uint256 amount, bytes calldata, bytes32) external override onlyHub {
        if (!launching || distributionInitialized) revert UnauthorizedDistribution();
        if (token_ == address(0) || amount != CURVE_SUPPLY) revert InvalidConfig();
        distributionInitialized = true;
        token = token_;
        token_.safeTransferFrom(msg.sender, address(this), amount);
        emit FlapDistributionInitialized(token_, amount);
    }

    function _buildParams(uint256 poolQuote) private view returns (IPortalTypes.CreateTaxTokenParams memory p) {
        p.name = name;
        p.symbol = symbol;
        p.meta = meta;
        p.totalSupply = TOTAL_SUPPLY;
        p.salt = launchSalt;
        p.quoteToken = address(0);
        p.dexId = 0;
        p.poolQuote = poolQuote;
        p.poolToken = POOL_TOKEN;
        p.buyTaxRate = 300;
        p.sellTaxRate = 500;
        p.taxDuration = 30 days;
        p.antiFarmerDuration = 1 days;
        p.antiSniperMode = 0;
        p.exemptWindow = 0;
        p.exemptAddrs = new address[](0);
        p.creatorBuyQuote = 0;
        (p.extensionID, p.extensionData) = LaunchExtensionHelper.encodeCreator(creator);
        p.commissionReceiver = address(0);
    }

    // ═════════════════════════════════════════════════════════════════════════
    // After the round
    // ═════════════════════════════════════════════════════════════════════════

    /// @notice Claim whatever has vested of the caller's curve tokens.
    function claim() external nonReentrant {
        if (!launched) revert NotLaunched();
        uint256 amount = claimable(msg.sender);
        if (amount == 0) revert NothingToClaim();
        claimed[msg.sender] += amount;
        token.safeTransfer(msg.sender, amount);
        emit Claimed(msg.sender, amount);
    }

    /// @notice Failed or cancelled round: take a pro-rata share of every BNB the curve holds.
    function refund() external nonReentrant {
        if (launched || !(cancelled || block.timestamp >= saleDeadline)) revert RefundUnavailable();
        if (!refundSnapshotTaken) {
            refundSnapshotTaken = true;
            refundPot = TapCurve.reserveAt(sold, CURVE_SUPPLY, targetRaise) + surplus;
            refundSold = sold;
        }
        uint256 bal = balanceOf[msg.sender];
        if (bal == 0 || refunded[msg.sender]) revert NothingToRefund();
        refunded[msg.sender] = true;
        uint256 amount = FixedPointMathLib.fullMulDiv(bal, refundPot, refundSold);
        emit Refunded(msg.sender, amount);
        msg.sender.safeTransferETH(amount);
    }

    /// @notice Emergency stop before launch (e.g. the launch keeps reverting). Opens refunds.
    function cancel() external {
        if (msg.sender != creator && msg.sender != _getGuardian()) revert NotCreatorOrGuardian();
        if (launched || cancelled) revert NotLive();
        // The creator may only cancel an untouched round; after the first tap only the Guardian can.
        if (msg.sender == creator && tapCount != 0) revert NotCreatorOrGuardian();
        cancelled = true;
        emit Cancelled();
    }

    // ═════════════════════════════════════════════════════════════════════════
    // Views (zero-arg ones are readable by the Flap host)
    // ═════════════════════════════════════════════════════════════════════════

    function maxBuyBnb() public view returns (uint256) {
        return FixedPointMathLib.divWad(MAX_BUY_USD, _bnbUsd());
    }

    function maxSellBnb() public view returns (uint256) {
        return FixedPointMathLib.divWad(MAX_SELL_USD, _bnbUsd());
    }

    function bnbUsd() external view returns (uint256) {
        return _bnbUsd();
    }

    /// @notice BNB held by the curve (excludes exit fees).
    function raised() public view returns (uint256) {
        return TapCurve.reserveAt(sold, CURVE_SUPPLY, targetRaise);
    }

    /// @notice BNB that would seed the pool if the curve sold out now.
    function poolQuoteAtLaunch() external view returns (uint256) {
        return targetRaise + surplus;
    }

    function progressBps() external view returns (uint256) {
        return (sold * 10_000) / CURVE_SUPPLY;
    }

    /// @notice Spot price, BNB-wei per whole token.
    function price() external view returns (uint256) {
        return TapCurve.priceAt(sold, CURVE_SUPPLY, targetRaise);
    }

    /// @notice Opening pool price, BNB-wei per whole token, if the curve sold out now.
    function launchPrice() external view returns (uint256) {
        return FixedPointMathLib.fullMulDiv(targetRaise + surplus, 1e18, POOL_TOKEN);
    }

    /// @notice 0 live · 1 launched · 2 refunding (timed out or cancelled).
    function status() external view returns (uint256) {
        if (launched) return 1;
        if (cancelled || block.timestamp >= saleDeadline) return 2;
        return 0;
    }

    function predictedToken() public view returns (address) {
        // The Portal clones the token with an EIP-1167 minimal proxy (OpenZeppelin Clones layout).
        return ClonesUpgradeable.predictDeterministicAddress(TOKEN_IMPL, launchSalt, hub);
    }

    function quoteBuy(uint256 bnbIn) external view returns (uint256 tokens, uint256 cost) {
        (uint256 ns, uint256 c,) = _buyQuote(bnbIn);
        return (ns - sold, c);
    }

    /// @notice What the next S tap pays `user`: tokens sold and BNB received after the exit fee.
    function quoteSell(address user) external view returns (uint256 tokens, uint256 netBnb) {
        uint256 bal = balanceOf[user];
        if (bal == 0) return (0, 0);
        (uint256 amount, uint256 gross,) = _sellQuote(bal, _bnbUsd());
        return (amount, gross - (gross * SELL_FEE_BPS) / 10_000);
    }

    /// @notice Curve value of `user`'s holdings if sold all at once (no cap, before the fee).
    function positionValue(address user) external view returns (uint256) {
        uint256 bal = balanceOf[user];
        uint256 T = targetRaise;
        return TapCurve.reserveAt(sold, CURVE_SUPPLY, T) - TapCurve.reserveAt(sold - bal, CURVE_SUPPLY, T);
    }

    function claimable(address user) public view returns (uint256) {
        if (!launched) return 0;
        uint256 total = balanceOf[user];
        uint256 vestedBps = tgeBps;
        if (vestedBps < 10_000) {
            uint256 elapsed = block.timestamp - launchedAt;
            if (elapsed >= vestDuration) vestedBps = 10_000;
            else vestedBps += ((10_000 - vestedBps) * elapsed) / vestDuration;
        }
        return (total * vestedBps) / 10_000 - claimed[user];
    }

    function refundable(address user) external view returns (uint256) {
        if (launched || !(cancelled || block.timestamp >= saleDeadline) || refunded[user]) return 0;
        uint256 pot = refundSnapshotTaken ? refundPot : TapCurve.reserveAt(sold, CURVE_SUPPLY, targetRaise) + surplus;
        uint256 s = refundSnapshotTaken ? refundSold : sold;
        return s == 0 ? 0 : FixedPointMathLib.fullMulDiv(balanceOf[user], pot, s);
    }

    /// @notice Taps `user` can still land this second.
    function tapsLeft(address user) external view returns (uint256) {
        if (tapSecond[user] != uint64(block.timestamp)) return tapsPerSecond;
        return tapsPerSecond - tapsInSecond[user];
    }
}
