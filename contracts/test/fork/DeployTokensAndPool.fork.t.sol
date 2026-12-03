// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IUniswapV3Pool} from "@uniswap/v3-core/contracts/interfaces/IUniswapV3Pool.sol";
import {DeployTokensAndPool} from "../../script/DeployTokensAndPool.s.sol";

/// @notice Runs the real deploy script against a Sepolia fork (real Uniswap v3 factory + position manager).
/// @dev Skipped unless SEPOLIA_RPC is set.
contract DeployTokensAndPoolForkTest is Test {
    DeployTokensAndPool internal script;

    function setUp() public {
        string memory rpc = vm.envOr("SEPOLIA_RPC", string(""));
        if (bytes(rpc).length == 0) vm.skip(true);
        vm.createSelectFork(rpc);
        script = new DeployTokensAndPool();
    }

    function test_fork_deploysPoolWithTwap() public {
        DeployTokensAndPool.Result memory r = script.run();

        IUniswapV3Pool pool = IUniswapV3Pool(r.pool);
        assertEq(pool.fee(), 3000);
        assertGt(r.liquidity, 0);
        (,,, uint16 cardinality, uint16 cardinalityNext,,) = pool.slot0();
        assertEq(cardinality, 1);
        assertEq(cardinalityNext, 100);

        // A 30-minute TWAP is unavailable until the pool has 30 minutes of history.
        uint32[] memory ago = new uint32[](2);
        ago[0] = 1800;
        vm.expectRevert(bytes("OLD"));
        pool.observe(ago);

        vm.warp(block.timestamp + 1801);
        vm.roll(block.number + 150);
        (int56[] memory tc,) = pool.observe(ago);
        int24 meanTick = int24((tc[1] - tc[0]) / 1800);
        (, int24 spotTick,,,,,) = pool.slot0();
        assertEq(meanTick, spotTick, "no trades: TWAP tick == spot tick");
    }
}
