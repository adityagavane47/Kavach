// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {DeployCore} from "../../script/DeployCore.s.sol";
import {Config} from "../../src/Config.sol";
import {FleetCap} from "../../src/FleetCap.sol";
import {KavachRouter} from "../../src/KavachRouter.sol";
import {IKavachRouter} from "../../src/interfaces/IKavachRouter.sol";
import {TestToken} from "../../src/tokens/TestToken.sol";

/// @notice DeployCore on a Sepolia fork, then real KavachRouter -> SwapRouter02 -> kUSDC/kWETH pool swaps.
///         Trader accounts are plain addresses standing in for Bloxchain accounts. Skipped unless SEPOLIA_RPC is set.
contract DeployCoreForkTest is Test {
    DeployCore internal script;
    string internal cfg;
    TestToken internal usdc;
    TestToken internal weth;
    DeployCore.Accounts internal a;
    Config internal config;
    FleetCap internal cap;
    KavachRouter internal kr;

    function setUp() public {
        string memory rpc = vm.envOr("SEPOLIA_RPC", string(""));
        if (bytes(rpc).length == 0) vm.skip(true);
        vm.createSelectFork(rpc);

        cfg = vm.readFile(string.concat(vm.projectRoot(), "/config/sepolia.json"));
        string memory tp = vm.readFile(string.concat(vm.projectRoot(), "/deployments/11155111-tokens-pool.json"));
        usdc = TestToken(vm.parseJsonAddress(tp, ".kUSDC"));
        weth = TestToken(vm.parseJsonAddress(tp, ".kWETH"));
        a = DeployCore.Accounts({
            treasury: makeAddr("treasury"),
            alpha: makeAddr("alpha"),
            gamma: makeAddr("gamma"),
            delta: makeAddr("delta"),
            guardian: makeAddr("guardian"),
            risk: makeAddr("risk")
        });

        script = new DeployCore();
        DeployCore.Core memory c = script.deploy(cfg, address(usdc), address(weth), a, address(script));
        config = Config(c.config);
        cap = FleetCap(c.fleetCap);
        kr = KavachRouter(c.router);

        // Fund alpha with exactly its allocation and approve the router for exactly that.
        vm.startPrank(usdc.owner());
        usdc.mint(a.alpha, 1_000e6);
        vm.stopPrank();
        vm.prank(a.alpha);
        usdc.approve(address(kr), 1_000e6);
        vm.warp(block.timestamp + 1801); // 30 min of TWAP history on the fork
    }

    function test_fork_wiring() public view {
        assertEq(address(kr), script.predictRouter(cfg, address(script)));
        assertEq(config.router(), address(kr));
        assertEq(address(kr.config()), address(config));
        assertEq(address(kr.fleetCap()), address(cap));
        assertEq(address(kr.swapRouter()), vm.parseJsonAddress(cfg, ".uniswap.swapRouter02"));
        assertEq(config.owner(), a.treasury);
        assertTrue(config.isTrader(a.alpha) && config.isSlot(a.delta) && !config.isTrader(a.delta));
        (uint256 b, bool critical) = config.bound();
        assertEq(b, 130e6);
        assertFalse(critical);
    }

    /// The router address depends only on (CREATE2 deployer, salt, SwapRouter02, deployer EOA): not on nonces.
    function test_fork_routerAddressIndependentOfNonce() public {
        address before = script.predictRouter(cfg, address(this));
        new TestToken("x", "x", 18, address(this)); // bump this contract's nonce
        assertEq(script.predictRouter(cfg, address(this)), before);
    }

    function test_fork_realUniswapSwap() public {
        vm.prank(a.alpha);
        uint256 opId = kr.propose(IKavachRouter.Trade(address(usdc), address(weth), 3000, 100e6, 0));
        assertEq(uint8(kr.getOp(opId).status), uint8(IKavachRouter.Status.Executed));
        uint256 got = weth.balanceOf(a.alpha);
        emit log_named_uint("kWETH received for 100 kUSDC", got);
        // 100 kUSDC at ~3000 less the 0.3% pool fee, within the 1% TWAP floor.
        assertGt(got, uint256(100e6) * 1e12 / 3000 * 99 / 100);
        assertEq(cap.used(), 100e6);
        assertEq(usdc.balanceOf(address(kr)) + weth.balanceOf(address(kr)), 0);
    }

    function test_fork_decimalsBugHeld() public {
        vm.prank(usdc.owner());
        usdc.mint(a.alpha, 5_000e6);
        vm.prank(a.alpha);
        uint256 opId = kr.propose(IKavachRouter.Trade(address(usdc), address(weth), 3000, 5_000e6, 0));
        assertEq(uint8(kr.getOp(opId).status), uint8(IKavachRouter.Status.Held));
        assertEq(kr.getOp(opId).tier, 3);
        assertEq(weth.balanceOf(a.alpha), 0);
    }
}
