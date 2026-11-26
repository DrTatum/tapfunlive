// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Initializable} from "@openzeppelin-contracts-upgradeable/proxy/utils/Initializable.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {LibClone} from "solady/utils/LibClone.sol";
import {LibString} from "solady/utils/LibString.sol";
import {UpgradeableBeacon} from "solady/utils/UpgradeableBeacon.sol";
import {IPortalTypes} from "src/flap/IPortal.sol";
import {Distribution} from "src/flap/Distribution.sol";
import {DirectLaunchVaultBase} from "src/flap/DirectLaunchVaultBase.sol";
import {DirectLaunchVaultFactoryBase} from "src/flap/DirectLaunchVaultFactoryBase.sol";
import {
    VaultUISchema,
    VaultMethodSchema,
    VaultDataSchema,
    FactoryPolicy,
    FieldDescriptor,
    ApproveAction
} from "src/flap/IVaultSchemas.sol";

interface ITapHouseFactory {
    function isLauncher(address launcher) external view returns (bool);
    function house() external view returns (address);
    function registerVaultFactory() external;
    function deployer() external view returns (address);
}

interface ITapLauncherCreator {
    function creator() external view returns (address);
}

interface IERC20Lite {
    function balanceOf(address) external view returns (uint256);
}

interface IPancakeBuy {
    function swapExactETHForTokensSupportingFeeOnTransferTokens(
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external payable;
}

/// @title HouseVault
/// @notice The Tap Fun Live vault of one launched token. It sits in the token's VAULT fee slot and receives a share
///         of every trade's tax in BNB. That BNB is split two ways, by the bps the launch fixed:
///
///           - the creator's share (the creator reward picked at launch), paid to the creator, and
///           - the House share, sent to the House bankroll that funds the Tap Fun Live casino.
///
///         The House pays back: buyback money arrives through `fund()` (from the House Vote, or from anyone).
///         10% of it goes to the creator; the rest is spent on small, spaced-out buybacks of the token that are
///         sent to the dead address. Every function is permissionless and only ever pays the fixed recipients.
contract HouseVault is DirectLaunchVaultBase, Initializable {
    using SafeTransferLib for address;

    /// @notice Share of every `fund()` paid to the creator.
    uint16 public constant CREATOR_BUYBACK_BPS = 1000;
    /// @notice Smallest buyback, unless the pool holds less.
    uint256 public constant MIN_CHUNK = 0.01 ether;
    /// @notice Each buyback spends a tenth of the pool (at least `MIN_CHUNK`), at most once per `COOLDOWN`.
    uint256 public constant COOLDOWN = 10 minutes;
    address public constant DEAD = 0x000000000000000000000000000000000000dEaD;

    HouseVaultFactory public factory;
    address public taxToken;
    address public launcher;
    address public creator;
    /// @notice The two shares of the slot, in bps of the token's tax (the slot's bps is their sum).
    uint16 public creatorTaxBps;
    uint16 public houseTaxBps;

    /// @notice BNB waiting to go out: to the House, to the creator, and to buybacks.
    uint256 public houseOwed;
    uint256 public creatorOwed;
    uint256 public buybackPool;

    uint256 public taxReceived;
    uint256 public houseSent;
    uint256 public creatorPaid;
    uint256 public buybackFunded;
    uint256 public buybackSpent;
    uint256 public tokensBurned;
    uint256 public buybackCount;
    uint256 public lastBuybackAt;

    uint256 private _lock;

    event TaxSplit(uint256 amount, uint256 toCreator, uint256 toHouse);
    event Funded(address indexed from, uint256 amount, uint256 toCreator);
    event SentToHouse(address indexed house, uint256 amount);
    event PaidCreator(address indexed creator, uint256 amount);
    event BoughtBack(uint256 bnb, uint256 tokens);

    error Locked();
    error NothingToSend();
    error TooSoon(uint256 nextAt);
    error ZeroValue();

    modifier nonReentrant() {
        if (_lock == 1) revert Locked();
        _lock = 1;
        _;
        _lock = 0;
    }

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(address token_, address launcher_, address creator_, uint16 creatorTaxBps_, uint16 houseTaxBps_)
        external
        initializer
    {
        factory = HouseVaultFactory(msg.sender);
        taxToken = token_;
        launcher = launcher_;
        creator = creator_;
        creatorTaxBps = creatorTaxBps_;
        houseTaxBps = houseTaxBps_;
    }

    /// @notice Tax revenue arrives here as plain BNB. Kept light: it is counted on the next call.
    receive() external payable {}

    /// @notice Count any BNB that arrived since the last call and split it between the creator and the House.
    function sync() external {
        _sync(0);
    }

    /// @notice Add BNB to this token's buybacks. 10% goes to the creator, the rest to the buyback pool.
    function fund() external payable {
        if (msg.value == 0) revert ZeroValue();
        _sync(msg.value);
        uint256 cut = (msg.value * CREATOR_BUYBACK_BPS) / 10_000;
        creatorOwed += cut;
        buybackPool += msg.value - cut;
        buybackFunded += msg.value;
        emit Funded(msg.sender, msg.value, cut);
    }

    /// @notice Send the House share to the House bankroll. Anyone may call it.
    function sweep() external nonReentrant {
        _sync(0);
        uint256 amount = houseOwed;
        if (amount == 0) revert NothingToSend();
        houseOwed = 0;
        houseSent += amount;
        address house = factory.house();
        emit SentToHouse(house, amount);
        house.safeTransferETH(amount);
    }

    /// @notice Pay the creator what it is owed. Anyone may call it; the BNB only goes to the creator.
    function payCreator() external nonReentrant {
        _sync(0);
        uint256 amount = creatorOwed;
        if (amount == 0) revert NothingToSend();
        creatorOwed = 0;
        creatorPaid += amount;
        emit PaidCreator(creator, amount);
        creator.safeTransferETH(amount);
    }

    /// @notice Spend part of the buyback pool on the token and send it to the dead address. Anyone may call it, at
    ///         most once every `COOLDOWN`. Small, spaced-out buys keep each one cheap to front-run and easy to absorb.
    function buyback() external nonReentrant returns (uint256 spent, uint256 bought) {
        if (lastBuybackAt != 0 && block.timestamp < lastBuybackAt + COOLDOWN) revert TooSoon(lastBuybackAt + COOLDOWN);
        _sync(0);
        uint256 pool = buybackPool;
        if (pool == 0) revert NothingToSend();
        spent = pool / 10;
        if (spent < MIN_CHUNK) spent = pool < MIN_CHUNK ? pool : MIN_CHUNK;
        buybackPool = pool - spent;
        lastBuybackAt = block.timestamp;

        address[] memory path = new address[](2);
        path[0] = factory.wbnb();
        path[1] = taxToken;
        uint256 before = IERC20Lite(taxToken).balanceOf(DEAD);
        IPancakeBuy(factory.router()).swapExactETHForTokensSupportingFeeOnTransferTokens{value: spent}(
            0, path, DEAD, block.timestamp
        );
        bought = IERC20Lite(taxToken).balanceOf(DEAD) - before;
        buybackSpent += spent;
        tokensBurned += bought;
        ++buybackCount;
        emit BoughtBack(spent, bought);
    }

    /// @notice When the next buyback may run.
    function nextBuybackAt() external view returns (uint256) {
        return lastBuybackAt == 0 ? 0 : lastBuybackAt + COOLDOWN;
    }

    /// @notice BNB that arrived but has not been split yet.
    function unsplit() public view returns (uint256) {
        uint256 known = houseOwed + creatorOwed + buybackPool;
        uint256 bal = address(this).balance;
        return bal > known ? bal - known : 0;
    }

    function _sync(uint256 incoming) internal {
        uint256 known = houseOwed + creatorOwed + buybackPool;
        uint256 bal = address(this).balance - incoming;
        if (bal <= known) return;
        uint256 amount = bal - known;
        uint256 total = uint256(creatorTaxBps) + houseTaxBps;
        uint256 toCreator = total == 0 ? 0 : (amount * creatorTaxBps) / total;
        creatorOwed += toCreator;
        houseOwed += amount - toCreator;
        taxReceived += amount;
        emit TaxSplit(amount, toCreator, amount - toCreator);
    }

    // ─── Flap vault surface ──────────────────────────────────────────────────

    function description() public view override returns (string memory) {
        return string.concat(
            "Tap Fun Live House Vault. Receives ",
            _pct(uint256(creatorTaxBps) + houseTaxBps),
            " of this token's trading tax in BNB: ",
            _pct(creatorTaxBps),
            " for the creator (",
            LibString.toHexStringChecksummed(creator),
            ") and ",
            _pct(houseTaxBps),
            " for the Tap Fun Live House bankroll. Buyback BNB from the House Vote: 10% to the creator, 90% buys the token back in small steps and sends it to the dead address. Tax received ",
            _bnb(taxReceived),
            " BNB, sent to the House ",
            _bnb(houseSent),
            " BNB, paid to the creator ",
            _bnb(creatorPaid),
            " BNB, spent on buybacks ",
            _bnb(buybackSpent),
            " BNB, waiting for buybacks ",
            _bnb(buybackPool),
            " BNB."
        );
    }

    function vaultUISchema() public pure override returns (VaultUISchema memory s) {
        s.vaultType = "TapFunHouseVault";
        s.description =
            "Part of the token's tax goes to the creator and to the Tap Fun Live House. House Vote money buys the token back and burns it.";
        s.methods = new VaultMethodSchema[](11);
        s.methods[0] = _view("taxReceived", "Tax received (BNB)");
        s.methods[1] = _view("houseOwed", "Waiting to go to the House (BNB)");
        s.methods[2] = _view("creatorOwed", "Waiting to go to the creator (BNB)");
        s.methods[3] = _view("buybackPool", "Waiting for buybacks (BNB)");
        s.methods[4] = _view("buybackSpent", "Spent on buybacks (BNB)");
        s.methods[5] = _view("tokensBurned", "Tokens bought back and burned");
        s.methods[6] = _view("nextBuybackAt", "Next buyback allowed at");
        s.methods[6].outputs[0].fieldType = "time";
        s.methods[6].outputs[0].decimals = 0;
        s.methods[7] =
            _write("buyback", "Buy the token back with part of the pool and burn it (anyone, every 10 minutes)");
        s.methods[8] = _write("sweep", "Send the House share to the House bankroll (anyone)");
        s.methods[9] = _write("payCreator", "Pay the creator their share (anyone; BNB goes to the creator)");
        s.methods[10] = _write("fund", "Add BNB to this token's buybacks");
        s.methods[10].inputs = new FieldDescriptor[](1);
        s.methods[10].inputs[0] = FieldDescriptor("amount", "msg.value", "BNB to add", 18);
    }

    function _view(string memory name, string memory label) private pure returns (VaultMethodSchema memory m) {
        m.name = name;
        m.description = label;
        m.outputs = new FieldDescriptor[](1);
        m.outputs[0] = FieldDescriptor("value", "uint256", label, 18);
    }

    function _write(string memory name, string memory label) private pure returns (VaultMethodSchema memory m) {
        m.name = name;
        m.description = label;
        m.isWriteMethod = true;
    }

    function _pct(uint256 bps) private pure returns (string memory) {
        string memory frac = bps % 100 == 0 ? "" : string.concat(".", LibString.toString((bps % 100) / 10));
        return string.concat(LibString.toString(bps / 100), frac, "%");
    }

    function _bnb(uint256 wei_) private pure returns (string memory) {
        uint256 milli = wei_ / 1e15;
        uint256 f = milli % 1000;
        string memory fs = LibString.toString(f);
        if (f < 10) fs = string.concat("00", fs);
        else if (f < 100) fs = string.concat("0", fs);
        return string.concat(LibString.toString(milli / 1000), ".", fs);
    }
}

/// @title HouseVaultFactory
/// @notice Pool Launch vault factory (`pl-v1`) for Tap Fun Live. Only Launchers of the paired TapLauncherFactory
///         may use it. Each launch gets one HouseVault, deployed from the token address behind a beacon proxy the
///         Flap Guardian alone can upgrade.
///
///         `vaultData` = `abi.encode(address creator, uint16 creatorTaxBps)`; the VAULT slot's bps must equal
///         `creatorTaxBps + HOUSE_TAX_BPS`.
contract HouseVaultFactory is DirectLaunchVaultFactoryBase {
    /// @notice The House's share of every Tap Fun Live token's tax, in bps of the tax (15%).
    uint16 public constant HOUSE_TAX_BPS = 1500;
    uint16 public constant MAX_CREATOR_TAX_BPS = 5000;

    ITapHouseFactory public immutable tapFactory;
    address public immutable beacon;
    address public immutable router;
    address public immutable wbnb;
    address private immutable _hub;
    address private immutable _guardian;

    mapping(address token => address) public vaultOf;
    mapping(address vault => bool) public isVault;
    address[] public vaults;
    /// @notice The House Vote that splits the House's buyback money between tokens. Set once, by its constructor.
    address public vote;

    event VoteRegistered(address vote);
    event VaultCreated(address indexed token, address indexed vault, address indexed launcher, address creator);

    error BadLaunch(string reason);

    constructor(address tapFactory_, address router_, address wbnb_, address hub_, address guardian_) {
        tapFactory = ITapHouseFactory(tapFactory_);
        router = router_;
        wbnb = wbnb_;
        _hub = hub_;
        _guardian = guardian_;
        beacon = address(new UpgradeableBeacon(address(this), address(new HouseVault())));
        tapFactory.registerVaultFactory();
    }

    function _getHub() internal view override returns (address) {
        return _hub;
    }

    function _getGuardian() internal view override returns (address) {
        return _guardian;
    }

    /// @notice Called once by the HouseVote's constructor, in a transaction sent by the TapLauncherFactory's deployer.
    function registerVote() external {
        if (vote != address(0) || tx.origin != tapFactory.deployer()) revert BadLaunch("vote");
        vote = msg.sender;
        emit VoteRegistered(msg.sender);
    }

    /// @notice The House bankroll every vault sends its House share to (the TapLauncherFactory's House).
    function house() external view returns (address) {
        return tapFactory.house();
    }

    function vaultCount() external view returns (uint256) {
        return vaults.length;
    }

    /// @notice Every vault in `[start, start + n)`, with its token.
    function getVaults(uint256 start, uint256 n) external view returns (address[] memory v, address[] memory tokens) {
        uint256 len = vaults.length;
        if (start > len) start = len;
        if (n > len - start) n = len - start;
        v = new address[](n);
        tokens = new address[](n);
        for (uint256 i; i < n; ++i) {
            v[i] = vaults[start + i];
            tokens[i] = HouseVault(payable(v[i])).taxToken();
        }
    }

    function newVault(address token, address caller, uint8 launchKind, bytes calldata launchParams)
        external
        override
        onlyHub
        returns (address vault)
    {
        (IPortalTypes.CreateTaxTokenParams memory p, Distribution memory d, bytes memory vaultData) =
            _validateLaunch(token, caller, launchKind, launchParams);
        _requireNoReserveDistribution(d);
        if (!tapFactory.isLauncher(caller)) revert BadLaunch("not a Tap Fun Live launcher");
        if (d.strategy != caller) revert BadLaunch("strategy");
        if (vaultData.length != 64) revert InvalidVaultData();
        (address creator, uint16 creatorTaxBps) = abi.decode(vaultData, (address, uint16));
        if (creatorTaxBps > MAX_CREATOR_TAX_BPS) revert BadLaunch("creator share");
        if (creator != ITapLauncherCreator(caller).creator()) revert BadLaunch("creator");
        for (uint256 i; i < p.feeConfigs.length; ++i) {
            if (
                p.feeConfigs[i].feeType == IPortalTypes.FeeSlotType.VAULT
                    && p.feeConfigs[i].bps != uint256(creatorTaxBps) + HOUSE_TAX_BPS
            ) revert BadLaunch("slot bps");
        }
        if (vaultOf[token] != address(0)) revert BadLaunch("exists");

        vault = LibClone.deployDeterministicERC1967BeaconProxy(beacon, bytes32(uint256(uint160(token))));
        HouseVault(payable(vault)).initialize(token, caller, creator, creatorTaxBps, HOUSE_TAX_BPS);
        vaultOf[token] = vault;
        isVault[vault] = true;
        vaults.push(vault);
        emit VaultCreated(token, vault, caller, creator);
    }

    function isQuoteTokenSupported(address quoteToken) public pure override returns (bool) {
        return quoteToken == address(0);
    }

    function vaultDataSchema() public pure override returns (VaultDataSchema memory s) {
        s.description =
            "Tap Fun Live House Vault. Set by the Tap Fun Live launcher: the creator and the creator's share of the tax (bps). The slot also carries the House's fixed 15%.";
        s.fields = new FieldDescriptor[](2);
        s.fields[0] = FieldDescriptor("creator", "address", "Creator wallet", 0);
        s.fields[1] = FieldDescriptor("creatorTaxBps", "uint16", "Creator share of the tax (bps, 0-5000)", 0);
    }

    function tokenCreationPolicies() public pure override returns (FactoryPolicy[] memory p) {
        p = new FactoryPolicy[](2);
        p[0] = FactoryPolicy("quoteToken", "eq", abi.encode(address(0)), "Native BNB only");
        p[1] = FactoryPolicy("launcher", "in", "", "Only Tap Fun Live launchers");
    }

    function upgradeVaultImplementation(address newImplementation) external override onlyGuardian {
        UpgradeableBeacon(beacon).upgradeTo(newImplementation);
    }
}
