// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {FullMath} from "@uniswap/v3-core/contracts/libraries/FullMath.sol";
import {TickMath} from "@uniswap/v3-core/contracts/libraries/TickMath.sol";
import {IUniswapV3Pool} from "@uniswap/v3-core/contracts/interfaces/IUniswapV3Pool.sol";
import {TestToken} from "../src/tokens/TestToken.sol";
import {INonfungiblePositionManagerMin} from "../src/interfaces/external/INonfungiblePositionManagerMin.sol";

/// @title DeepenPool
/// @notice Mints test tokens and adds full-range liquidity to the existing kUSDC/kWETH 0.3% pool at its CURRENT
///         price, so a fleet-sized burst of swaps moves the price far less than the 1% TWAP floor and the
///         FleetCap (not the floor) is what stops it. Defaults: 9,000,000 kUSDC + 3,000 kWETH.
/// @dev The sender must be the owner of both test tokens (mint is owner-only). It does not touch Config, FleetCap,
///      KavachRouter or any deployment file. Run (do not run it unattended):
///      forge script script/DeepenPool.s.sol --rpc-url sepolia --account owner --sender <owner> --broadcast
///      Optional env: DEEPEN_KUSDC, DEEPEN_KWETH (whole tokens), KAVACH_DEPLOYMENTS_DIR (default "deployments").
contract DeepenPool is Script {
    address internal constant FORGE_DEFAULT_SENDER = 0x1804c8AB1F12E6bbf3894d4083f33e07309d1f38;
    int24 internal constant TICK_SPACING_3000 = 60;

    error WrongChain(uint256 chainId);
    error DefaultSender();
    error NotTokenOwner(address token, address owner);
    error PriceOffConfig(uint160 expectedSqrt, uint160 actualSqrt);

    struct Ctx {
        TestToken usdc;
        TestToken weth;
        IUniswapV3Pool pool;
        INonfungiblePositionManagerMin npm;
        uint24 fee;
        uint256 usdcAmt;
        uint256 wethAmt;
        bool wethIsToken0;
    }

    /// @notice Entry point used by `forge script`.
    /// @return positionId The new NonfungiblePositionManager position
    /// @return liquidity Liquidity added
    function run() external returns (uint256 positionId, uint128 liquidity) {
        Ctx memory c = _load();
        console2.log("owner            ", msg.sender);
        console2.log("kUSDC to add     ", c.usdcAmt);
        console2.log("kWETH to add     ", c.wethAmt);

        vm.startBroadcast(msg.sender);
        c.usdc.mint(msg.sender, c.usdcAmt);
        c.weth.mint(msg.sender, c.wethAmt);
        c.usdc.approve(address(c.npm), c.usdcAmt);
        c.weth.approve(address(c.npm), c.wethAmt);
        uint256 used0;
        uint256 used1;
        (positionId, liquidity, used0, used1) = c.npm.mint(_mintParams(c));
        vm.stopBroadcast();

        console2.log("positionId       ", positionId);
        console2.log("liquidity        ", uint256(liquidity));
        console2.log("token0 used      ", used0);
        console2.log("token1 used      ", used1);
    }

    function _load() internal view returns (Ctx memory c) {
        string memory cfg = vm.readFile(string.concat(vm.projectRoot(), "/config/sepolia.json"));
        if (block.chainid != vm.parseJsonUint(cfg, ".chainId")) revert WrongChain(block.chainid);
        if (msg.sender == FORGE_DEFAULT_SENDER) revert DefaultSender();
        string memory dir =
            string.concat(vm.projectRoot(), "/", vm.envOr("KAVACH_DEPLOYMENTS_DIR", string("deployments")));
        string memory tp = vm.readFile(string.concat(dir, "/11155111-tokens-pool.json"));

        c.usdc = TestToken(vm.parseJsonAddress(tp, ".kUSDC"));
        c.weth = TestToken(vm.parseJsonAddress(tp, ".kWETH"));
        c.pool = IUniswapV3Pool(vm.parseJsonAddress(tp, ".pool"));
        c.npm = INonfungiblePositionManagerMin(vm.parseJsonAddress(cfg, ".uniswap.positionManager"));
        c.fee = uint24(vm.parseJsonUint(cfg, ".pool.fee"));
        if (c.usdc.owner() != msg.sender) revert NotTokenOwner(address(c.usdc), c.usdc.owner());
        if (c.weth.owner() != msg.sender) revert NotTokenOwner(address(c.weth), c.weth.owner());

        // Refuse to add liquidity if the pool price has drifted more than ~5% from the configured price: the
        // position would then be lopsided, and a testnet pool this thin can be pushed around.
        c.wethIsToken0 = address(c.weth) < address(c.usdc);
        uint160 expected = _sqrtPriceX96(c.wethIsToken0, vm.parseJsonUint(cfg, ".pool.kUsdcPerKWeth"));
        (uint160 actual,,,,,,) = c.pool.slot0();
        if (actual < expected * 975 / 1000 || actual > expected * 1025 / 1000) revert PriceOffConfig(expected, actual);

        c.usdcAmt = vm.envOr("DEEPEN_KUSDC", uint256(9_000_000)) * 1e6;
        c.wethAmt = vm.envOr("DEEPEN_KWETH", uint256(3_000)) * 1e18;
    }

    /// @dev The position manager takes the amounts that match the pool's current price; the surplus of the larger
    ///      side stays with the owner. Minimums are 0: the price was checked in _load and this is a testnet.
    function _mintParams(Ctx memory c) internal view returns (INonfungiblePositionManagerMin.MintParams memory) {
        int24 maxTick = (TickMath.MAX_TICK / TICK_SPACING_3000) * TICK_SPACING_3000;
        (address t0, address t1) =
            c.wethIsToken0 ? (address(c.weth), address(c.usdc)) : (address(c.usdc), address(c.weth));
        (uint256 a0, uint256 a1) = c.wethIsToken0 ? (c.wethAmt, c.usdcAmt) : (c.usdcAmt, c.wethAmt);
        return INonfungiblePositionManagerMin.MintParams({
            token0: t0,
            token1: t1,
            fee: c.fee,
            tickLower: -maxTick,
            tickUpper: maxTick,
            amount0Desired: a0,
            amount1Desired: a1,
            amount0Min: 0,
            amount1Min: 0,
            recipient: msg.sender,
            deadline: block.timestamp + 1 hours
        });
    }

    function _sqrtPriceX96(bool wethIsToken0, uint256 kUsdcPerKWeth) internal pure returns (uint160) {
        (uint256 num, uint256 den) =
            wethIsToken0 ? (kUsdcPerKWeth * 1e6, uint256(1e18)) : (uint256(1e18), kUsdcPerKWeth * 1e6);
        return uint160(Math.sqrt(FullMath.mulDiv(num, 1 << 192, den)));
    }
}
