// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {KavachChecks as K} from "../src/lib/KavachChecks.sol";

contract KavachChecksTest is Test {
    address internal constant A = address(0xA);
    address internal constant B = address(0xB);

    function _rules() internal pure returns (K.Rules memory r) {
        r = K.Rules({
            paused: false,
            frozen: false,
            isTrader: true,
            pairAllowed: true,
            positionCapOut: 5e18,
            fleetHeadroom: 10_000e6
        });
    }

    function _proposal() internal pure returns (K.Proposal memory p) {
        p = K.Proposal({tokenIn: A, tokenOut: B, amountIn: 100e6, notional: 100e6, twapOut: 1e17, balanceOut: 0});
    }

    // ------------------------------------------------------------ validate

    function test_validate_ok() public pure {
        assertEq(K.validate(_rules(), _proposal()), K.OK);
    }

    function test_validate_paused() public pure {
        K.Rules memory r = _rules();
        r.paused = true;
        r.frozen = true; // paused wins (checked first)
        assertEq(K.validate(r, _proposal()), K.PAUSED);
    }

    function test_validate_notTrader() public pure {
        K.Rules memory r = _rules();
        r.isTrader = false;
        assertEq(K.validate(r, _proposal()), K.NOT_TRADER);
    }

    function test_validate_frozen() public pure {
        K.Rules memory r = _rules();
        r.frozen = true;
        assertEq(K.validate(r, _proposal()), K.FROZEN);
    }

    function test_validate_sameToken() public pure {
        K.Proposal memory p = _proposal();
        p.tokenOut = A;
        assertEq(K.validate(_rules(), p), K.SAME_TOKEN);
    }

    function test_validate_zeroAmount() public pure {
        K.Proposal memory p = _proposal();
        p.amountIn = 0;
        assertEq(K.validate(_rules(), p), K.ZERO_AMOUNT);
    }

    function test_validate_pairNotAllowed() public pure {
        K.Rules memory r = _rules();
        r.pairAllowed = false;
        assertEq(K.validate(r, _proposal()), K.PAIR_NOT_ALLOWED);
    }

    function test_validate_fleetCap() public pure {
        K.Rules memory r = _rules();
        r.fleetHeadroom = 99e6;
        assertEq(K.validate(r, _proposal()), K.FLEET_CAP);
        r.fleetHeadroom = 100e6; // exactly the headroom is allowed
        assertEq(K.validate(r, _proposal()), K.OK);
    }

    function test_validate_positionCap() public pure {
        K.Proposal memory p = _proposal();
        p.balanceOut = 5e18 - 1e17 + 1;
        assertEq(K.validate(_rules(), p), K.POSITION_CAP);
        p.balanceOut = 5e18 - 1e17;
        assertEq(K.validate(_rules(), p), K.OK);
    }

    // ------------------------------------------------------------ effectiveMinOut

    function test_effectiveMinOut_floorWhenAgentLower() public pure {
        assertEq(K.effectiveMinOut(0, 1000, 100), 990);
        assertEq(K.effectiveMinOut(500, 1000, 100), 990);
    }

    function test_effectiveMinOut_agentWhenHigher() public pure {
        assertEq(K.effectiveMinOut(995, 1000, 100), 995);
    }

    function test_effectiveMinOut_roundsUp() public pure {
        // 999 * 0.99 = 989.01 -> 990
        assertEq(K.effectiveMinOut(0, 999, 100), 990);
    }

    /// The agent can never push the floor below TWAP * (1 - s_max).
    function testFuzz_effectiveMinOut_neverBelowFloor(uint256 agentMinOut, uint128 twapOut, uint16 sMax) public pure {
        uint256 s = bound(sMax, 0, 10_000);
        agentMinOut = bound(agentMinOut, 0, type(uint128).max);
        uint256 out = K.effectiveMinOut(agentMinOut, twapOut, s);
        assertGe(out, agentMinOut);
        assertGe(out * 10_000, uint256(twapOut) * (10_000 - s));
    }

    // ------------------------------------------------------------ tierOf

    function test_tierOf_boundaries() public pure {
        assertEq(K.tierOf(499e6, 500e6, 2_000e6), 1);
        assertEq(K.tierOf(500e6, 500e6, 2_000e6), 2);
        assertEq(K.tierOf(2_000e6, 500e6, 2_000e6), 2);
        assertEq(K.tierOf(2_000e6 + 1, 500e6, 2_000e6), 3);
    }

    /// The 100x "decimals bug" trade of a normal 50 kUSDC order is never tier 1.
    function test_tierOf_decimalsBugIsHeld() public pure {
        assertEq(K.tierOf(50e6 * 100, 500e6, 2_000e6), 3);
    }

    // ------------------------------------------------------------ lossBound

    function test_lossBound_defaults() public pure {
        // 10,000 kUSDC * ceil(24h/24h) * (1% + 0.3%) = 130 kUSDC
        assertEq(K.lossBound(10_000e6, 24 hours, 24 hours, 100, 3000), 130e6);
    }

    function test_lossBound_ceilWindows() public pure {
        assertEq(K.lossBound(10_000e6, 24 hours + 1, 24 hours, 100, 3000), 260e6);
        assertEq(K.lossBound(10_000e6, 12 hours, 24 hours, 100, 3000), 130e6);
    }

    function test_withinPositionCap() public pure {
        assertTrue(K.withinPositionCap(5, 5));
        assertFalse(K.withinPositionCap(6, 5));
    }
}
