// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ClonesUpgradeable} from "@openzeppelin-contracts-upgradeable/proxy/ClonesUpgradeable.sol";
import {IPortalTypes} from "src/flap/IPortal.sol";
import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {IStrategy} from "src/flap/IStrategy.sol";
import {ILauncherFactory} from "src/flap/ILauncher.sol";
import {IDirectLaunchVaultFactory} from "src/flap/ILaunchVaultSpec.sol";

/// @notice Minimal ERC20 the mock Portal clones at the same CREATE2 address the real Portal would use.
contract MockTaxToken {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    bool internal inited;

    function init(string calldata n, string calldata s, uint256 supply, address to) external {
        require(!inited);
        inited = true;
        name = n;
        symbol = s;
        totalSupply = supply;
        balanceOf[to] = supply;
    }

    function approve(address sp, uint256 a) external returns (bool) {
        allowance[msg.sender][sp] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[to] += a;
        return true;
    }
}

contract MockPool {
    receive() external payable {}
}

/// @notice PancakeSwap V2 router stand-in: fixed rate, pays out of its own token balance.
contract MockPancake {
    uint256 public constant RATE = 100_000_000; // 1e8 tokens per BNB: a 1B-supply token at ~$6k FDV
    address public constant WBNB = 0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd;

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

    function getAmountsOut(uint256 amountIn, address[] calldata path) external pure returns (uint256[] memory a) {
        a = new uint256[](path.length);
        a[0] = amountIn;
        a[1] = path[0] == WBNB ? amountIn * RATE : amountIn / RATE;
    }

    receive() external payable {}
}

/// @notice Stand-in for the Flap Pool Launch Portal, enforcing the rules a Launcher must get right:
///         salt locked by the Launcher, exact value, launch once, fee bps sum, full remainder hand-off,
///         allowance fully consumed.
contract MockPortal {
    uint256 public constant SALT_LOCK_FEE = 0.01 ether;
    address public immutable tokenImpl;

    mapping(bytes32 => address) public locker;
    mapping(address => address) public launcherFactoryOf;
    mapping(address => bool) public factoryEnabled;
    mapping(address => bool) public hasLaunched;

    uint256 public lastPoolQuote;
    address public lastMarketing;
    uint16 public lastMarketingBps;
    uint16 public lastDividendBps;
    address public lastPool;
    address public lastVault;
    bool public rejectVaults;
    mapping(address token => address) public vaultOfToken;

    constructor(address tokenImpl_) {
        tokenImpl = tokenImpl_;
    }

    function setRejectVaults(bool r) external {
        rejectVaults = r;
    }

    function getLaunchVault(address token) external view returns (address vault, address vaultFactory) {
        vault = vaultOfToken[token];
        vaultFactory = vault == address(0) ? address(0) : vaultFactoryOf[vault];
    }

    mapping(address vault => address) public vaultFactoryOf;

    function enable(address f) external {
        factoryEnabled[f] = true;
    }

    function launcherFactoryMultiplier(address f) external view returns (bool enabled, uint16 multiplierBps) {
        return (factoryEnabled[f], 10_000);
    }

    function lockSalt(bytes32 salt, uint8) external payable {
        require(msg.value == SALT_LOCK_FEE, "fee");
        require(locker[salt] == address(0), "FlapSaltLockedByAnotherUser");
        locker[salt] = msg.sender;
    }

    function newLauncher(address factory, bytes calldata data) external payable returns (address launcher) {
        require(factoryEnabled[factory], "LauncherFactoryNotEnabled");
        launcher = ILauncherFactory(factory).newLauncher{value: msg.value}(msg.sender, data);
        launcherFactoryOf[launcher] = factory;
    }

    function launchTaxTokenV2(
        IPortalTypes.CreateTaxTokenParams calldata p,
        Distribution calldata d,
        IPortalTypes.CreatorBuyParams calldata
    ) external payable returns (address token, address pool) {
        require(launcherFactoryOf[msg.sender] != address(0), "not a launcher");
        require(!hasLaunched[msg.sender], "LauncherAlreadyLaunched");
        require(locker[p.salt] == msg.sender, "salt not locked by caller");
        require(msg.value == p.poolQuote + p.creatorBuyQuote, "IncorrectNativeValue");
        require(p.buyTaxRate <= 1000 && p.sellTaxRate <= 1000, "tax");
        uint256 bps;
        lastMarketing = address(0);
        lastMarketingBps = 0;
        lastVault = address(0);
        bool hasMarketing;
        address vaultFactory;
        for (uint256 i; i < p.feeConfigs.length; ++i) {
            if (p.feeConfigs[i].feeType == IPortalTypes.FeeSlotType.MARKETING) hasMarketing = true;
            if (p.feeConfigs[i].feeType == IPortalTypes.FeeSlotType.VAULT) {
                require(!rejectVaults, "VaultFactoryNotEnabled");
                vaultFactory = abi.decode(p.feeConfigs[i].configData, (IPortalTypes.FeeConfigVault)).vaultFactory;
            }
            bps += p.feeConfigs[i].bps;
            require(p.feeConfigs[i].bps > 0, "zero-bps slot");
            if (p.feeConfigs[i].feeType == IPortalTypes.FeeSlotType.MARKETING) {
                lastMarketing = abi.decode(p.feeConfigs[i].configData, (address));
                lastMarketingBps = p.feeConfigs[i].bps;
            }
            if (p.feeConfigs[i].feeType == IPortalTypes.FeeSlotType.DIVIDEND) lastDividendBps = p.feeConfigs[i].bps;
        }
        require(bps == 10_000 && p.feeConfigs.length <= 4, "fee bps");
        require(!(hasMarketing && vaultFactory != address(0)), "VaultAndMarketingMutuallyExclusive");
        if (vaultFactory != address(0)) {
            address predicted = ClonesUpgradeable.predictDeterministicAddress(tokenImpl, p.salt);
            lastVault = IDirectLaunchVaultFactory(vaultFactory)
                .newVault(predicted, msg.sender, uint8(IPortalTypes.LaunchKind.DIRECT_V2_POOL_TAX), abi.encode(p, d));
            require(lastVault.code.length != 0, "vault");
            vaultOfToken[predicted] = lastVault;
            vaultFactoryOf[lastVault] = vaultFactory;
        }
        require(p.poolToken + d.amount == p.totalSupply, "ExcessiveRemainder");
        hasLaunched[msg.sender] = true;

        token = ClonesUpgradeable.cloneDeterministic(tokenImpl, p.salt);
        MockTaxToken(token).init(p.name, p.symbol, p.totalSupply, address(this));
        pool = address(new MockPool());
        MockTaxToken(token).transfer(pool, p.poolToken);
        (bool ok,) = pool.call{value: p.poolQuote}("");
        require(ok);
        lastPoolQuote = p.poolQuote;
        lastPool = pool;

        if (d.target == DistributionTarget.EXPLICIT) {
            MockTaxToken(token).approve(d.strategy, d.amount);
            IStrategy(d.strategy).initializeDistribution(token, d.amount, d.configData, p.salt);
            require(MockTaxToken(token).allowance(address(this), d.strategy) == 0, "AllowanceNotFullyConsumed");
        }
    }
}

contract MockFeed {
    int256 public answer;
    uint256 public updatedAt;

    constructor(int256 a) {
        answer = a;
        updatedAt = block.timestamp;
    }

    function set(int256 a) external {
        answer = a;
        updatedAt = block.timestamp;
    }

    function decimals() external pure returns (uint8) {
        return 8;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, answer, updatedAt, updatedAt, 1);
    }
}

contract MockXVerifier {
    struct XGeneralProof {
        uint128 tweetId;
        string xHandle;
        uint128 xId;
        string substring;
    }

    function verify(XGeneralProof calldata, bytes calldata signature) external pure returns (bool) {
        return signature.length == 1 && signature[0] == 0x01;
    }
}

/// @notice A contract that tries to loop taps in one transaction.
contract TapBot {
    function spam(address launcher, uint256 n, uint256 each) external payable {
        for (uint256 i; i < n; ++i) {
            (bool ok, bytes memory r) = launcher.call{value: each}(abi.encodeWithSignature("tapBuy()"));
            if (!ok) {
                assembly {
                    revert(add(r, 32), mload(r))
                }
            }
        }
    }
}
