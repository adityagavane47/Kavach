// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

import {IUniswapV3Pool} from "@uniswap/v3-core/contracts/interfaces/IUniswapV3Pool.sol";
import {OracleLibrary} from "@uniswap/v3-periphery/contracts/libraries/OracleLibrary.sol";

/// @title TwapOracle
/// @notice Time-weighted average price from a Uniswap v3 pool's `observe()`.
/// @dev Mean-tick logic follows OracleLibrary.consult; the tick-to-amount conversion is OracleLibrary.getQuoteAtTick.
///      Source: Uniswap/v3-periphery branch `0.8`, contracts/libraries/OracleLibrary.sol (GPL-2.0-or-later),
///      with TickMath/FullMath from Uniswap/v3-core branch `0.8`. `consult` itself is not called because it also
///      computes harmonic-mean liquidity, which we do not need and which can divide by zero.
///      The pool must have enough observation history (cardinality raised) or `observe` reverts with "OLD".
library TwapOracle {
    error ZeroWindow();
    error AmountTooLarge(uint256 amount);

    /// @notice Arithmetic mean tick over the last `window` seconds, rounded towards negative infinity.
    /// @param pool Uniswap v3 pool
    /// @param window Look-back in seconds (non-zero)
    /// @return meanTick The time-weighted average tick
    function meanTick(address pool, uint32 window) internal view returns (int24) {
        if (window == 0) revert ZeroWindow();
        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = window;
        secondsAgos[1] = 0;
        (int56[] memory tickCumulatives,) = IUniswapV3Pool(pool).observe(secondsAgos);

        int56 delta = tickCumulatives[1] - tickCumulatives[0];
        int56 w = int56(uint56(window));
        int24 tick = int24(delta / w);
        if (delta < 0 && (delta % w != 0)) tick--;
        return tick;
    }

    /// @notice Value of `amountIn` of `tokenIn` in `tokenOut` at the TWAP.
    /// @param pool Uniswap v3 pool containing both tokens
    /// @param window Look-back in seconds
    /// @param amountIn Amount of tokenIn (must fit in uint128)
    /// @param tokenIn Base token
    /// @param tokenOut Quote token
    /// @return Amount of tokenOut
    function quote(address pool, uint32 window, uint256 amountIn, address tokenIn, address tokenOut)
        internal
        view
        returns (uint256)
    {
        if (amountIn > type(uint128).max) revert AmountTooLarge(amountIn);
        return OracleLibrary.getQuoteAtTick(meanTick(pool, window), uint128(amountIn), tokenIn, tokenOut);
    }
}
