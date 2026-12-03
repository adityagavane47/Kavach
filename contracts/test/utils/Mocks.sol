// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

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
