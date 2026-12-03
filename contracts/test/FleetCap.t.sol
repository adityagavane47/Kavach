// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Fixture} from "./utils/Fixture.sol";
import {FleetCap} from "../src/FleetCap.sol";

contract FleetCapTest is Fixture {
    uint256 internal W;

    function setUp() public override {
        super.setUp();
        W = cap.window();
        vm.warp(10 days);
    }

    function _consume(uint256 amount) internal {
        vm.prank(router);
        cap.consume(amount);
    }

    function test_window_is24h() public view {
        assertEq(W, 24 hours);
    }

    function test_onlyRouter() public {
        vm.prank(attacker);
        vm.expectRevert(FleetCap.NotRouter.selector);
        cap.consume(1);
    }

    function test_zeroAmount() public {
        vm.prank(router);
        vm.expectRevert(FleetCap.ZeroAmount.selector);
        cap.consume(0);
    }

    function test_consumeUpToCap() public {
        _consume(C_FLEET - 1);
        _consume(1);
        assertEq(cap.used(), C_FLEET);
        assertEq(cap.headroom(), 0);
    }

    function test_revert_overCap() public {
        _consume(C_FLEET - 10);
        vm.prank(router);
        vm.expectRevert(abi.encodeWithSelector(FleetCap.CapExceeded.selector, 11, 10));
        cap.consume(11);
    }

    /// Two agents firing together share the one cap.
    function test_sharedAcrossAgents() public {
        _consume(6_000e6); // alpha's trade
        vm.prank(router);
        vm.expectRevert(abi.encodeWithSelector(FleetCap.CapExceeded.selector, 6_000e6, 4_000e6));
        cap.consume(6_000e6); // gamma's trade
    }

    /// Sliding, not fixed: spending the full cap at the end of one day does not reset at midnight.
    function test_sliding_noReset() public {
        _consume(C_FLEET);
        vm.warp(block.timestamp + W - 1);
        assertEq(cap.headroom(), 0);
        vm.prank(router);
        vm.expectRevert(abi.encodeWithSelector(FleetCap.CapExceeded.selector, 1, 0));
        cap.consume(1);
        vm.warp(block.timestamp + 1); // exactly W later the entry expires
        assertEq(cap.headroom(), C_FLEET);
        _consume(C_FLEET);
    }

    function test_sliding_partialExpiry() public {
        _consume(4_000e6);
        vm.warp(block.timestamp + 12 hours);
        _consume(6_000e6);
        vm.warp(block.timestamp + 12 hours); // first entry expires
        assertEq(cap.used(), 6_000e6);
        _consume(4_000e6);
        assertEq(cap.used(), 10_000e6);
    }

    function test_capChangeAppliesAfterTimelock() public {
        _consume(C_FLEET);
        _changeNow(config.C_FLEET(), abi.encode(uint256(12_000e6))); // warps 24h, entry expires
        assertEq(cap.headroom(), 12_000e6);
    }

    function test_revert_tooManyEntries() public {
        for (uint256 i; i < cap.MAX_ACTIVE(); ++i) {
            _consume(1);
        }
        vm.prank(router);
        vm.expectRevert(FleetCap.TooManyEntries.selector);
        cap.consume(1);
    }

    /// For random consume sequences, usage over (now - W, now] never exceeds the cap, and used() matches a
    /// brute-force sum.
    function testFuzz_slidingWindowNeverExceedsCap(uint256 seed) public {
        uint256[] memory ts = new uint256[](40);
        uint256[] memory amt = new uint256[](40);
        uint256 n;
        for (uint256 i; i < 40; ++i) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            vm.warp(block.timestamp + (seed % 8 hours));
            uint256 amount = 1 + ((seed >> 64) % 5_000e6);
            vm.prank(router);
            try cap.consume(amount) {
                ts[n] = block.timestamp;
                amt[n] = amount;
                ++n;
            } catch {}
            uint256 sum;
            for (uint256 j; j < n; ++j) {
                if (ts[j] + W > block.timestamp) sum += amt[j];
            }
            assertLe(sum, C_FLEET);
            assertEq(cap.used(), sum);
        }
    }
}
