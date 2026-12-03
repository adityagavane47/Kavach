// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {TwapOracle} from "../src/lib/TwapOracle.sol";
import {MockPool} from "./utils/Mocks.sol";

/// @dev Exposes the internal library so reverts can be expected.
contract TwapHarness {
    function meanTick(address pool, uint32 window) external view returns (int24) {
        return TwapOracle.meanTick(pool, window);
    }

    function quote(address pool, uint32 window, uint256 amountIn, address tokenIn, address tokenOut)
        external
        view
        returns (uint256)
    {
        return TwapOracle.quote(pool, window, amountIn, tokenIn, tokenOut);
    }
}

contract TwapOracleTest is Test {
    TwapHarness internal h = new TwapHarness();
    MockPool internal pool;
    // token0 < token1, as on Sepolia: kUSDC (0x93D8...) < kWETH (0xaa56...)
    address internal constant USDC = address(0x1000);
    address internal constant WETH = address(0x2000);
    int24 internal constant TICK_3000 = 196256; // 1e18 / 3000e6 = 1.0001^196256 (rounded down)

    function setUp() public {
        vm.warp(1_000_000);
        pool = new MockPool();
        pool.setTick(TICK_3000);
        vm.warp(block.timestamp + 1 hours);
    }

    function test_meanTick_constant() public view {
        assertEq(h.meanTick(address(pool), 1800), TICK_3000);
    }

    function test_quote_wethToUsdc() public view {
        uint256 out = h.quote(address(pool), 1800, 1e18, WETH, USDC);
        assertApproxEqRel(out, 3000e6, 0.0002e18); // within 2 bps (tick granularity is 1 bp)
    }

    function test_quote_usdcToWeth() public view {
        uint256 out = h.quote(address(pool), 1800, 3000e6, USDC, WETH);
        assertApproxEqRel(out, 1e18, 0.0002e18);
    }

    function test_meanTick_roundsTowardNegativeInfinity() public {
        pool.setRaw(0, -1801); // -1801 / 1800 = -1.0006 -> -2
        assertEq(h.meanTick(address(pool), 1800), -2);
        pool.setRaw(0, -1800);
        assertEq(h.meanTick(address(pool), 1800), -1);
        pool.setRaw(0, 1801);
        assertEq(h.meanTick(address(pool), 1800), 1);
    }

    function test_revert_notEnoughHistory() public {
        pool.setTick(TICK_3000); // history restarts now
        vm.expectRevert(bytes("OLD"));
        h.meanTick(address(pool), 1800);
    }

    function test_revert_zeroWindow() public {
        vm.expectRevert(TwapOracle.ZeroWindow.selector);
        h.meanTick(address(pool), 0);
    }

    function test_revert_amountTooLarge() public {
        uint256 big = uint256(type(uint128).max) + 1;
        vm.expectRevert(abi.encodeWithSelector(TwapOracle.AmountTooLarge.selector, big));
        h.quote(address(pool), 1800, big, WETH, USDC);
    }
}
