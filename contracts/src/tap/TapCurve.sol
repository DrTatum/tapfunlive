// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FixedPointMathLib} from "solady/utils/FixedPointMathLib.sol";

/// @title TapCurve
/// @notice The pre-launch price curve of a Tap Fun Live round.
///
///         Price rises linearly from p0 to 2·p0 as the curve sells its `S` tokens:
///
///             p(s) = p0 · (1 + s/S),      p0 = 2T / (3S)
///
///         so the BNB held by the curve after `s` tokens are sold is the integral
///
///             R(s) = T · (2x + x²) / 3,   x = s / S,   R(S) = T
///
///         and the inverse used to price a buy is
///
///             x = sqrt(1 + 3R/T) − 1.
///
///         All rounding goes against the trader, so `R(sold)` can never exceed what the curve holds.
library TapCurve {
    uint256 internal constant WAD = 1e18;

    /// @dev BNB held by the curve after `s` of `S` tokens are sold, for a raise target `T`. Rounds down.
    function reserveAt(uint256 s, uint256 S, uint256 T) internal pure returns (uint256) {
        if (s >= S) return T;
        // T · (2sS + s²) / (3S²)
        return FixedPointMathLib.fullMulDiv(T, 2 * s * S + s * s, 3 * S * S);
    }

    /// @dev Largest `s` with `reserveAt(s) <= r`, up to rounding that can only make `s` smaller.
    function soldAt(uint256 r, uint256 S, uint256 T) internal pure returns (uint256 s) {
        if (r >= T) return S;
        uint256 y = WAD * WAD + FixedPointMathLib.fullMulDiv(3 * r, WAD * WAD, T);
        uint256 root = FixedPointMathLib.sqrt(y); // floor, WAD-scaled
        if (root <= WAD) return 0;
        s = FixedPointMathLib.fullMulDiv(S, root - WAD, WAD);
        if (s > S) s = S;
        // sqrt and mulDiv both floor, so this is a guard, not a loop.
        if (s > 0 && reserveAt(s, S, T) > r) s -= 1;
    }

    /// @dev Spot price in BNB-wei per whole token (1e18 units), at `s` sold.
    function priceAt(uint256 s, uint256 S, uint256 T) internal pure returns (uint256) {
        // p(s) = 2T/(3S) · (1 + s/S), scaled to a whole token
        return FixedPointMathLib.fullMulDiv(2 * T * WAD, S + s, 3 * S * S);
    }
}
