// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {FullMath} from "@uniswap/v3-core/contracts/libraries/FullMath.sol";
import {TickMath} from "@uniswap/v3-core/contracts/libraries/TickMath.sol";
import {IUniswapV3Pool} from "@uniswap/v3-core/contracts/interfaces/IUniswapV3Pool.sol";
import {TestToken} from "../src/tokens/TestToken.sol";
import {INonfungiblePositionManagerMin} from "../src/interfaces/external/INonfungiblePositionManagerMin.sol";

/// @title DeployTokensAndPool
/// @notice Deploys kUSDC (6dp) and kWETH (18dp), creates the 0.3% Uniswap v3 pool, seeds full-range liquidity and
///         raises the pool's observation cardinality so `observe()` can serve a 30-minute TWAP.
/// @dev External addresses come from config/sepolia.json. Run:
///      forge script script/DeployTokensAndPool.s.sol --rpc-url sepolia --account owner --sender <owner> --broadcast --verify
contract DeployTokensAndPool is Script {
    /// @dev forge's default sender; refusing it catches a broadcast without --account/--sender.
    address internal constant FORGE_DEFAULT_SENDER = 0x1804c8AB1F12E6bbf3894d4083f33e07309d1f38;
    int24 internal constant TICK_SPACING_3000 = 60;

    error WrongChain(uint256 chainId);
    error DefaultSender();
    error PoolPriceMismatch(uint160 expected, uint160 actual);

    struct Result {
        address kUsdc;
        address kWeth;
        address pool;
        uint256 positionId;
        uint128 liquidity;
    }

    struct Params {
        INonfungiblePositionManagerMin npm;
        uint24 fee;
        uint256 price;
        uint256 seedWeth;
        uint256 seedUsdc;
        uint16 cardinality;
    }

    /// @notice Entry point used by `forge script`.
    /// @return r Addresses of the deployed tokens, the pool and the seeded position
    function run() external returns (Result memory r) {
        Params memory p = _params();
        if (msg.sender == FORGE_DEFAULT_SENDER) revert DefaultSender();
        address owner = msg.sender;
        console2.log("owner         ", owner);
        console2.log("gas price wei ", tx.gasprice);

        vm.startBroadcast(owner);
        r = _deploy(p, owner);
        vm.stopBroadcast();

        console2.log("kUSDC         ", r.kUsdc);
        console2.log("kWETH         ", r.kWeth);
        console2.log("pool          ", r.pool);
        console2.log("positionId    ", r.positionId);
        console2.log("liquidity     ", uint256(r.liquidity));

        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)) _write(r, p.fee, p.cardinality);
    }

    function _params() internal view returns (Params memory p) {
        string memory cfg = vm.readFile(string.concat(vm.projectRoot(), "/config/sepolia.json"));
        if (block.chainid != vm.parseJsonUint(cfg, ".chainId")) revert WrongChain(block.chainid);
        p.npm = INonfungiblePositionManagerMin(vm.parseJsonAddress(cfg, ".uniswap.positionManager"));
        p.fee = uint24(vm.parseJsonUint(cfg, ".pool.fee"));
        p.price = vm.parseJsonUint(cfg, ".pool.kUsdcPerKWeth");
        p.seedWeth = vm.parseJsonUint(cfg, ".pool.seedKWeth") * 1e18;
        p.seedUsdc = vm.parseJsonUint(cfg, ".pool.seedKUsdc") * 1e6;
        p.cardinality = uint16(vm.parseJsonUint(cfg, ".pool.observationCardinalityNext"));
    }

    function _deploy(Params memory p, address owner) internal returns (Result memory r) {
        TestToken usdc = new TestToken("Kavach USD Coin", "kUSDC", 6, owner);
        TestToken weth = new TestToken("Kavach Wrapped Ether", "kWETH", 18, owner);
        usdc.mint(owner, p.seedUsdc);
        weth.mint(owner, p.seedWeth);
        r.kUsdc = address(usdc);
        r.kWeth = address(weth);

        bool wethIsToken0 = r.kWeth < r.kUsdc;
        (address token0, address token1) = wethIsToken0 ? (r.kWeth, r.kUsdc) : (r.kUsdc, r.kWeth);

        uint160 sqrtPriceX96 = sqrtPriceX96For(wethIsToken0, p.price);
        r.pool = p.npm.createAndInitializePoolIfNecessary(token0, token1, p.fee, sqrtPriceX96);

        // The tokens are brand new, so a pool at a different price means someone initialized it first.
        (uint160 actual,,,,,,) = IUniswapV3Pool(r.pool).slot0();
        if (actual != sqrtPriceX96) revert PoolPriceMismatch(sqrtPriceX96, actual);

        usdc.approve(address(p.npm), p.seedUsdc);
        weth.approve(address(p.npm), p.seedWeth);
        (r.positionId, r.liquidity) = _mintFullRange(p, owner, token0, token1, wethIsToken0);

        IUniswapV3Pool(r.pool).increaseObservationCardinalityNext(p.cardinality);
    }

    function _mintFullRange(Params memory p, address owner, address token0, address token1, bool wethIsToken0)
        internal
        returns (uint256 positionId, uint128 liquidity)
    {
        (uint256 amount0, uint256 amount1) = wethIsToken0 ? (p.seedWeth, p.seedUsdc) : (p.seedUsdc, p.seedWeth);
        int24 maxTick = (TickMath.MAX_TICK / TICK_SPACING_3000) * TICK_SPACING_3000;
        (positionId, liquidity,,) = p.npm
            .mint(
                INonfungiblePositionManagerMin.MintParams({
                    token0: token0,
                    token1: token1,
                    fee: p.fee,
                    tickLower: -maxTick,
                    tickUpper: maxTick,
                    amount0Desired: amount0,
                    amount1Desired: amount1,
                    amount0Min: amount0 * 99 / 100,
                    amount1Min: amount1 * 99 / 100,
                    recipient: owner,
                    deadline: block.timestamp + 1 hours
                })
            );
    }

    /// @notice sqrt(token1/token0 in base units) as a Q64.96, for a price quoted as whole kUSDC per whole kWETH.
    /// @param wethIsToken0 True when kWETH sorts below kUSDC
    /// @param kUsdcPerKWeth Price, e.g. 3000
    /// @return The pool's initial sqrtPriceX96
    function sqrtPriceX96For(bool wethIsToken0, uint256 kUsdcPerKWeth) public pure returns (uint160) {
        // 1 kWETH = 1e18 base units, kUsdcPerKWeth kUSDC = kUsdcPerKWeth * 1e6 base units.
        (uint256 num, uint256 den) =
            wethIsToken0 ? (kUsdcPerKWeth * 1e6, uint256(1e18)) : (uint256(1e18), kUsdcPerKWeth * 1e6);
        return uint160(Math.sqrt(FullMath.mulDiv(num, 1 << 192, den)));
    }

    function _write(Result memory r, uint24 fee, uint16 cardinality) internal {
        string memory k = "tokensAndPool";
        vm.serializeAddress(k, "kUSDC", r.kUsdc);
        vm.serializeAddress(k, "kWETH", r.kWeth);
        vm.serializeUint(k, "poolFee", fee);
        vm.serializeUint(k, "observationCardinalityNext", cardinality);
        vm.serializeUint(k, "positionId", r.positionId);
        string memory out = vm.serializeAddress(k, "pool", r.pool);
        vm.writeJson(out, string.concat(vm.projectRoot(), "/deployments/11155111-tokens-pool.json"));
    }
}
