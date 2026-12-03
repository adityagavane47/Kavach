// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @title KavachChecks
/// @notice Pure trade checks used by KavachRouter. No storage reads: the router loads every input into memory
///         first, so these can later be ported to a Zodiac Roles custom condition.
/// @dev Unaudited hackathon code.
library KavachChecks {
    uint256 internal constant BPS = 10_000;
    uint256 internal constant PIPS = 1_000_000; // Uniswap fee unit: 3000 = 0.3%

    bytes32 internal constant OK = bytes32(0);
    bytes32 internal constant PAUSED = "PAUSED";
    bytes32 internal constant FROZEN = "FROZEN";
    bytes32 internal constant NOT_TRADER = "NOT_TRADER";
    bytes32 internal constant SAME_TOKEN = "SAME_TOKEN";
    bytes32 internal constant ZERO_AMOUNT = "ZERO_AMOUNT";
    bytes32 internal constant PAIR_NOT_ALLOWED = "PAIR_NOT_ALLOWED";
    bytes32 internal constant FLEET_CAP = "FLEET_CAP";
    bytes32 internal constant POSITION_CAP = "POSITION_CAP";

    uint8 internal constant TIER_NOW = 1; // executes immediately
    uint8 internal constant TIER_RISK = 2; // held for the risk co-signer
    uint8 internal constant TIER_GUARDIAN = 3; // held for the guardian

    /// @notice Rule values loaded from Config / FleetCap for one proposal.
    struct Rules {
        bool paused;
        bool frozen;
        bool isTrader;
        bool pairAllowed;
        uint256 positionCapOut; // max balance of tokenOut the account may hold after the trade
        uint256 fleetHeadroom; // FleetCap headroom in the current window (kUSDC base units)
    }

    /// @notice One proposal, with chain-derived values (TWAP quote, notional, balance) filled in by the router.
    struct Proposal {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint256 notional; // amountIn valued in kUSDC at the TWAP
        uint256 twapOut; // amountIn valued in tokenOut at the TWAP
        uint256 balanceOut; // account's tokenOut balance before the trade
    }

    /// @notice Runs every pre-trade check in a fixed order.
    /// @return reason OK (zero) if the proposal passes, otherwise the first failing reason
    function validate(Rules memory r, Proposal memory p) internal pure returns (bytes32 reason) {
        if (r.paused) return PAUSED;
        if (!r.isTrader) return NOT_TRADER;
        if (r.frozen) return FROZEN;
        if (p.tokenIn == p.tokenOut) return SAME_TOKEN;
        if (p.amountIn == 0) return ZERO_AMOUNT;
        if (!r.pairAllowed) return PAIR_NOT_ALLOWED;
        if (p.notional > r.fleetHeadroom) return FLEET_CAP;
        if (!withinPositionCap(p.balanceOut + p.twapOut, r.positionCapOut)) return POSITION_CAP;
        return OK;
    }

    /// @notice Lowest acceptable output: the TWAP quote less s_max, rounded up. Agents can raise it, never lower it.
    /// @param agentMinOut The minOut the agent asked for
    /// @param twapOut amountIn valued in tokenOut at the TWAP
    /// @param sMaxBps Max slippage against the TWAP, in basis points
    /// @return max(agentMinOut, ceil(twapOut * (1 - sMax)))
    function effectiveMinOut(uint256 agentMinOut, uint256 twapOut, uint256 sMaxBps) internal pure returns (uint256) {
        uint256 floor_ = Math.mulDiv(twapOut, BPS - sMaxBps, BPS, Math.Rounding.Ceil);
        return agentMinOut > floor_ ? agentMinOut : floor_;
    }

    /// @notice Approval tier for a notional: < t1 now, t1..t2 risk, > t2 guardian.
    /// @param notional Trade value in kUSDC base units
    /// @param t1 First threshold
    /// @param t2 Second threshold (t1 <= t2)
    /// @return Tier 1, 2 or 3
    function tierOf(uint256 notional, uint256 t1, uint256 t2) internal pure returns (uint8) {
        if (notional < t1) return TIER_NOW;
        if (notional <= t2) return TIER_RISK;
        return TIER_GUARDIAN;
    }

    /// @notice True if the post-trade balance stays within the per-token position cap.
    function withinPositionCap(uint256 balanceAfter, uint256 cap) internal pure returns (bool) {
        return balanceAfter <= cap;
    }

    /// @notice B(T) = C_fleet * ceil(T / W) * (s_max + f_pool), rounded up.
    /// @param cFleet Fleet notional cap per window (kUSDC base units)
    /// @param horizon T, seconds (the rule-change time-lock)
    /// @param window W, seconds
    /// @param sMaxBps Max slippage in basis points
    /// @param feePips Largest allowed pool fee in Uniswap pips (3000 = 0.3%)
    /// @return The loss bound in kUSDC base units
    function lossBound(uint256 cFleet, uint256 horizon, uint256 window, uint256 sMaxBps, uint256 feePips)
        internal
        pure
        returns (uint256)
    {
        uint256 windows = Math.ceilDiv(horizon, window);
        uint256 ratePips = sMaxBps * (PIPS / BPS) + feePips;
        return Math.mulDiv(cFleet * windows, ratePips, PIPS, Math.Rounding.Ceil);
    }
}
