// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {FullMath} from "@uniswap/v3-core/contracts/libraries/FullMath.sol";
import {TestToken} from "../src/tokens/TestToken.sol";
import {DeployTokensAndPool} from "../script/DeployTokensAndPool.s.sol";

contract TestTokenTest is Test {
    address internal owner = makeAddr("owner");
    address internal attacker = makeAddr("attacker");
    TestToken internal usdc;
    TestToken internal weth;

    function setUp() public {
        usdc = new TestToken("Kavach USD Coin", "kUSDC", 6, owner);
        weth = new TestToken("Kavach Wrapped Ether", "kWETH", 18, owner);
    }

    function test_decimals() public view {
        assertEq(usdc.decimals(), 6);
        assertEq(weth.decimals(), 18);
    }

    function test_ownerCanMint() public {
        vm.prank(owner);
        usdc.mint(owner, 1e6);
        assertEq(usdc.balanceOf(owner), 1e6);
    }

    function test_nonOwnerCannotMint() public {
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, attacker));
        usdc.mint(attacker, 1e6);
    }
}

contract SqrtPriceTest is Test {
    DeployTokensAndPool internal s = new DeployTokensAndPool();

    /// price(token1/token0) = sqrtP^2 / 2^192 must match the intended raw ratio to 1e-9.
    function test_sqrtPrice_wethToken0() public view {
        uint160 p = s.sqrtPriceX96For(true, 3000);
        // token1/token0 = 3000e6 / 1e18 ; scale by 1e30 to compare as integers
        uint256 got = FullMath.mulDiv(uint256(p) * p, 1e30, 1 << 192);
        assertApproxEqRel(got, uint256(3000e6 * 1e30 / 1e18), uint256(1e9));
    }

    function test_sqrtPrice_usdcToken0() public view {
        uint160 p = s.sqrtPriceX96For(false, 3000);
        uint256 got = FullMath.mulDiv(uint256(p) * p, 1e6, 1 << 192);
        assertApproxEqRel(got, uint256(1e24) / 3000e6, uint256(1e9));
    }
}
