// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IFleetCap
/// @notice One notional cap shared by every trader account over a sliding window.
interface IFleetCap {
    event FleetCapConsumed(uint256 amount, uint256 usedInWindow, uint256 cap);

    function consume(uint256 amount) external;
    function used() external view returns (uint256);
    function headroom() external view returns (uint256);
}
