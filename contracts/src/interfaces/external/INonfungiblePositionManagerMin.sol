// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

/// @title Minimal Uniswap v3 NonfungiblePositionManager interface
/// @notice Subset of Uniswap/v3-periphery INonfungiblePositionManager + IPoolInitializer used by Kavach scripts.
/// @dev Declared locally because the periphery interface pulls in OpenZeppelin 3.x ERC721 interfaces.
interface INonfungiblePositionManagerMin {
    struct MintParams {
        address token0;
        address token1;
        uint24 fee;
        int24 tickLower;
        int24 tickUpper;
        uint256 amount0Desired;
        uint256 amount1Desired;
        uint256 amount0Min;
        uint256 amount1Min;
        address recipient;
        uint256 deadline;
    }

    /// @notice Creates a pool if it does not exist, then initializes it if not initialized.
    function createAndInitializePoolIfNecessary(address token0, address token1, uint24 fee, uint160 sqrtPriceX96)
        external
        payable
        returns (address pool);

    /// @notice Mints a new liquidity position NFT.
    function mint(MintParams calldata params)
        external
        payable
        returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1);
}
