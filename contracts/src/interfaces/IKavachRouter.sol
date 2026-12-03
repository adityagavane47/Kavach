// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IKavachRouter
/// @notice The only path for value in Kavach: trader Bloxchain account -> KavachRouter -> Uniswap v3.
/// @dev Fleet-level events (AgentFrozen, FleetPaused, BoundUpdated, rule changes) are emitted by Config.
interface IKavachRouter {
    /// @notice A trade request. There is no recipient: output always goes to the calling account.
    struct Trade {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        uint256 amountIn;
        uint256 minOut;
    }

    enum Status {
        None,
        Held,
        Executed,
        Cancelled,
        Expired
    }

    struct Op {
        address account;
        address tokenIn;
        address tokenOut;
        uint24 fee;
        uint8 tier;
        Status status;
        uint64 deadline;
        uint256 amountIn;
        uint256 minOut;
    }

    event TradeExecuted(uint256 indexed opId, address indexed account, uint256 amountIn, uint256 amountOut);
    event TradeHeld(uint256 indexed opId, address indexed account, uint8 tier, uint256 deadline);
    event TradeRejected(address indexed account, bytes32 reason);
    event TradeApproved(uint256 indexed opId, address by);
    event TradeCancelled(uint256 indexed opId, address by);
    event TradeExpired(uint256 indexed opId);
    event FundsRecalled(address indexed account, address indexed token, uint256 amount, address treasury);

    function propose(Trade calldata t) external returns (uint256 opId);
    function approve(uint256 opId) external;
    function cancel(uint256 opId) external;
    function expire(uint256 opId) external;
    function freeze(address account) external;
    function pause() external;
    function recall(address account, address token) external;
    function getOp(uint256 opId) external view returns (Op memory);
}
