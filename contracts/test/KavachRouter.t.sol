// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

import {RouterFixture} from "./utils/RouterFixture.sol";
import {KavachRouter} from "../src/KavachRouter.sol";
import {IKavachRouter} from "../src/interfaces/IKavachRouter.sol";
import {IConfig} from "../src/interfaces/IConfig.sol";
import {IFleetCap} from "../src/interfaces/IFleetCap.sol";
import {ISwapRouter02Min} from "../src/interfaces/external/ISwapRouter02Min.sol";
import {KavachChecks as K} from "../src/lib/KavachChecks.sol";

interface TestTokenLike {
    function mint(address to, uint256 amount) external;
    function balanceOf(address) external view returns (uint256);
    function allowance(address, address) external view returns (uint256);
}

contract KavachRouterTest is RouterFixture {
    // ------------------------------------------------------------ wiring / CREATE2

    function test_create2_addressIndependentOfNonce() public {
        // Burn some deployer nonces, then deploy the same init code with another salt-free path: the CREATE2
        // address only depends on (deployer, salt, init code), which the fixture already matched.
        for (uint256 i; i < 3; ++i) {
            new KavachRouter(ISwapRouter02Min(address(swap)), address(this));
        }
        assertEq(vm.computeCreate2Address(SALT, keccak256(_routerInitCode()), address(this)), address(kr));
        assertEq(config.router(), address(kr));
    }

    function test_initialize_onlyOnce() public {
        vm.expectRevert(KavachRouter.AlreadyInitialized.selector);
        kr.initialize(IConfig(address(config)), IFleetCap(address(cap)));
    }

    function test_initialize_onlyDeployerAndMatchingWiring() public {
        KavachRouter other = new KavachRouter(ISwapRouter02Min(address(swap)), address(this));
        vm.prank(attacker);
        vm.expectRevert(KavachRouter.NotDeployer.selector);
        other.initialize(IConfig(address(config)), IFleetCap(address(cap)));
        vm.expectRevert(KavachRouter.WiringMismatch.selector); // config.router() is kr, not `other`
        other.initialize(IConfig(address(config)), IFleetCap(address(cap)));
    }

    // ------------------------------------------------------------ demo 1: tiers

    function test_smallSwapExecutesNow() public {
        uint256 wethBefore = weth.balanceOf(alpha);
        vm.expectEmit(false, true, false, false, address(kr));
        emit IKavachRouter.TradeExecuted(1, alpha, 100e6, 0);
        uint256 opId = _buyWeth(alpha, 100e6);

        assertEq(opId, 1);
        assertApproxEqRel(weth.balanceOf(alpha) - wethBefore, uint256(100e6) * 1e12 / 3000, 0.0002e18);
        assertEq(usdc.balanceOf(alpha), ALLOC_USDC - 100e6);
        assertEq(cap.used(), 100e6);
        assertEq(uint8(kr.getOp(opId).status), uint8(IKavachRouter.Status.Executed));
        // Nothing stays in the router; no lingering allowance to the swap router.
        assertEq(usdc.balanceOf(address(kr)), 0);
        assertEq(usdc.allowance(address(kr), address(swap)), 0);
        assertEq(usdc.balanceOf(attacker) + weth.balanceOf(attacker), 0);
    }

    function test_sellWethNotionalInUsdc() public {
        _propose(alpha, address(weth), address(usdc), 0.1e18, 0); // ~300 kUSDC notional -> tier 1
        assertApproxEqRel(cap.used(), 300e6, 0.0002e18);
        assertApproxEqRel(usdc.balanceOf(alpha), ALLOC_USDC + 300e6, 0.0002e18);
    }

    function test_mediumHeld_riskApproves() public {
        vm.expectEmit(address(kr));
        emit IKavachRouter.TradeHeld(1, alpha, 2, block.timestamp + HOLD);
        uint256 opId = _buyWeth(alpha, 1_000e6);
        assertEq(usdc.balanceOf(alpha), ALLOC_USDC); // nothing moved yet
        assertEq(cap.used(), 0);

        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(KavachRouter.NotApprover.selector, 0));
        kr.approve(opId);

        vm.expectEmit(address(kr));
        emit IKavachRouter.TradeApproved(opId, risk);
        vm.prank(risk);
        kr.approve(opId);
        assertEq(usdc.balanceOf(alpha), ALLOC_USDC - 1_000e6);
        assertEq(cap.used(), 1_000e6);
    }

    function test_largeHeld_guardianOnly() public {
        uint256 opId = _buyWeth(alpha, 3_000e6);
        assertEq(kr.getOp(opId).tier, 3);
        vm.prank(risk);
        vm.expectRevert(abi.encodeWithSelector(KavachRouter.NotApprover.selector, 3));
        kr.approve(opId);
        vm.prank(guardian);
        kr.approve(opId);
        assertEq(usdc.balanceOf(alpha), ALLOC_USDC - 3_000e6);
    }

    // ------------------------------------------------------------ demo 2: decimals bug

    function test_decimalsBug100x_isHeldNotExecuted() public {
        uint256 intended = 50e6;
        uint256 opId = _buyWeth(alpha, intended * 100);
        IKavachRouter.Op memory op = kr.getOp(opId);
        assertEq(op.tier, 3);
        assertEq(uint8(op.status), uint8(IKavachRouter.Status.Held));
        assertEq(usdc.balanceOf(alpha), ALLOC_USDC);
        assertEq(cap.used(), 0);

        vm.prank(guardian);
        kr.cancel(opId);
        assertEq(uint8(kr.getOp(opId).status), uint8(IKavachRouter.Status.Cancelled));
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(KavachRouter.NotHeld.selector, opId));
        kr.approve(opId);
    }

    function test_cancel_guardianOnly() public {
        uint256 opId = _buyWeth(alpha, 1_000e6);
        vm.prank(risk);
        vm.expectRevert(KavachRouter.NotGuardian.selector);
        kr.cancel(opId);
    }

    // ------------------------------------------------------------ held trades: deadline + re-check

    function test_expiredHeldTradeNeverExecutes() public {
        uint256 opId = _buyWeth(alpha, 1_000e6);
        vm.warp(block.timestamp + HOLD + 1);
        vm.prank(guardian);
        kr.approve(opId); // marks Expired, does not execute
        assertEq(uint8(kr.getOp(opId).status), uint8(IKavachRouter.Status.Expired));
        assertEq(usdc.balanceOf(alpha), ALLOC_USDC);
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(KavachRouter.NotHeld.selector, opId));
        kr.approve(opId);
    }

    function test_expire_anyoneAfterDeadline() public {
        uint256 opId = _buyWeth(alpha, 1_000e6);
        vm.expectRevert(abi.encodeWithSelector(KavachRouter.NotExpired.selector, opId));
        kr.expire(opId);
        vm.warp(block.timestamp + HOLD + 1);
        kr.expire(opId);
        assertEq(uint8(kr.getOp(opId).status), uint8(IKavachRouter.Status.Expired));
    }

    function test_heldRecheck_pausedAfterHold() public {
        uint256 opId = _buyWeth(alpha, 1_000e6);
        vm.prank(guardian);
        kr.pause();
        vm.prank(risk);
        vm.expectRevert(abi.encodeWithSelector(KavachRouter.CheckFailed.selector, K.PAUSED));
        kr.approve(opId);
    }

    function test_heldRecheck_frozenAfterHold() public {
        uint256 opId = _buyWeth(gamma, 1_000e6);
        vm.prank(risk);
        kr.freeze(gamma);
        vm.prank(risk);
        vm.expectRevert(abi.encodeWithSelector(KavachRouter.CheckFailed.selector, K.FROZEN));
        kr.approve(opId);
    }

    // ------------------------------------------------------------ slippage vs TWAP

    function test_minOutFloor_agentCannotWeaken() public {
        swap.setSlip(150); // 1.5% worse than TWAP, beyond s_max = 1%
        vm.prank(alpha);
        vm.expectRevert(bytes("Too little received"));
        kr.propose(IKavachRouter.Trade(address(usdc), address(weth), 3000, 100e6, 0)); // agent minOut = 0
        assertEq(cap.used(), 0);
        assertEq(usdc.balanceOf(alpha), ALLOC_USDC);
    }

    function test_slippageWithinSmax_executes() public {
        swap.setSlip(90); // 0.9%
        _buyWeth(alpha, 100e6);
        assertEq(cap.used(), 100e6);
    }

    function test_agentMinOutHonoredWhenHigher() public {
        uint256 fair = uint256(100e6) * 1e12 / 3000;
        vm.prank(alpha);
        vm.expectRevert(bytes("Too little received"));
        kr.propose(IKavachRouter.Trade(address(usdc), address(weth), 3000, 100e6, fair * 2));
    }

    function test_outputNotDeliveredToAccount_reverts() public {
        swap.setSteal(attacker);
        vm.prank(alpha);
        vm.expectRevert(); // SlippageExceeded(0, minOut)
        kr.propose(IKavachRouter.Trade(address(usdc), address(weth), 3000, 100e6, 0));
        assertEq(weth.balanceOf(attacker), 0);
    }

    // ------------------------------------------------------------ rejections + on-chain auto-freeze

    function test_rejection_changesOnlyCounter() public {
        uint256 nextBefore = kr.nextOpId();
        vm.expectEmit(address(kr));
        emit IKavachRouter.TradeRejected(gamma, K.PAIR_NOT_ALLOWED);
        vm.prank(gamma);
        uint256 opId = kr.propose(IKavachRouter.Trade(address(usdc), address(weth), 500, 100e6, 0));

        assertEq(opId, 0);
        assertEq(kr.nextOpId(), nextBefore);
        assertEq(kr.rejectionCount(gamma), 1);
        assertEq(cap.used(), 0);
        assertEq(usdc.balanceOf(gamma), ALLOC_USDC);
        assertFalse(config.frozen(gamma));
    }

    function test_autoFreeze_3within10min() public {
        _rejectGamma();
        vm.warp(block.timestamp + 4 minutes);
        _rejectGamma();
        vm.warp(block.timestamp + 6 minutes); // third at exactly +10 min
        vm.expectEmit(address(config));
        emit IConfig.AgentFrozen(gamma, address(kr));
        _rejectGamma();
        assertTrue(config.frozen(gamma));

        // Now even a valid trade is rejected as FROZEN.
        vm.expectEmit(address(kr));
        emit IKavachRouter.TradeRejected(gamma, K.FROZEN);
        _buyWeth(gamma, 100e6);
    }

    function test_noAutoFreeze_whenSpreadOut() public {
        _rejectGamma();
        vm.warp(block.timestamp + 6 minutes);
        _rejectGamma();
        vm.warp(block.timestamp + 5 minutes); // 11 min after the first
        _rejectGamma();
        assertFalse(config.frozen(gamma));
        vm.warp(block.timestamp + 1 minutes); // last three span 6 min
        _rejectGamma();
        assertTrue(config.frozen(gamma));
    }

    function test_pausedRejectionsAreNotCounted() public {
        vm.prank(guardian);
        kr.pause();
        for (uint256 i; i < 5; ++i) {
            _buyWeth(gamma, 100e6);
        }
        assertEq(kr.rejectionCount(gamma), 0);
        assertFalse(config.frozen(gamma));
    }

    function test_attacker_notTrader() public {
        usdc.mint(attacker, 100e6);
        vm.prank(attacker);
        usdc.approve(address(kr), 100e6);
        vm.expectEmit(address(kr));
        emit IKavachRouter.TradeRejected(attacker, K.NOT_TRADER);
        _buyWeth(attacker, 100e6);
        assertEq(kr.rejectionCount(attacker), 0);
        assertEq(weth.balanceOf(attacker), 0);
    }

    function _rejectGamma() internal {
        vm.prank(gamma);
        kr.propose(IKavachRouter.Trade(address(usdc), address(weth), 500, 100e6, 0)); // fee 500 not allowed
    }

    // ------------------------------------------------------------ demo 4: fleet cap shared

    function test_fleetCap_alphaAndGammaTogether() public {
        for (uint256 i; i < 4; ++i) {
            uint256 id = _buyWeth(alpha, 2_000e6); // tier 2
            vm.prank(risk);
            kr.approve(id);
        }
        uint256 gammaOp = _buyWeth(gamma, 2_000e6); // fits the remaining 2,000 at proposal time
        _buyWeth(alpha, 499e6); // tier 1, executes now
        assertEq(cap.used(), 8_499e6);

        vm.prank(risk);
        vm.expectRevert(abi.encodeWithSelector(KavachRouter.CheckFailed.selector, K.FLEET_CAP));
        kr.approve(gammaOp);

        // gamma keeps firing: 3 FLEET_CAP rejections in a row freeze it on-chain.
        for (uint256 i; i < 3; ++i) {
            _buyWeth(gamma, 1_600e6);
        }
        assertTrue(config.frozen(gamma));
        assertLe(cap.used(), C_FLEET);
    }

    // ------------------------------------------------------------ position cap

    function test_positionCap_preCheckRejects() public {
        _changeNow(bytes32("POSITION_CAP"), abi.encode(address(weth), uint256(2.01e18)));
        pool.setTick(pool.tick()); // keep TWAP history valid after the 24h warp
        vm.warp(block.timestamp + 1 hours);
        vm.expectEmit(address(kr));
        emit IKavachRouter.TradeRejected(alpha, K.POSITION_CAP);
        _buyWeth(alpha, 100e6); // +0.033 kWETH on 2 kWETH
    }

    function test_positionCap_postCheckReverts() public {
        uint256 twapOut = uint256(100e6) * 1e12 / 3000;
        _changeNow(bytes32("POSITION_CAP"), abi.encode(address(weth), ALLOC_WETH + twapOut * 101 / 100));
        pool.setTick(pool.tick());
        vm.warp(block.timestamp + 1 hours);
        swap.setSlip(-200); // fill 2% better than TWAP: passes the pre-check, breaks the cap after the swap
        vm.prank(alpha);
        vm.expectRevert(); // PositionCapExceeded
        kr.propose(IKavachRouter.Trade(address(usdc), address(weth), 3000, 100e6, 0));
    }

    // ------------------------------------------------------------ recall / freeze / pause

    function test_recall_guardianToTreasuryOnly() public {
        vm.expectEmit(address(kr));
        emit IKavachRouter.FundsRecalled(gamma, address(usdc), ALLOC_USDC, treasury);
        vm.prank(guardian);
        kr.recall(gamma, address(usdc));
        assertEq(usdc.balanceOf(treasury), ALLOC_USDC);
        assertEq(usdc.balanceOf(gamma), 0);

        vm.prank(guardian);
        vm.expectRevert(KavachRouter.NothingToRecall.selector);
        kr.recall(gamma, address(usdc));
    }

    /// Standing allowance (= position cap, 20,000 kUSDC) exceeds the balance: recall moves the balance, no more.
    function test_recall_neverExceedsBalance() public {
        _buyWeth(gamma, 100e6);
        uint256 usdcBal = usdc.balanceOf(gamma);
        uint256 wethBal = weth.balanceOf(gamma); // 2 kWETH + proceeds: recallable because allowance = cap
        assertGt(usdc.allowance(gamma, address(kr)), usdcBal);
        vm.startPrank(guardian);
        kr.recall(gamma, address(usdc));
        kr.recall(gamma, address(weth));
        vm.stopPrank();
        assertEq(usdc.balanceOf(treasury), usdcBal);
        assertEq(weth.balanceOf(treasury), wethBal);
        assertEq(usdc.balanceOf(gamma) + weth.balanceOf(gamma), 0);
    }

    /// Recall follows Config.treasury only; a treasury change needs the 24h time-lock first.
    function test_recall_followsConfigTreasuryOnly() public {
        address newTreasury = makeAddr("newTreasury");
        vm.prank(owner);
        uint256 id = config.queueChange(bytes32("TREASURY"), abi.encode(newTreasury));
        vm.prank(guardian);
        kr.recall(alpha, address(usdc)); // still the old treasury while the change is queued
        assertEq(usdc.balanceOf(treasury), ALLOC_USDC);
        assertEq(usdc.balanceOf(newTreasury), 0);

        vm.warp(block.timestamp + 24 hours);
        config.executeChange(id);
        pool.setTick(pool.tick());
        vm.prank(guardian);
        kr.recall(alpha, address(weth));
        assertEq(weth.balanceOf(newTreasury), ALLOC_WETH);
    }

    /// For any caller and any balance: only the guardian can recall, everything goes to Config.treasury,
    /// exactly min(balance, allowance) moves, and no other address gains anything.
    function testFuzz_recall_onlyGuardianOnlyTreasury(address caller, uint96 extra, bool useWeth) public {
        vm.assume(caller != guardian && caller != alpha && caller != treasury);
        TestTokenLike token = TestTokenLike(useWeth ? address(weth) : address(usdc));
        token.mint(alpha, extra);
        uint256 bal = token.balanceOf(alpha);
        uint256 allowed = token.allowance(alpha, address(kr));
        uint256 callerBefore = token.balanceOf(caller);

        vm.prank(caller);
        vm.expectRevert(KavachRouter.NotGuardian.selector);
        kr.recall(alpha, address(token));

        vm.prank(guardian);
        kr.recall(alpha, address(token));
        uint256 moved = bal < allowed ? bal : allowed;
        assertEq(token.balanceOf(treasury), moved);
        assertEq(token.balanceOf(alpha), bal - moved);
        assertEq(token.balanceOf(caller), callerBefore);
        assertEq(token.balanceOf(guardian), 0);
        assertEq(token.balanceOf(attacker), 0);
        assertEq(token.balanceOf(address(kr)), 0);
    }

    function test_recall_notGuardian() public {
        vm.prank(attacker);
        vm.expectRevert(KavachRouter.NotGuardian.selector);
        kr.recall(gamma, address(usdc));
        vm.prank(owner);
        vm.expectRevert(KavachRouter.NotGuardian.selector);
        kr.recall(gamma, address(usdc));
        vm.prank(risk);
        vm.expectRevert(KavachRouter.NotGuardian.selector);
        kr.recall(gamma, address(usdc));
    }

    function test_recall_onlyTraderAccounts() public {
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(KavachRouter.NotTraderAccount.selector, attacker));
        kr.recall(attacker, address(usdc));
    }

    function test_freeze_riskOrGuardianOnly() public {
        vm.prank(attacker);
        vm.expectRevert(KavachRouter.NotGuardianOrRisk.selector);
        kr.freeze(alpha);
        vm.prank(owner);
        vm.expectRevert(KavachRouter.NotGuardianOrRisk.selector);
        kr.freeze(alpha);
        vm.prank(guardian);
        kr.freeze(alpha);
        assertTrue(config.frozen(alpha));
    }

    function test_pause_guardianOnly() public {
        vm.prank(risk);
        vm.expectRevert(KavachRouter.NotGuardian.selector);
        kr.pause();
        vm.prank(guardian);
        kr.pause();
        assertTrue(config.paused());
    }

    // ------------------------------------------------------------ pre-provisioned agent slot (delta)

    function test_deltaSlot_inactiveThenActivated() public {
        // Inactive slot: rejected as NOT_TRADER, nothing counted.
        vm.expectEmit(address(kr));
        emit IKavachRouter.TradeRejected(delta, K.NOT_TRADER);
        _buyWeth(delta, 100e6);

        (uint256 bBefore,) = config.bound();
        uint256 headroomBefore = cap.headroom();
        vm.prank(guardian);
        config.activate(delta);
        (uint256 bAfter,) = config.bound();
        assertEq(bAfter, bBefore);
        assertEq(cap.headroom(), headroomBefore);

        // Unfunded until the owner allocates to it; then it trades under the same shared cap.
        vm.prank(delta);
        vm.expectRevert();
        kr.propose(IKavachRouter.Trade(address(usdc), address(weth), 3000, 100e6, 0));
        _fund(delta);
        _buyWeth(delta, 100e6);
        assertEq(cap.used(), 100e6);
    }
}
