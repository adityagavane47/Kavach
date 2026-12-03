// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IConfig} from "./interfaces/IConfig.sol";
import {IFleetCap} from "./interfaces/IFleetCap.sol";

/// @title FleetCap
/// @notice One notional cap (Config.cFleet, in kUSDC) shared by every trader account over an exact sliding window
///         of Config.FLEET_WINDOW seconds: at every consume, the sum of consumption in (now - W, now] stays <= cap.
///         So any interval of length W sees at most cap, and any horizon T sees at most cap * ceil(T / W).
/// @dev Only Config.router may consume. Each consume is stored as an entry; expired entries are pruned from the
///      head, so each entry is written and pruned once. MAX_ACTIVE bounds the live entries (and the gas of a prune).
///      Unaudited hackathon code.
contract FleetCap is IFleetCap {
    /// @notice Max live entries inside one window; consume reverts beyond it.
    uint256 public constant MAX_ACTIVE = 512;

    error NotRouter();
    error CapExceeded(uint256 requested, uint256 headroom);
    error TooManyEntries();
    error ZeroAmount();
    error ZeroAddress();

    struct Entry {
        uint64 ts;
        uint192 amount;
    }

    IConfig public immutable config;
    /// @notice Window W in seconds, fixed at deploy (copied from Config.FLEET_WINDOW).
    uint256 public immutable window;

    Entry[] internal _entries;
    uint256 public head;
    uint256 internal _used;

    /// @param config_ Kavach Config
    constructor(IConfig config_) {
        if (address(config_) == address(0)) revert ZeroAddress();
        config = config_;
        window = config_.FLEET_WINDOW();
    }

    /// @notice Charge `amount` of notional against the fleet cap. Reverts if it would exceed the cap. Router only.
    /// @param amount Notional in kUSDC base units
    function consume(uint256 amount) external {
        if (msg.sender != config.router()) revert NotRouter();
        if (amount == 0) revert ZeroAmount();
        if (amount > type(uint192).max) revert CapExceeded(amount, 0);
        _prune();
        uint256 cap = config.cFleet();
        uint256 room = cap > _used ? cap - _used : 0;
        if (amount > room) revert CapExceeded(amount, room);
        if (_entries.length - head >= MAX_ACTIVE) revert TooManyEntries();
        _used += amount;
        _entries.push(Entry({ts: uint64(block.timestamp), amount: uint192(amount)}));
        emit FleetCapConsumed(amount, _used, cap);
    }

    /// @notice Notional used in the current sliding window.
    function used() public view returns (uint256 u) {
        u = _used;
        uint256 n = _entries.length;
        for (uint256 i = head; i < n; ++i) {
            Entry memory e = _entries[i];
            if (!_expired(e.ts)) break;
            u -= e.amount;
        }
    }

    /// @notice Notional still available in the current sliding window.
    function headroom() external view returns (uint256) {
        uint256 cap = config.cFleet();
        uint256 u = used();
        return cap > u ? cap - u : 0;
    }

    function _prune() internal {
        uint256 h = head;
        uint256 n = _entries.length;
        uint256 u = _used;
        while (h < n) {
            Entry memory e = _entries[h];
            if (!_expired(e.ts)) break;
            u -= e.amount;
            delete _entries[h];
            ++h;
        }
        head = h;
        _used = u;
    }

    /// @dev An entry at ts counts while ts > now - W, i.e. it expires once ts + W <= now.
    function _expired(uint64 ts) internal view returns (bool) {
        return uint256(ts) + window <= block.timestamp;
    }
}
