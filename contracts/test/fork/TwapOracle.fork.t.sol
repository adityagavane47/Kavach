// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {TwapOracle} from "../../src/lib/TwapOracle.sol";

/// @notice TwapOracle against the deployed Sepolia kUSDC/kWETH pool. Skipped unless SEPOLIA_RPC is set.
contract TwapOracleForkTest is Test {
    address internal usdc;
    address internal weth;
    address internal pool;

    function setUp() public {
        string memory rpc = vm.envOr("SEPOLIA_RPC", string(""));
        if (bytes(rpc).length == 0) vm.skip(true);
        vm.createSelectFork(rpc);
        string memory d = vm.readFile(string.concat(vm.projectRoot(), "/deployments/11155111-tokens-pool.json"));
        usdc = vm.parseJsonAddress(d, ".kUSDC");
        weth = vm.parseJsonAddress(d, ".kWETH");
        pool = vm.parseJsonAddress(d, ".pool");
    }

    function test_fork_quoteNear3000() public {
        vm.warp(block.timestamp + 1801); // make sure 30 min of history exists on the fork
        uint256 out = TwapOracle.quote(pool, 1800, 1e18, weth, usdc);
        emit log_named_uint("1 kWETH in kUSDC (30m TWAP)", out);
        assertApproxEqRel(out, 3000e6, 0.01e18);
    }
}
