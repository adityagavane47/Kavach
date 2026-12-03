// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {OracleLibrary} from "@uniswap/v3-periphery/contracts/libraries/OracleLibrary.sol";
import {ISwapRouter02Min} from "../../src/interfaces/external/ISwapRouter02Min.sol";

/// @notice Uniswap v3 factory stand-in: returns whatever pool was registered.
contract MockFactory {
    mapping(bytes32 => address) internal _pools;

    function setPool(address a, address b, uint24 fee, address pool) external {
        (address x, address y) = a < b ? (a, b) : (b, a);
        _pools[keccak256(abi.encode(x, y, fee))] = pool;
    }

    function getPool(address a, address b, uint24 fee) external view returns (address) {
        (address x, address y) = a < b ? (a, b) : (b, a);
        return _pools[keccak256(abi.encode(x, y, fee))];
    }
}

/// @notice Pool stand-in whose observe() reports a constant tick since `since`.
contract MockPool {
    int24 public tick;
    uint256 public since;
    bool public useRaw;
    int56 public rawOld;
    int56 public rawNow;

    /// @notice Make observe() return exactly (old, now) cumulatives.
    function setRaw(int56 old_, int56 now_) external {
        useRaw = true;
        rawOld = old_;
        rawNow = now_;
    }

    function setTick(int24 t) external {
        tick = t;
        since = block.timestamp;
    }

    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory spl)
    {
        tickCumulatives = new int56[](secondsAgos.length);
        spl = new uint160[](secondsAgos.length);
        if (useRaw) {
            tickCumulatives[0] = rawOld;
            tickCumulatives[1] = rawNow;
            return (tickCumulatives, spl);
        }
        for (uint256 i; i < secondsAgos.length; ++i) {
            require(block.timestamp - secondsAgos[i] >= since, "OLD");
            tickCumulatives[i] = int56(tick) * int56(uint56(block.timestamp - secondsAgos[i]));
        }
    }
}

/// @notice SwapRouter02 stand-in. Fills at the MockPool tick price moved by `slipBps` (positive = worse for the
///         trader), from its own reserves. `steal` sends the output to `thief` instead of the recipient.
contract MockSwapRouter is ISwapRouter02Min {
    MockPool public immutable pool;
    int256 public slipBps;
    bool public steal;
    address public thief;

    constructor(MockPool pool_) {
        pool = pool_;
    }

    function setSlip(int256 bps) external {
        slipBps = bps;
    }

    function setSteal(address thief_) external {
        steal = thief_ != address(0);
        thief = thief_;
    }

    function exactInputSingle(ExactInputSingleParams calldata p) external payable returns (uint256 out) {
        IERC20(p.tokenIn).transferFrom(msg.sender, address(this), p.amountIn);
        uint256 fair = OracleLibrary.getQuoteAtTick(pool.tick(), uint128(p.amountIn), p.tokenIn, p.tokenOut);
        out = uint256(int256(fair) * (10_000 - slipBps) / 10_000);
        require(out >= p.amountOutMinimum, "Too little received");
        IERC20(p.tokenOut).transfer(steal ? thief : p.recipient, out);
    }
}
