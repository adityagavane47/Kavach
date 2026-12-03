// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

/// @title Minimal Uniswap SwapRouter02 (IV3SwapRouter) interface
/// @notice Source: Uniswap/swap-router-contracts contracts/interfaces/IV3SwapRouter.sol. Note: no deadline field.
interface ISwapRouter02Min {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}
