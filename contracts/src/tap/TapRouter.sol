// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {TapPoint} from "./TapLauncher.sol";

interface ITapRouterFactory {
    function isLauncher(address launcher) external view returns (bool);
    function referrerOf(address wallet) external view returns (address);
    function house() external view returns (address);
    function registerTapRouter() external;
}

interface ITapLauncherView {
    function token() external view returns (address);
    function creator() external view returns (address);
    function launched() external view returns (bool);
}

interface IPancakeRouterLite {
    function swapExactETHForTokensSupportingFeeOnTransferTokens(
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external payable;

    function swapExactTokensForETHSupportingFeeOnTransferTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external;
}

/// @title TapRouter
/// @notice The B and S keys after launch. Swaps on the token's PancakeSwap V2 pool and takes a 0.5% site fee in
///         BNB: half to the trader's referrer, the rest to the House (all of it when there is no referrer). Trading
///         on PancakeSwap directly skips it.
contract TapRouter {
    using SafeTransferLib for address;

    uint16 public constant FEE_BPS = 50;

    ITapRouterFactory public immutable factory;
    IPancakeRouterLite public immutable router;
    address public immutable wbnb;

    mapping(address => uint256) public rewards;
    mapping(address => uint256) public rewardsEarned;
    mapping(address token => bool) internal _approved;
    /// @notice Post-launch trades made through the site, per Launcher, for the chart (same shape as the curve's).
    mapping(address launcher => TapPoint[]) internal _points;
    mapping(address launcher => mapping(address user => uint32[])) internal _userTaps;
    uint256 internal _lock;

    event Swapped(address indexed launcher, address indexed trader, bool isBuy, uint256 bnb, uint256 fee);
    event RewardCredited(address indexed to, address indexed trader, uint256 amount, bool referral);
    event RewardsClaimed(address indexed to, uint256 amount);

    error NotALauncher();
    error NotLaunched();
    error TooLittleOut();
    error NoRewards();
    error Locked();
    error OnlyRouter();

    modifier nonReentrant() {
        if (_lock == 1) revert Locked();
        _lock = 1;
        _;
        _lock = 0;
    }

    constructor(address factory_, address router_, address wbnb_) {
        factory = ITapRouterFactory(factory_);
        router = IPancakeRouterLite(router_);
        wbnb = wbnb_;
        factory.registerTapRouter();
    }

    receive() external payable {
        if (msg.sender != address(router)) revert OnlyRouter();
    }

    /// @notice B after launch: swap `msg.value` minus the 0.5% fee for the launcher's token.
    function buy(address launcher, uint256 minOut, uint256 deadline) external payable nonReentrant {
        address token = _token(launcher);
        uint256 fee = (msg.value * FEE_BPS) / 10_000;
        _credit(launcher, fee);
        address[] memory path = new address[](2);
        path[0] = wbnb;
        path[1] = token;
        uint256 had = _balanceOf(token, msg.sender);
        router.swapExactETHForTokensSupportingFeeOnTransferTokens{value: msg.value - fee}(
            minOut, path, msg.sender, deadline
        );
        _record(launcher, true, msg.value, _balanceOf(token, msg.sender) - had);
        emit Swapped(launcher, msg.sender, true, msg.value, fee);
    }

    /// @notice S after launch: sell `amountIn` tokens (approved to this contract) for BNB, minus the 0.5% fee.
    function sell(address launcher, uint256 amountIn, uint256 minOut, uint256 deadline) external nonReentrant {
        address token = _token(launcher);
        uint256 before = _balanceOf(token, address(this));
        token.safeTransferFrom(msg.sender, address(this), amountIn);
        uint256 received = _balanceOf(token, address(this)) - before;
        if (!_approved[token]) {
            _approved[token] = true;
            token.safeApprove(address(router), type(uint256).max);
        }
        address[] memory path = new address[](2);
        path[0] = token;
        path[1] = wbnb;
        uint256 bnbBefore = address(this).balance;
        router.swapExactTokensForETHSupportingFeeOnTransferTokens(received, 0, path, address(this), deadline);
        uint256 out = address(this).balance - bnbBefore;
        uint256 fee = (out * FEE_BPS) / 10_000;
        if (out - fee < minOut) revert TooLittleOut();
        _credit(launcher, fee);
        _record(launcher, false, out - fee, amountIn);
        emit Swapped(launcher, msg.sender, false, out, fee);
        msg.sender.safeTransferETH(out - fee);
    }

    /// @notice Pay out `who`'s rewards to `who`. Anyone may trigger it.
    function claimRewards(address who) external nonReentrant {
        uint256 amount = rewards[who];
        if (amount == 0) revert NoRewards();
        rewards[who] = 0;
        emit RewardsClaimed(who, amount);
        who.safeTransferETH(amount);
    }

    function _token(address launcher) internal view returns (address token) {
        if (!factory.isLauncher(launcher)) revert NotALauncher();
        if (!ITapLauncherView(launcher).launched()) revert NotLaunched();
        token = ITapLauncherView(launcher).token();
    }

    /// @dev Half of the site fee to the trader's referrer, the rest to the House (all of it with no referrer).
    function _credit(address, uint256 fee) internal {
        if (fee == 0) return;
        address ref = factory.referrerOf(msg.sender);
        uint256 toRef = ref == address(0) ? 0 : fee / 2;
        if (toRef != 0) {
            rewards[ref] += toRef;
            rewardsEarned[ref] += toRef;
            emit RewardCredited(ref, msg.sender, toRef, true);
        }
        address h = factory.house();
        rewards[h] += fee - toRef;
        rewardsEarned[h] += fee - toRef;
        emit RewardCredited(h, msg.sender, fee - toRef, false);
    }

    function _record(address launcher, bool isBuy, uint256 bnb, uint256 tokens) internal {
        uint256 price = tokens == 0 ? 0 : (bnb * 1e18) / tokens; // effective BNB-wei per whole token
        TapPoint[] storage pts = _points[launcher];
        _userTaps[launcher][msg.sender].push(uint32(pts.length));
        pts.push(
            TapPoint({
                time: uint40(block.timestamp),
                isBuy: isBuy,
                bnb: uint96(bnb),
                price: uint112(price),
                user: msg.sender,
                tokens: uint96(tokens)
            })
        );
    }

    function pointCount(address launcher) external view returns (uint256) {
        return _points[launcher].length;
    }

    function getPoints(address launcher, uint256 start, uint256 n) external view returns (TapPoint[] memory out) {
        TapPoint[] storage pts = _points[launcher];
        uint256 len = pts.length;
        if (start >= len) return out;
        if (n > len - start) n = len - start;
        out = new TapPoint[](n);
        for (uint256 i; i < n; ++i) {
            out[i] = pts[start + i];
        }
    }

    function userTapIds(address launcher, address user) external view returns (uint32[] memory) {
        return _userTaps[launcher][user];
    }

    function _balanceOf(address token, address who) internal view returns (uint256 b) {
        (bool ok, bytes memory data) = token.staticcall(abi.encodeWithSignature("balanceOf(address)", who));
        if (ok && data.length >= 32) b = abi.decode(data, (uint256));
    }
}
