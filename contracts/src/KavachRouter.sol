// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IKavachRouter} from "./interfaces/IKavachRouter.sol";
import {IConfig} from "./interfaces/IConfig.sol";
import {IFleetCap} from "./interfaces/IFleetCap.sol";
import {ISwapRouter02Min} from "./interfaces/external/ISwapRouter02Min.sol";
import {KavachChecks} from "./lib/KavachChecks.sol";
import {TwapOracle} from "./lib/TwapOracle.sol";

/// @title KavachRouter
/// @notice The only path for fleet value: trader Bloxchain account -> KavachRouter -> Uniswap v3 (SwapRouter02).
///         Output always goes to the calling account (no recipient parameter). Every trade is checked against
///         Config (pause, freeze, trader allowlist, pair allowlist, position cap) and FleetCap, priced against the
///         pool TWAP (minOut floor = TWAP * (1 - s_max)), and tiered by notional: small trades execute now, larger
///         ones are held for the risk co-signer or the guardian and re-checked at execution.
///         Rejected proposals do not revert: they emit TradeRejected and bump a per-account counter; 3 counted
///         rejections within 10 minutes freeze the account on-chain.
/// @dev Deployed with CREATE2 (constructor args are nonce-independent), then wired to Config/FleetCap once by the
///      deployer. No delegatecall, no upgrade path, no recipient parameter. Unaudited hackathon code.
contract KavachRouter is IKavachRouter, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    /// @notice Counted rejections that trigger an auto-freeze ...
    uint256 public constant REJECT_LIMIT = 3;
    /// @notice ... when they all fall within this many seconds.
    uint256 public constant REJECT_WINDOW = 10 minutes;

    error NotDeployer();
    error AlreadyInitialized();
    error NotInitialized();
    error WiringMismatch();
    error ZeroAddress();
    error NotGuardian();
    error NotGuardianOrRisk();
    error NotApprover(uint8 tier);
    error NotHeld(uint256 opId);
    error NotExpired(uint256 opId);
    error CheckFailed(bytes32 reason);
    error SlippageExceeded(uint256 received, uint256 minOut);
    error PositionCapExceeded(uint256 balanceAfter, uint256 cap);
    error NotTraderAccount(address account);
    error NothingToRecall();

    struct Rejections {
        uint64[3] times; // ring buffer of the last REJECT_LIMIT counted rejections
        uint8 next;
        uint32 total;
    }

    /// @notice Uniswap SwapRouter02.
    ISwapRouter02Min public immutable swapRouter;
    /// @notice Only address allowed to call initialize (once).
    address public immutable deployer;

    IConfig public config;
    IFleetCap public fleetCap;

    uint256 public nextOpId = 1;
    mapping(uint256 => Op) internal _ops;
    mapping(address => Rejections) internal _rejections;

    /// @param swapRouter_ Uniswap SwapRouter02
    /// @param deployer_ EOA that will call initialize; passed in because msg.sender is the CREATE2 factory
    constructor(ISwapRouter02Min swapRouter_, address deployer_) {
        if (address(swapRouter_) == address(0) || deployer_ == address(0)) revert ZeroAddress();
        swapRouter = swapRouter_;
        deployer = deployer_;
    }

    /// @notice One-time wiring to Config and FleetCap. Deployer only. Both must already point at this router.
    /// @param config_ Kavach Config (its router() must be this contract)
    /// @param fleetCap_ FleetCap (its config() must be config_)
    function initialize(IConfig config_, IFleetCap fleetCap_) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (address(config) != address(0)) revert AlreadyInitialized();
        if (config_.router() != address(this) || address(fleetCap_.config()) != address(config_)) {
            revert WiringMismatch();
        }
        config = config_;
        fleetCap = fleetCap_;
    }

    modifier initialized() {
        if (address(config) == address(0)) revert NotInitialized();
        _;
    }

    modifier onlyGuardian() {
        if (msg.sender != config.guardian()) revert NotGuardian();
        _;
    }

    // ---------------------------------------------------------------- trading

    /// @notice Propose a trade from the calling account (a trader Bloxchain account).
    /// @dev Tier 1 executes now; tiers 2-3 are held. A failed check emits TradeRejected and returns 0.
    /// @param t The trade. Output goes to msg.sender.
    /// @return opId The operation id, or 0 if rejected
    function propose(Trade calldata t) external nonReentrant initialized returns (uint256 opId) {
        address account = msg.sender;
        (bytes32 reason, uint256 notional, uint256 twapOut) = _check(account, t.tokenIn, t.tokenOut, t.fee, t.amountIn);
        if (reason != KavachChecks.OK) {
            _reject(account, reason);
            return 0;
        }

        uint8 tier = KavachChecks.tierOf(notional, config.t1(), config.t2());
        opId = nextOpId++;
        Op memory op = Op({
            account: account,
            tokenIn: t.tokenIn,
            tokenOut: t.tokenOut,
            fee: t.fee,
            tier: tier,
            status: Status.Held,
            deadline: uint64(block.timestamp + config.holdPeriod()),
            amountIn: t.amountIn,
            minOut: t.minOut
        });

        if (tier == KavachChecks.TIER_NOW) {
            op.status = Status.Executed;
            _ops[opId] = op;
            _execute(opId, op, notional, twapOut);
        } else {
            _ops[opId] = op;
            emit TradeHeld(opId, account, tier, op.deadline);
        }
    }

    /// @notice Approve and execute a held trade. Tier 2: risk or guardian. Tier 3: guardian.
    /// @dev Re-runs every check at current state. A trade past its deadline is marked Expired and never executes.
    /// @param opId The held operation
    function approve(uint256 opId) external nonReentrant initialized {
        address guardian = config.guardian();
        if (msg.sender != guardian && msg.sender != config.risk()) revert NotApprover(0);
        Op storage op = _ops[opId];
        if (op.status != Status.Held) revert NotHeld(opId);
        if (block.timestamp > op.deadline) {
            op.status = Status.Expired;
            emit TradeExpired(opId);
            return;
        }

        (bytes32 reason, uint256 notional, uint256 twapOut) =
            _check(op.account, op.tokenIn, op.tokenOut, op.fee, op.amountIn);
        if (reason != KavachChecks.OK) revert CheckFailed(reason);

        // The tier can only go up at execution (e.g. the TWAP moved), never down.
        uint8 tier = KavachChecks.tierOf(notional, config.t1(), config.t2());
        if (op.tier > tier) tier = op.tier;
        if (tier == KavachChecks.TIER_GUARDIAN && msg.sender != guardian) revert NotApprover(tier);

        op.status = Status.Executed;
        emit TradeApproved(opId, msg.sender);
        _execute(opId, op, notional, twapOut);
    }

    /// @notice Cancel a held trade. Guardian only.
    /// @param opId The held operation
    function cancel(uint256 opId) external initialized onlyGuardian {
        Op storage op = _ops[opId];
        if (op.status != Status.Held) revert NotHeld(opId);
        op.status = Status.Cancelled;
        emit TradeCancelled(opId, msg.sender);
    }

    /// @notice Mark a held trade past its deadline as Expired. Anyone.
    /// @param opId The held operation
    function expire(uint256 opId) external {
        Op storage op = _ops[opId];
        if (op.status != Status.Held) revert NotHeld(opId);
        if (block.timestamp <= op.deadline) revert NotExpired(opId);
        op.status = Status.Expired;
        emit TradeExpired(opId);
    }

    // ---------------------------------------------------------------- safety

    /// @notice Freeze a trader account now. Guardian or risk. (Config emits AgentFrozen.)
    /// @param account The trader account
    function freeze(address account) external initialized {
        if (msg.sender != config.guardian() && msg.sender != config.risk()) revert NotGuardianOrRisk();
        config.freeze(account);
    }

    /// @notice Pause the whole fleet now. Guardian only. (Config emits FleetPaused.)
    function pause() external initialized onlyGuardian {
        config.pause();
    }

    /// @notice Move a trader account's `token` (up to its allowance to this router) to Config.treasury. Guardian only.
    /// @dev The destination is always Config.treasury (time-locked); there is no recipient parameter.
    /// @param account The trader account
    /// @param token The token to recall
    function recall(address account, address token) external nonReentrant initialized onlyGuardian {
        if (!config.isTrader(account)) revert NotTraderAccount(account);
        address treasury = config.treasury();
        uint256 bal = IERC20(token).balanceOf(account);
        uint256 allowed = IERC20(token).allowance(account, address(this));
        uint256 amount = bal < allowed ? bal : allowed;
        if (amount == 0) revert NothingToRecall();
        IERC20(token).safeTransferFrom(account, treasury, amount);
        emit FundsRecalled(account, token, amount, treasury);
    }

    // ---------------------------------------------------------------- views

    /// @notice A stored operation.
    function getOp(uint256 opId) external view returns (Op memory) {
        return _ops[opId];
    }

    /// @notice Total counted rejections for an account.
    function rejectionCount(address account) external view returns (uint256) {
        return _rejections[account].total;
    }

    // ---------------------------------------------------------------- internal

    /// @dev Loads rules and chain values into memory, then runs the pure KavachChecks.validate.
    ///      Prices only when the cheap checks pass (and so the pool is known to be allowed).
    function _check(address account, address tokenIn, address tokenOut, uint24 fee, uint256 amountIn)
        internal
        view
        returns (bytes32 reason, uint256 notional, uint256 twapOut)
    {
        IConfig c = config;
        KavachChecks.Rules memory r;
        r.paused = c.paused();
        r.isTrader = c.isTrader(account);
        r.frozen = c.frozen(account);
        address pool = tokenIn == tokenOut ? address(0) : c.poolFor(tokenIn, tokenOut, fee);
        r.pairAllowed = pool != address(0);

        KavachChecks.Proposal memory p;
        p.tokenIn = tokenIn;
        p.tokenOut = tokenOut;
        p.amountIn = amountIn;

        if (!r.paused && r.isTrader && !r.frozen && r.pairAllowed && amountIn != 0) {
            twapOut = TwapOracle.quote(pool, c.twapWindow(), amountIn, tokenIn, tokenOut);
            // Every allowed pair contains the quote token (Config enforces it).
            notional = tokenIn == c.quoteToken() ? amountIn : twapOut;
            p.notional = notional;
            p.twapOut = twapOut;
            p.balanceOut = IERC20(tokenOut).balanceOf(account);
            r.positionCapOut = c.positionCap(tokenOut);
            r.fleetHeadroom = fleetCap.headroom();
        }
        reason = KavachChecks.validate(r, p);
    }

    /// @dev Charge FleetCap, pull amountIn, swap with recipient = account, verify output and position cap.
    function _execute(uint256 opId, Op memory op, uint256 notional, uint256 twapOut) internal {
        uint256 minOut = KavachChecks.effectiveMinOut(op.minOut, twapOut, config.sMaxBps());
        fleetCap.consume(notional);

        IERC20 tokenIn = IERC20(op.tokenIn);
        IERC20 tokenOut = IERC20(op.tokenOut);
        tokenIn.safeTransferFrom(op.account, address(this), op.amountIn);
        tokenIn.forceApprove(address(swapRouter), op.amountIn);

        uint256 before = tokenOut.balanceOf(op.account);
        swapRouter.exactInputSingle(
            ISwapRouter02Min.ExactInputSingleParams({
                tokenIn: op.tokenIn,
                tokenOut: op.tokenOut,
                fee: op.fee,
                recipient: op.account,
                amountIn: op.amountIn,
                amountOutMinimum: minOut,
                sqrtPriceLimitX96: 0
            })
        );
        uint256 received = tokenOut.balanceOf(op.account) - before;
        if (received < minOut) revert SlippageExceeded(received, minOut);
        uint256 cap = config.positionCap(op.tokenOut);
        if (!KavachChecks.withinPositionCap(before + received, cap)) {
            revert PositionCapExceeded(before + received, cap);
        }
        if (tokenIn.allowance(address(this), address(swapRouter)) != 0) tokenIn.forceApprove(address(swapRouter), 0);

        emit TradeExecuted(opId, op.account, op.amountIn, received);
    }

    /// @dev Emits TradeRejected. Counts it unless the fleet is paused or the caller is not a trader; the
    ///      REJECT_LIMIT-th counted rejection within REJECT_WINDOW freezes the account in Config.
    function _reject(address account, bytes32 reason) internal {
        emit TradeRejected(account, reason);
        if (reason == KavachChecks.PAUSED || reason == KavachChecks.NOT_TRADER) return;

        Rejections storage rj = _rejections[account];
        rj.times[rj.next] = uint64(block.timestamp);
        rj.next = uint8((rj.next + 1) % REJECT_LIMIT);
        rj.total += 1;
        // After the write, `next` points at the oldest of the last REJECT_LIMIT rejections.
        if (rj.total >= REJECT_LIMIT && block.timestamp - rj.times[rj.next] <= REJECT_WINDOW && !config.frozen(account))
        {
            config.freeze(account);
        }
    }
}
