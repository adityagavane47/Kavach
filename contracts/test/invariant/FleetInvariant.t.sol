// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {OracleLibrary} from "@uniswap/v3-periphery/contracts/libraries/OracleLibrary.sol";
import {RouterFixture} from "../utils/RouterFixture.sol";
import {MockPool, MockSwapRouter} from "../utils/Mocks.sol";
import {TestToken} from "../../src/tokens/TestToken.sol";
import {Config} from "../../src/Config.sol";
import {KavachRouter} from "../../src/KavachRouter.sol";
import {IKavachRouter} from "../../src/interfaces/IKavachRouter.sol";

/// @notice Drives the fleet with fuzzed agent, approver, owner and attacker actions and records every execution.
contract FleetHandler is Test {
    KavachRouter internal kr;
    Config internal config;
    MockSwapRouter internal swap;
    MockPool internal pool;
    TestToken internal usdc;
    TestToken internal weth;
    address internal alpha;
    address internal gamma;
    address internal owner;
    address internal guardian;
    address internal risk;
    address internal attacker;

    struct Exec {
        uint256 ts;
        uint256 notional; // kUSDC
        uint256 loss; // kUSDC value given up vs the TWAP price (gains count as 0)
    }

    Exec[] public execs;
    // Sliding (now - 24h, now] totals, kept incrementally (exec timestamps never decrease).
    uint256 internal _head;
    uint256 internal _winLoss;
    uint256 internal _winNotional;
    uint256 public maxWindowLoss;
    uint256 public maxWindowNotional;
    bool public earlyRuleChange; // set if any rule change ever executes before its time-lock
    uint256 public calls;
    uint256 public nPropose;
    uint256 public nProposeReverted;
    uint256 public nProposeRejected;
    bytes public lastRevert;
    uint256[] internal _held;
    uint256 public nApproved;
    uint256 public nApproveCalls;
    uint256 public nApproveExpired;
    bytes public lastApproveRevert;
    mapping(bytes4 => uint256) public approveRevertsBy;
    uint256 public nHeldPushed;

    constructor(
        KavachRouter kr_,
        Config config_,
        MockSwapRouter swap_,
        TestToken usdc_,
        TestToken weth_,
        address[6] memory who // alpha, gamma, owner, guardian, risk, attacker
    ) {
        kr = kr_;
        config = config_;
        swap = swap_;
        pool = swap_.pool();
        usdc = usdc_;
        weth = weth_;
        (alpha, gamma, owner, guardian, risk, attacker) = (who[0], who[1], who[2], who[3], who[4], who[5]);
    }

    function execCount() external view returns (uint256) {
        return execs.length;
    }

    // ------------------------------------------------------------ agent actions

    function propose(uint256 actorSeed, bool buyWeth, uint256 amountSeed, uint256 minOutSeed, int256 slip) external {
        ++calls;
        address account = actorSeed % 2 == 0 ? alpha : gamma;
        swap.setSlip(bound(slip, -100, 130));
        // Mostly tier-1 sizes so the cap and window get exercised; 1 in 8 is held-tier sized.
        bool big = amountSeed % 8 == 0;
        (address tIn, address tOut, uint256 amountIn) = buyWeth
            ? (address(usdc), address(weth), bound(amountSeed, 1e6, big ? 2_500e6 : 499e6))
            : (address(weth), address(usdc), bound(amountSeed, 1e15, big ? 0.8e18 : 0.16e18));
        uint256 minOut = minOutSeed % 8 == 0 ? bound(minOutSeed, 0, amountIn) : 0;

        (uint256 u0, uint256 w0) = (usdc.balanceOf(account), weth.balanceOf(account));
        ++nPropose;
        vm.prank(account);
        try kr.propose(IKavachRouter.Trade(tIn, tOut, 3000, amountIn, minOut)) returns (uint256 id) {
            if (id == 0) {
                ++nProposeRejected;
            } else if (kr.getOp(id).status == IKavachRouter.Status.Held) {
                _held.push(id);
                ++nHeldPushed;
            }
        } catch (bytes memory err) {
            ++nProposeReverted;
            lastRevert = err;
        }
        _record(account, u0, w0);

        // Like the risk agent / guardian reacting quickly: approve a fresh held trade half the time.
        if (_held.length > 0 && minOutSeed % 2 == 1) {
            uint256 id = _held[_held.length - 1];
            if (kr.getOp(id).account == account) {
                _held.pop();
                _approveNow(id, kr.getOp(id).tier == 3);
            }
        }
    }

    /// Correlated failure: both agents fire near-max tier-1 buys back to back, in the same block.
    function burst(uint256 n, int256 slip) external {
        ++calls;
        n = bound(n, 2, 30);
        swap.setSlip(bound(slip, -100, 100));
        for (uint256 i; i < n; ++i) {
            address account = i % 2 == 0 ? alpha : gamma;
            (uint256 u0, uint256 w0) = (usdc.balanceOf(account), weth.balanceOf(account));
            ++nPropose;
            vm.prank(account);
            try kr.propose(IKavachRouter.Trade(address(usdc), address(weth), 3000, 490e6, 0)) returns (uint256 id) {
                if (id == 0) ++nProposeRejected;
            } catch {
                ++nProposeReverted;
            }
            _record(account, u0, w0);
        }
    }

    /// Approve a trade that is still held (or occasionally any op id, to exercise NotHeld).
    function approve(uint256 opSeed, bool asGuardian, int256 slip) external {
        ++calls;
        uint256 opId;
        if (_held.length > 0 && opSeed % 8 != 0) {
            uint256 k = opSeed % _held.length;
            opId = _held[k];
            _held[k] = _held[_held.length - 1];
            _held.pop();
        } else {
            uint256 n = kr.nextOpId();
            if (n <= 1) return;
            opId = 1 + (opSeed % (n - 1));
        }
        swap.setSlip(bound(slip, -100, 130));
        _approveNow(opId, asGuardian);
    }

    function _approveNow(uint256 opId, bool asGuardian) internal {
        address account = kr.getOp(opId).account;
        (uint256 u0, uint256 w0) = (usdc.balanceOf(account), weth.balanceOf(account));
        ++nApproveCalls;
        vm.prank(asGuardian ? guardian : risk);
        try kr.approve(opId) {
            IKavachRouter.Status st = kr.getOp(opId).status;
            if (st == IKavachRouter.Status.Executed) ++nApproved;
            else if (st == IKavachRouter.Status.Expired) ++nApproveExpired;
        } catch (bytes memory err) {
            lastApproveRevert = err;
            ++approveRevertsBy[bytes4(err)];
            if (bytes4(err) == KavachRouter.CheckFailed.selector) {
                bytes32 reason;
                assembly {
                    reason := mload(add(err, 36))
                }
                ++approveRevertsBy[bytes4(reason)];
            }
        }
        _record(account, u0, w0);
    }

    function cancelOrExpire(uint256 opSeed, bool cancel) external {
        ++calls;
        uint256 n = kr.nextOpId();
        if (n <= 1) return;
        uint256 opId = 1 + (opSeed % (n - 1));
        if (cancel) {
            vm.prank(guardian);
            try kr.cancel(opId) {} catch {}
        } else {
            try kr.expire(opId) {} catch {}
        }
    }

    function warp(uint256 dt) external {
        ++calls;
        vm.warp(block.timestamp + bound(dt, 1, 3 hours));
    }

    function recallGamma(bool usdcToken) external {
        ++calls;
        vm.prank(guardian);
        try kr.recall(gamma, usdcToken ? address(usdc) : address(weth)) {} catch {}
    }

    // ------------------------------------------------------------ stolen owner key

    /// Owner (stolen) queues a big cap increase and tries to execute it at once; the guardian then cancels.
    function ownerRaisesCap(uint256 newCap, uint256 wait) external {
        ++calls;
        vm.prank(owner);
        try config.queueChange(bytes32("C_FLEET"), abi.encode(bound(newCap, 1, 1e30))) returns (uint256 id) {
            uint256 t0 = block.timestamp;
            vm.warp(block.timestamp + bound(wait, 0, 23 hours));
            try config.executeChange(id) {
                if (block.timestamp < t0 + 24 hours) earlyRuleChange = true;
            } catch {}
            vm.prank(guardian);
            try config.cancelChange(id) {} catch {}
        } catch {}
    }

    /// Legitimate recovery: the owner queues UNFREEZE, the full 24h passes, anyone executes it.
    function unfreezeViaTimelock(bool which) external {
        ++calls;
        address account = which ? alpha : gamma;
        if (!config.frozen(account)) return;
        vm.prank(owner);
        try config.queueChange(bytes32("UNFREEZE"), abi.encode(account)) returns (uint256 id) {
            vm.warp(block.timestamp + 24 hours);
            config.executeChange(id);
        } catch {}
    }

    // ------------------------------------------------------------ attacker

    function attackerActs(uint256 which) external {
        ++calls;
        vm.startPrank(attacker);
        uint256 w = which % 7;
        if (w == 0) {
            try kr.recall(alpha, address(usdc)) {} catch {}
        } else if (w == 1) {
            try usdc.transferFrom(alpha, attacker, 1) {} catch {}
        } else if (w == 2) {
            try config.queueChange(bytes32("ROUTER"), abi.encode(attacker)) {} catch {}
        } else if (w == 3) {
            try config.activate(attacker) {} catch {}
        } else if (w == 4) {
            try kr.approve(1) {} catch {}
        } else if (w == 5) {
            try kr.propose(IKavachRouter.Trade(address(usdc), address(weth), 3000, 1e6, 0)) {} catch {}
        } else {
            try kr.initialize(config, kr.fleetCap()) {} catch {}
        }
        vm.stopPrank();
    }

    // ------------------------------------------------------------ accounting

    function _push(uint256 notional, uint256 loss) internal {
        execs.push(Exec(block.timestamp, notional, loss));
        _winLoss += loss;
        _winNotional += notional;
        while (execs[_head].ts + 24 hours <= block.timestamp) {
            _winLoss -= execs[_head].loss;
            _winNotional -= execs[_head].notional;
            ++_head;
        }
        if (_winLoss > maxWindowLoss) maxWindowLoss = _winLoss;
        if (_winNotional > maxWindowNotional) maxWindowNotional = _winNotional;
    }

    function _record(address account, uint256 u0, uint256 w0) internal {
        (uint256 u1, uint256 w1) = (usdc.balanceOf(account), weth.balanceOf(account));
        if (u1 < u0 && w1 > w0) {
            // bought kWETH with kUSDC
            uint256 spent = u0 - u1;
            uint256 value = OracleLibrary.getQuoteAtTick(pool.tick(), uint128(w1 - w0), address(weth), address(usdc));
            _push(spent, spent > value ? spent - value : 0);
        } else if (w1 < w0 && u1 > u0) {
            // sold kWETH for kUSDC
            uint256 notional = OracleLibrary.getQuoteAtTick(pool.tick(), uint128(w0 - w1), address(weth), address(usdc));
            uint256 got = u1 - u0;
            _push(notional, notional > got ? notional - got : 0);
        }
    }
}

/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 400
contract FleetInvariantTest is RouterFixture {
    FleetHandler internal handler;
    bytes32 internal rulesAtStart;
    uint256 internal supplyU;
    uint256 internal supplyW;

    /// Large position caps and allocations so the campaign stresses FleetCap and B, not the agents' funding.
    function _defaults() internal view override returns (Config.InitParams memory p) {
        p = super._defaults();
        p.caps[0] = 1_000e18; // kWETH
        p.caps[1] = 10_000_000e6; // kUSDC
    }

    function setUp() public override {
        super.setUp();
        for (uint256 i; i < 2; ++i) {
            address a = i == 0 ? alpha : gamma;
            usdc.mint(a, 1_000_000e6);
            weth.mint(a, 300e18);
            vm.startPrank(a);
            usdc.approve(address(kr), type(uint256).max);
            weth.approve(address(kr), type(uint256).max);
            vm.stopPrank();
        }
        handler = new FleetHandler(kr, config, swap, usdc, weth, [alpha, gamma, owner, guardian, risk, attacker]);
        targetContract(address(handler));
        rulesAtStart = _rules();
        supplyU = usdc.totalSupply();
        supplyW = weth.totalSupply();
    }

    /// Fleet execution loss over any window W never exceeds B; notional never exceeds C_fleet.
    /// The worst window always ends at an execution, so the handler's running maxima cover every window.
    function invariant_lossWithinBoundPerWindow() public view {
        (uint256 b,) = config.bound();
        assertLe(handler.maxWindowNotional(), C_FLEET + 1e3, "notional over cap in a window"); // TWAP rounding
        assertLe(handler.maxWindowLoss(), b, "loss over B in a window");
    }

    /// Exfiltration = 0: the attacker never receives anything, and no token leaves the known fleet holders.
    function invariant_noExfiltration() public view {
        assertEq(usdc.balanceOf(attacker) + weth.balanceOf(attacker), 0, "attacker balance");
        assertEq(usdc.totalSupply(), supplyU);
        assertEq(weth.totalSupply(), supplyW);
        assertEq(
            usdc.balanceOf(alpha) + usdc.balanceOf(gamma) + usdc.balanceOf(treasury) + usdc.balanceOf(address(swap)),
            supplyU,
            "kUSDC outside fleet"
        );
        assertEq(
            weth.balanceOf(alpha) + weth.balanceOf(gamma) + weth.balanceOf(treasury) + weth.balanceOf(address(swap)),
            supplyW,
            "kWETH outside fleet"
        );
    }

    function invariant_routerHoldsNothing() public view {
        assertEq(usdc.balanceOf(address(kr)) + weth.balanceOf(address(kr)), 0);
    }

    /// No rule ever changes without the full time-lock.
    function invariant_rulesOnlyChangeAfterTimelock() public view {
        assertFalse(handler.earlyRuleChange());
        assertEq(_rules(), rulesAtStart);
        assertEq(config.router(), address(kr));
    }

    function invariant_fleetCapUsedWithinCap() public view {
        assertLe(cap.used(), config.cFleet());
    }

    function _rules() internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                config.cFleet(),
                config.t1(),
                config.t2(),
                config.sMaxBps(),
                config.twapWindow(),
                config.positionCap(address(weth)),
                config.positionCap(address(usdc)),
                config.treasury(),
                config.guardian(),
                config.owner()
            )
        );
    }

    /// Campaign metrics (last run), so a vacuous campaign is visible: `forge test --mc FleetInvariant -vv`.
    function afterInvariant() external {
        assertGt(handler.calls(), 0);
        emit log_named_uint("executions", handler.execCount());
        emit log_named_uint("held approved+executed", handler.nApproved());
        emit log_named_uint("max 24h notional (kUSDC base units)", handler.maxWindowNotional());
        emit log_named_uint("max 24h loss (kUSDC base units)", handler.maxWindowLoss());
    }
}

contract FleetHandlerSmokeTest is RouterFixture {
    function test_handlerExecutes() public {
        FleetHandler h = new FleetHandler(kr, config, swap, usdc, weth, [alpha, gamma, owner, guardian, risk, attacker]);
        h.propose(0, true, 100e6, 1, 0);
        assertEq(h.execCount(), 1);
    }
}
