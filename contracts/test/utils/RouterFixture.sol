// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

import {Fixture} from "./Fixture.sol";
import {MockSwapRouter} from "./Mocks.sol";
import {KavachRouter} from "../../src/KavachRouter.sol";
import {IConfig} from "../../src/interfaces/IConfig.sol";
import {IFleetCap} from "../../src/interfaces/IFleetCap.sol";
import {IKavachRouter} from "../../src/interfaces/IKavachRouter.sol";
import {ISwapRouter02Min} from "../../src/interfaces/external/ISwapRouter02Min.sol";

/// @notice Full stack on mocks: Config + FleetCap + KavachRouter (CREATE2) + mock pool/swap router.
///         alpha and gamma stand in for trader Bloxchain accounts: plain addresses that approved the router.
abstract contract RouterFixture is Fixture {
    bytes32 internal constant SALT = keccak256("kavach.router.v1");
    uint256 internal constant ALLOC_USDC = 10_000e6;
    uint256 internal constant ALLOC_WETH = 2e18;

    MockSwapRouter internal swap;
    KavachRouter internal kr;

    function _beforeConfig() internal override {
        swap = new MockSwapRouter(pool);
        router = vm.computeCreate2Address(SALT, keccak256(_routerInitCode()), address(this));
    }

    function _routerInitCode() internal view returns (bytes memory) {
        return abi.encodePacked(type(KavachRouter).creationCode, abi.encode(address(swap), address(this)));
    }

    function setUp() public virtual override {
        vm.warp(1_000_000);
        super.setUp();
        kr = new KavachRouter{salt: SALT}(ISwapRouter02Min(address(swap)), address(this));
        assertEq(address(kr), router, "CREATE2 prediction");
        kr.initialize(IConfig(address(config)), IFleetCap(address(cap)));

        // Price: 1 kWETH = 3000 kUSDC, with 1h of TWAP history.
        pool.setTick(address(usdc) < address(weth) ? int24(196256) : int24(-196257));
        vm.warp(block.timestamp + 1 hours);

        // Swap venue reserves.
        usdc.mint(address(swap), 10_000_000e6);
        weth.mint(address(swap), 10_000e18);

        _fund(alpha);
        _fund(gamma);
    }

    /// @dev Funds a trader account and, as the Bloxchain setup does, gives the router a standing allowance per
    ///      token equal to that token's position cap.
    function _fund(address account) internal {
        usdc.mint(account, ALLOC_USDC);
        weth.mint(account, ALLOC_WETH);
        vm.startPrank(account);
        usdc.approve(address(kr), config.positionCap(address(usdc)));
        weth.approve(address(kr), config.positionCap(address(weth)));
        vm.stopPrank();
    }

    function _buyWeth(address account, uint256 usdcIn) internal returns (uint256) {
        return _propose(account, address(usdc), address(weth), usdcIn, 0);
    }

    function _propose(address account, address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut)
        internal
        returns (uint256)
    {
        vm.prank(account);
        return kr.propose(
            IKavachRouter.Trade({tokenIn: tokenIn, tokenOut: tokenOut, fee: 3000, amountIn: amountIn, minOut: minOut})
        );
    }
}
