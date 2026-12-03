// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IConfig
/// @notice Read surface of Kavach Config used by KavachRouter, FleetCap, scripts and the dashboard.
interface IConfig {
    event RuleChangeQueued(uint256 indexed id, bytes32 indexed key, bytes oldData, bytes newData, uint256 eta);
    event RuleChangeCancelled(uint256 indexed id, bytes32 indexed key, address by);
    event RuleChangeExecuted(uint256 indexed id, bytes32 indexed key, bytes newData);
    event FleetPaused(address by);
    event FleetUnpaused();
    event AgentFrozen(address indexed account, address by);
    event AgentUnfrozen(address indexed account);
    event AgentActivated(address indexed account, address by);
    event BoundUpdated(uint256 bound);

    function owner() external view returns (address);
    function guardian() external view returns (address);
    function risk() external view returns (address);
    function treasury() external view returns (address);
    function router() external view returns (address);
    function quoteToken() external view returns (address);

    function cFleet() external view returns (uint256);
    function t1() external view returns (uint256);
    function t2() external view returns (uint256);
    function sMaxBps() external view returns (uint256);
    function twapWindow() external view returns (uint32);
    function holdPeriod() external view returns (uint256);
    function FLEET_WINDOW() external view returns (uint256);
    function DELAY() external view returns (uint256);

    function paused() external view returns (bool);
    function frozen(address account) external view returns (bool);
    function isTrader(address account) external view returns (bool);
    function isSlot(address account) external view returns (bool);
    function positionCap(address token) external view returns (uint256);
    function poolFor(address tokenA, address tokenB, uint24 fee) external view returns (address);

    function pause() external;
    function freeze(address account) external;
    function activate(address account) external;

    function bound() external view returns (uint256 b, bool criticalChangePending);
}
