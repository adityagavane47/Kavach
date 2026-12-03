// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Fixture} from "./utils/Fixture.sol";
import {Config} from "../src/Config.sol";
import {IConfig} from "../src/interfaces/IConfig.sol";
import {MockPool} from "./utils/Mocks.sol";
import {TestToken} from "../src/tokens/TestToken.sol";

contract ConfigTest is Fixture {
    function setUp() public override {
        super.setUp();
        vm.warp(10 days);
    }

    // ------------------------------------------------------------ constructor

    function test_initialValues() public view {
        assertEq(config.owner(), owner);
        assertEq(config.guardian(), guardian);
        assertEq(config.router(), router);
        assertEq(config.treasury(), treasury);
        assertEq(config.cFleet(), C_FLEET);
        assertEq(config.t1(), T1);
        assertEq(config.t2(), T2);
        assertEq(config.sMaxBps(), S_MAX);
        assertEq(config.twapWindow(), TWAP);
        assertTrue(config.isTrader(alpha));
        assertFalse(config.isTrader(attacker));
        assertEq(config.poolFor(address(weth), address(usdc), 3000), address(pool)); // order-independent
        assertEq(config.poolFor(address(usdc), address(weth), 500), address(0));
        assertEq(config.positionCap(address(weth)), 5e18);
        assertEq(config.DELAY(), 24 hours);
    }

    function test_bound_defaultIs130kUSDC() public view {
        (uint256 b, bool critical) = config.bound();
        assertEq(b, 130e6);
        assertFalse(critical);
    }

    function test_constructor_rejectsPairWithoutPool() public {
        Config.InitParams memory p = _defaults();
        p.pairFee[0] = 500;
        vm.expectRevert(abi.encodeWithSelector(Config.PoolNotFound.selector, address(usdc), address(weth), 500));
        new Config(address(usdc), address(factory), p);
    }

    function test_constructor_rejectsBadThresholds() public {
        Config.InitParams memory p = _defaults();
        p.t1 = p.t2 + 1;
        vm.expectRevert(abi.encodeWithSelector(Config.InvalidValue.selector, config.THRESHOLDS()));
        new Config(address(usdc), address(factory), p);
    }

    // ------------------------------------------------------------ time-lock

    function test_queue_onlyOwner() public {
        bytes32 key = config.C_FLEET();
        vm.prank(attacker);
        vm.expectRevert(Config.NotOwner.selector);
        config.queueChange(key, abi.encode(uint256(1)));
        vm.prank(guardian);
        vm.expectRevert(Config.NotOwner.selector);
        config.queueChange(key, abi.encode(uint256(1)));
    }

    function test_queue_emitsOldAndNew() public {
        bytes32 key = config.C_FLEET();
        bytes memory data = abi.encode(uint256(20_000e6));
        vm.expectEmit(address(config));
        emit IConfig.RuleChangeQueued(1, key, abi.encode(C_FLEET), data, block.timestamp + 24 hours);
        vm.prank(owner);
        config.queueChange(key, data);
    }

    function test_execute_tooEarly() public {
        vm.prank(owner);
        uint256 id = config.queueChange(bytes32("C_FLEET"), abi.encode(uint256(20_000e6)));
        vm.warp(block.timestamp + 24 hours - 1);
        vm.expectRevert(abi.encodeWithSelector(Config.TooEarly.selector, block.timestamp + 1));
        config.executeChange(id);
        assertEq(config.cFleet(), C_FLEET);
    }

    function test_execute_afterDelay() public {
        _changeNow(config.C_FLEET(), abi.encode(uint256(20_000e6)));
        assertEq(config.cFleet(), 20_000e6);
        (uint256 b,) = config.bound();
        assertEq(b, 260e6);
    }

    function test_execute_onlyOnce() public {
        uint256 id = _changeNow(config.C_FLEET(), abi.encode(uint256(20_000e6)));
        vm.expectRevert(abi.encodeWithSelector(Config.NotPending.selector, id));
        config.executeChange(id);
    }

    function test_execute_expired() public {
        vm.prank(owner);
        uint256 id = config.queueChange(bytes32("C_FLEET"), abi.encode(uint256(20_000e6)));
        vm.warp(block.timestamp + 24 hours + 7 days + 1);
        vm.expectRevert(abi.encodeWithSelector(Config.ChangeExpired.selector, id));
        config.executeChange(id);
    }

    /// Demo step 5: stolen owner key raises the cap; guardian cancels; B never moves.
    function test_guardianCancels_stolenOwnerCapIncrease() public {
        vm.prank(owner);
        uint256 id = config.queueChange(bytes32("C_FLEET"), abi.encode(uint256(1_000_000e6)));
        // While pending, bound() reports the worst case so the dashboard can warn.
        (uint256 worst,) = config.bound();
        assertEq(worst, 13_000e6);

        vm.prank(guardian);
        config.cancelChange(id);
        (uint256 b,) = config.bound();
        assertEq(b, 130e6);

        vm.warp(block.timestamp + 24 hours);
        vm.expectRevert(abi.encodeWithSelector(Config.NotPending.selector, id));
        config.executeChange(id);
        assertEq(config.cFleet(), C_FLEET);
    }

    function test_cancel_onlyGuardianOrOwner() public {
        vm.prank(owner);
        uint256 id = config.queueChange(bytes32("C_FLEET"), abi.encode(uint256(20_000e6)));
        vm.prank(attacker);
        vm.expectRevert(Config.NotOwnerOrGuardian.selector);
        config.cancelChange(id);
        vm.prank(risk);
        vm.expectRevert(Config.NotOwnerOrGuardian.selector);
        config.cancelChange(id);
    }

    function test_criticalChangeFlag() public {
        vm.prank(owner);
        uint256 id = config.queueChange(bytes32("ROUTER"), abi.encode(attacker));
        (, bool critical) = config.bound();
        assertTrue(critical);
        vm.prank(guardian);
        config.cancelChange(id);
        (, critical) = config.bound();
        assertFalse(critical);
    }

    function test_pendingWorstCase_sMaxAndFee() public {
        MockPool p2 = new MockPool();
        factory.setPool(address(usdc), address(weth), 10000, address(p2));
        vm.startPrank(owner);
        config.queueChange(bytes32("S_MAX_BPS"), abi.encode(uint256(200)));
        config.queueChange(bytes32("PAIR"), abi.encode(address(usdc), address(weth), uint24(10000), true));
        vm.stopPrank();
        (uint256 b,) = config.bound();
        // 10,000 kUSDC * (2% + 1%) = 300 kUSDC
        assertEq(b, 300e6);
    }

    // ------------------------------------------------------------ validation at queue time

    function test_queue_rejectsUnknownKey() public {
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Config.UnknownKey.selector, bytes32("NOPE")));
        config.queueChange("NOPE", "");
    }

    function test_queue_rejectsOutOfRange() public {
        vm.startPrank(owner);
        bytes32 k = config.S_MAX_BPS();
        vm.expectRevert(abi.encodeWithSelector(Config.InvalidValue.selector, k));
        config.queueChange(k, abi.encode(uint256(501)));
        k = config.TWAP_WINDOW();
        vm.expectRevert(abi.encodeWithSelector(Config.InvalidValue.selector, k));
        config.queueChange(k, abi.encode(uint32(60)));
        k = config.C_FLEET();
        vm.expectRevert(abi.encodeWithSelector(Config.InvalidValue.selector, k));
        config.queueChange(k, abi.encode(uint256(0)));
        k = config.ROUTER();
        vm.expectRevert(Config.ZeroAddress.selector);
        config.queueChange(k, abi.encode(address(0)));
        vm.stopPrank();
    }

    function test_queue_rejectsPairWithoutQuoteToken() public {
        TestToken other = new TestToken("X", "X", 18, address(this));
        bytes32 k = config.PAIR();
        vm.prank(owner);
        vm.expectRevert(Config.PairWithoutQuoteToken.selector);
        config.queueChange(k, abi.encode(address(other), address(weth), uint24(3000), true));
    }

    function test_queue_rejectsBadEncoding() public {
        bytes32 k = config.C_FLEET();
        vm.prank(owner);
        vm.expectRevert();
        config.queueChange(k, hex"01");
    }

    // ------------------------------------------------------------ allowlists

    function test_traderAddAndRemove() public {
        _changeNow(config.TRADER(), abi.encode(delta, true));
        assertTrue(config.isTrader(delta));
        _changeNow(config.TRADER(), abi.encode(delta, false));
        assertFalse(config.isTrader(delta));
    }

    function test_pairDisallow() public {
        _changeNow(config.PAIR(), abi.encode(address(usdc), address(weth), uint24(3000), false));
        assertEq(config.poolFor(address(usdc), address(weth), 3000), address(0));
        (uint256 b,) = config.bound();
        assertEq(b, 100e6); // fee term drops out when no pair is allowed
    }

    // ------------------------------------------------------------ pause / freeze

    function test_pause_instantByGuardian() public {
        vm.prank(guardian);
        config.pause();
        assertTrue(config.paused());
    }

    function test_pause_byRouter() public {
        vm.prank(router);
        config.pause();
        assertTrue(config.paused());
    }

    function test_pause_notOwnerOrOthers() public {
        vm.prank(owner);
        vm.expectRevert(Config.NotAuthorized.selector);
        config.pause();
        vm.prank(risk);
        vm.expectRevert(Config.NotAuthorized.selector);
        config.pause();
    }

    function test_unpause_isTimelocked() public {
        vm.prank(guardian);
        config.pause();
        vm.prank(owner);
        uint256 id = config.queueChange(bytes32("UNPAUSE"), "");
        assertTrue(config.paused());
        vm.warp(block.timestamp + 24 hours);
        config.executeChange(id);
        assertFalse(config.paused());
    }

    function test_freeze_byRiskGuardianRouter() public {
        vm.prank(risk);
        config.freeze(gamma);
        assertTrue(config.frozen(gamma));
        vm.prank(guardian);
        config.freeze(alpha);
        vm.prank(router);
        config.freeze(attacker);
        assertTrue(config.frozen(alpha) && config.frozen(attacker));
    }

    function test_freeze_notOwnerOrAttacker() public {
        vm.prank(owner);
        vm.expectRevert(Config.NotAuthorized.selector);
        config.freeze(gamma);
        vm.prank(gamma);
        vm.expectRevert(Config.NotAuthorized.selector);
        config.freeze(alpha);
    }

    function test_unfreeze_isTimelocked() public {
        vm.prank(risk);
        config.freeze(gamma);
        _changeNow(config.UNFREEZE(), abi.encode(gamma));
        assertFalse(config.frozen(gamma));
    }

    /// A stolen owner key cannot flood the queue so far that the guardian's cancel runs out of gas.
    function test_queueFlood_guardianCanStillCancel() public {
        vm.startPrank(owner);
        uint256 bad = config.queueChange(bytes32("ROUTER"), abi.encode(attacker));
        for (uint256 i = 1; i < config.MAX_PENDING(); ++i) {
            config.queueChange(bytes32("C_FLEET"), abi.encode(uint256(1e6 + i)));
        }
        vm.expectRevert(Config.TooManyPending.selector);
        config.queueChange(bytes32("C_FLEET"), abi.encode(uint256(1e6)));
        vm.stopPrank();

        vm.prank(guardian);
        uint256 g = gasleft();
        config.cancelChange(bad);
        assertLt(g - gasleft(), 1_000_000);
        (, bool critical) = config.bound();
        assertFalse(critical);
    }

    // ------------------------------------------------------------ pre-provisioned agent slot

    function test_slot_inactiveUntilActivated() public view {
        assertTrue(config.isSlot(delta));
        assertFalse(config.isTrader(delta));
    }

    /// Activation is instant and changes nothing but delta's trader flag: B and every rule value are unchanged.
    function test_slot_activationLeavesBoundUnchanged() public {
        (uint256 bBefore, bool cBefore) = config.bound();
        bytes32 rulesBefore = _rulesHash();

        vm.expectEmit(address(config));
        emit IConfig.AgentActivated(delta, guardian);
        vm.prank(guardian);
        config.activate(delta);

        assertTrue(config.isTrader(delta));
        assertFalse(config.isSlot(delta));
        (uint256 bAfter, bool cAfter) = config.bound();
        assertEq(bAfter, bBefore);
        assertEq(bAfter, 130e6);
        assertEq(cAfter, cBefore);
        assertEq(_rulesHash(), rulesBefore);
        assertEq(config.pendingChanges().length, 0);
    }

    function test_slot_onlyGuardian() public {
        vm.prank(owner);
        vm.expectRevert(Config.NotGuardian.selector);
        config.activate(delta);
        vm.prank(risk);
        vm.expectRevert(Config.NotGuardian.selector);
        config.activate(delta);
    }

    function test_slot_onlyOnceAndOnlySlots() public {
        vm.startPrank(guardian);
        config.activate(delta);
        vm.expectRevert(abi.encodeWithSelector(Config.NotSlot.selector, delta));
        config.activate(delta);
        vm.expectRevert(abi.encodeWithSelector(Config.NotSlot.selector, attacker));
        config.activate(attacker); // cannot add an arbitrary trader instantly
        vm.stopPrank();
        assertFalse(config.isTrader(attacker));
    }

    /// Activating a frozen-then-fired agent's replacement does not unfreeze anything.
    function test_slot_activationDoesNotUnfreeze() public {
        vm.prank(risk);
        config.freeze(gamma);
        vm.prank(guardian);
        config.activate(delta);
        assertTrue(config.frozen(gamma));
        assertFalse(config.paused());
    }

    function _rulesHash() internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                config.cFleet(),
                config.t1(),
                config.t2(),
                config.sMaxBps(),
                config.twapWindow(),
                config.holdPeriod(),
                config.positionCap(address(weth)),
                config.positionCap(address(usdc)),
                config.poolFor(address(usdc), address(weth), 3000),
                config.router(),
                config.treasury(),
                config.guardian(),
                config.risk(),
                config.owner()
            )
        );
    }

    // ------------------------------------------------------------ fuzz

    /// No value changes without a queue followed by DELAY.
    function testFuzz_noChangeBeforeDelay(uint256 newCap, uint256 wait) public {
        newCap = bound(newCap, 1, type(uint128).max);
        wait = bound(wait, 0, 24 hours - 1);
        vm.prank(owner);
        uint256 id = config.queueChange(bytes32("C_FLEET"), abi.encode(newCap));
        vm.warp(block.timestamp + wait);
        vm.expectRevert();
        config.executeChange(id);
        assertEq(config.cFleet(), C_FLEET);
    }
}
