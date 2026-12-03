// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {IUniswapV3Factory} from "@uniswap/v3-core/contracts/interfaces/IUniswapV3Factory.sol";
import {IConfig} from "./interfaces/IConfig.sol";
import {KavachChecks} from "./lib/KavachChecks.sol";

/// @title Config
/// @notice Kavach fleet rules: caps, tier thresholds, allowlists, s_max, TWAP window, roles.
///         Every rule change goes through this contract's own time-lock: queue -> DELAY (24h) -> execute.
///         This holds even if the owner's Bloxchain account uses its instant meta-tx path.
///         Pause and freeze are instant; unpause and unfreeze are time-locked rule changes.
///         Pre-provisioned agent slots: accounts registered at deploy as inactive traders. The guardian can
///         activate one instantly; activation only flips that slot to an active trader. It changes no cap,
///         threshold, pair, role or other value, so the loss bound is unchanged (the fleet cap is shared).
/// @dev Owned by the treasury Bloxchain account. No delegatecall, no upgrade path. Unaudited hackathon code.
contract Config is IConfig {
    using EnumerableSet for EnumerableSet.UintSet;
    using EnumerableSet for EnumerableSet.Bytes32Set;

    // ---------------------------------------------------------------- constants

    /// @notice Rule-change time-lock T.
    uint256 public constant DELAY = 24 hours;
    /// @notice A queued change can be executed for this long after its eta, then it expires.
    uint256 public constant GRACE = 7 days;
    /// @notice FleetCap window W.
    uint256 public constant FLEET_WINDOW = 24 hours;
    /// @notice Max queued changes at once. Keeps bound() and cancelChange() cheap, so a stolen owner key cannot
    ///         spam the queue until the guardian's cancel runs out of gas.
    uint256 public constant MAX_PENDING = 32;

    uint256 public constant MAX_S_MAX_BPS = 500; // 5%
    uint32 public constant MIN_TWAP_WINDOW = 5 minutes;
    uint32 public constant MAX_TWAP_WINDOW = 1 days;
    uint256 public constant MIN_HOLD_PERIOD = 5 minutes;
    uint256 public constant MAX_HOLD_PERIOD = 7 days;

    bytes32 public constant C_FLEET = "C_FLEET"; // (uint256)
    bytes32 public constant THRESHOLDS = "THRESHOLDS"; // (uint256 t1, uint256 t2)
    bytes32 public constant S_MAX_BPS = "S_MAX_BPS"; // (uint256)
    bytes32 public constant TWAP_WINDOW = "TWAP_WINDOW"; // (uint32)
    bytes32 public constant HOLD_PERIOD = "HOLD_PERIOD"; // (uint256)
    bytes32 public constant POSITION_CAP = "POSITION_CAP"; // (address token, uint256 cap)
    bytes32 public constant PAIR = "PAIR"; // (address tokenA, address tokenB, uint24 fee, bool allowed)
    bytes32 public constant TRADER = "TRADER"; // (address account, bool allowed)
    bytes32 public constant ROUTER = "ROUTER"; // (address)
    bytes32 public constant TREASURY = "TREASURY"; // (address)
    bytes32 public constant GUARDIAN = "GUARDIAN"; // (address)
    bytes32 public constant RISK = "RISK"; // (address)
    bytes32 public constant OWNER = "OWNER"; // (address)
    bytes32 public constant UNPAUSE = "UNPAUSE"; // ()
    bytes32 public constant UNFREEZE = "UNFREEZE"; // (address account)

    // ---------------------------------------------------------------- errors

    error NotOwner();
    error NotGuardian();
    error NotAuthorized();
    error NotOwnerOrGuardian();
    error ZeroAddress();
    error UnknownKey(bytes32 key);
    error InvalidValue(bytes32 key);
    error PairWithoutQuoteToken();
    error PoolNotFound(address tokenA, address tokenB, uint24 fee);
    error NotPending(uint256 id);
    error TooEarly(uint256 eta);
    error ChangeExpired(uint256 id);
    error TooManyPending();
    error NotSlot(address account);

    // ---------------------------------------------------------------- storage

    struct Change {
        bytes32 key;
        bytes data;
        uint64 eta;
    }

    struct InitParams {
        address owner;
        address guardian;
        address risk;
        address treasury;
        address router;
        uint256 cFleet;
        uint256 t1;
        uint256 t2;
        uint256 sMaxBps;
        uint32 twapWindow;
        uint256 holdPeriod;
        address[] traders;
        address[] slots; // pre-provisioned, inactive agent slots
        address[] pairTokenA;
        address[] pairTokenB;
        uint24[] pairFee;
        address[] capTokens;
        uint256[] caps;
    }

    /// @notice Token every notional and cap is denominated in (kUSDC).
    address public immutable quoteToken;
    /// @notice Uniswap v3 factory used to resolve and verify pools.
    IUniswapV3Factory public immutable uniswapFactory;

    address public owner;
    address public guardian;
    address public risk;
    address public treasury;
    address public router;

    uint256 public cFleet;
    uint256 public t1;
    uint256 public t2;
    uint256 public sMaxBps;
    uint32 public twapWindow;
    uint256 public holdPeriod;

    bool public paused;
    mapping(address => bool) public frozen;
    mapping(address => bool) public isTrader;
    mapping(address => bool) public isSlot;
    mapping(address => uint256) public positionCap;

    mapping(bytes32 => address) internal _pools; // pairKey -> pool (zero = not allowed)
    mapping(bytes32 => uint24) internal _pairFee;
    EnumerableSet.Bytes32Set internal _allowedPairs;

    mapping(uint256 => Change) public changes;
    EnumerableSet.UintSet internal _pending;
    uint256 public nextChangeId = 1;

    // ---------------------------------------------------------------- modifiers

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyGuardian() {
        if (msg.sender != guardian) revert NotGuardian();
        _;
    }

    // ---------------------------------------------------------------- constructor

    /// @param quoteToken_ kUSDC
    /// @param factory_ Uniswap v3 factory
    /// @param p Initial rules. The router address is predicted by the deploy script.
    constructor(address quoteToken_, address factory_, InitParams memory p) {
        if (quoteToken_ == address(0) || factory_ == address(0)) revert ZeroAddress();
        quoteToken = quoteToken_;
        uniswapFactory = IUniswapV3Factory(factory_);

        _setAddress(OWNER, p.owner);
        _setAddress(GUARDIAN, p.guardian);
        _setAddress(RISK, p.risk);
        _setAddress(TREASURY, p.treasury);
        _setAddress(ROUTER, p.router);
        _setCFleet(p.cFleet);
        _setThresholds(p.t1, p.t2);
        _setSMax(p.sMaxBps);
        _setTwapWindow(p.twapWindow);
        _setHoldPeriod(p.holdPeriod);
        for (uint256 i; i < p.traders.length; ++i) {
            _setTrader(p.traders[i], true);
        }
        for (uint256 i; i < p.slots.length; ++i) {
            address s = p.slots[i];
            if (s == address(0)) revert ZeroAddress();
            if (isTrader[s]) revert InvalidValue(TRADER);
            isSlot[s] = true;
        }
        if (p.pairTokenA.length != p.pairTokenB.length || p.pairTokenA.length != p.pairFee.length) {
            revert InvalidValue(PAIR);
        }
        for (uint256 i; i < p.pairTokenA.length; ++i) {
            _setPair(p.pairTokenA[i], p.pairTokenB[i], p.pairFee[i], true);
        }
        if (p.capTokens.length != p.caps.length) revert InvalidValue(POSITION_CAP);
        for (uint256 i; i < p.capTokens.length; ++i) {
            _setPositionCap(p.capTokens[i], p.caps[i]);
        }
    }

    // ---------------------------------------------------------------- time-locked changes

    /// @notice Queue a rule change. Executable after DELAY, for GRACE. Owner only.
    /// @param key One of the key constants
    /// @param data ABI-encoded value for the key (see key comments)
    /// @return id The change id
    function queueChange(bytes32 key, bytes calldata data) external onlyOwner returns (uint256 id) {
        if (_pending.length() >= MAX_PENDING) revert TooManyPending();
        _validate(key, data);
        bytes memory old = _currentData(key, data);
        id = nextChangeId++;
        uint64 eta = uint64(block.timestamp + DELAY);
        changes[id] = Change({key: key, data: data, eta: eta});
        _pending.add(id);
        emit RuleChangeQueued(id, key, old, data, eta);
        _emitBound();
    }

    /// @notice Cancel a queued change. Guardian or owner.
    /// @param id The change id
    function cancelChange(uint256 id) external {
        if (msg.sender != guardian && msg.sender != owner) revert NotOwnerOrGuardian();
        if (!_pending.remove(id)) revert NotPending(id);
        emit RuleChangeCancelled(id, changes[id].key, msg.sender);
        _emitBound();
    }

    /// @notice Apply a queued change once its eta has passed. Anyone may call; the content was fixed at queue time.
    /// @param id The change id
    function executeChange(uint256 id) external {
        if (!_pending.contains(id)) revert NotPending(id);
        Change storage c = changes[id];
        if (block.timestamp < c.eta) revert TooEarly(c.eta);
        if (block.timestamp > uint256(c.eta) + GRACE) revert ChangeExpired(id);
        _pending.remove(id);
        _apply(c.key, c.data);
        emit RuleChangeExecuted(id, c.key, c.data);
        _emitBound();
    }

    // ---------------------------------------------------------------- instant safety actions

    /// @notice Pause the whole fleet immediately. Guardian, or the router (which gates its own pause() to guardian).
    function pause() external {
        if (msg.sender != guardian && msg.sender != router) revert NotAuthorized();
        paused = true;
        emit FleetPaused(msg.sender);
    }

    /// @notice Freeze one trader account immediately. Guardian, risk, or the router.
    /// @param account The trader account
    function freeze(address account) external {
        if (msg.sender != guardian && msg.sender != risk && msg.sender != router) revert NotAuthorized();
        frozen[account] = true;
        emit AgentFrozen(account, msg.sender);
    }

    /// @notice Activate a pre-provisioned agent slot immediately. Guardian only, one-time per slot.
    /// @dev Changes nothing but this slot's trader flag: no cap, pair, threshold or role is touched, so B is unchanged.
    /// @param account The slot's Bloxchain account
    function activate(address account) external onlyGuardian {
        if (!isSlot[account]) revert NotSlot(account);
        isSlot[account] = false;
        isTrader[account] = true;
        emit AgentActivated(account, msg.sender);
    }

    // ---------------------------------------------------------------- views

    /// @notice Pool for an allowed pair, or zero if the pair/fee is not allowed.
    function poolFor(address tokenA, address tokenB, uint24 fee) external view returns (address) {
        return _pools[_pairKey(tokenA, tokenB, fee)];
    }

    /// @notice Ids of changes that are queued and not yet executed or cancelled.
    function pendingChanges() external view returns (uint256[] memory) {
        return _pending.values();
    }

    /// @notice Worst-case loss bound B over the next DELAY, in kUSDC base units.
    /// @dev Takes the larger of the current and any pending C_FLEET / S_MAX / allowed-pair fee, since a pending
    ///      change can land inside the horizon. `criticalChangePending` is true when a pending change would swap
    ///      the router, treasury, owner or guardian: then B only holds if the guardian cancels it in time.
    /// @return b The bound
    /// @return criticalChangePending True if a role/router/treasury change is queued
    function bound() public view returns (uint256 b, bool criticalChangePending) {
        uint256 c = cFleet;
        uint256 s = sMaxBps;
        uint256 f = _maxAllowedFee();
        uint256 n = _pending.length();
        for (uint256 i; i < n; ++i) {
            Change storage ch = changes[_pending.at(i)];
            bytes32 k = ch.key;
            if (k == C_FLEET) {
                uint256 v = abi.decode(ch.data, (uint256));
                if (v > c) c = v;
            } else if (k == S_MAX_BPS) {
                uint256 v = abi.decode(ch.data, (uint256));
                if (v > s) s = v;
            } else if (k == PAIR) {
                (,, uint24 fee, bool allowed) = abi.decode(ch.data, (address, address, uint24, bool));
                if (allowed && fee > f) f = fee;
            } else if (k == ROUTER || k == TREASURY || k == OWNER || k == GUARDIAN) {
                criticalChangePending = true;
            }
        }
        b = KavachChecks.lossBound(c, DELAY, FLEET_WINDOW, s, f);
    }

    // ---------------------------------------------------------------- internal: apply

    function _apply(bytes32 key, bytes memory data) internal {
        if (key == C_FLEET) {
            _setCFleet(abi.decode(data, (uint256)));
        } else if (key == THRESHOLDS) {
            (uint256 a, uint256 b) = abi.decode(data, (uint256, uint256));
            _setThresholds(a, b);
        } else if (key == S_MAX_BPS) {
            _setSMax(abi.decode(data, (uint256)));
        } else if (key == TWAP_WINDOW) {
            _setTwapWindow(abi.decode(data, (uint32)));
        } else if (key == HOLD_PERIOD) {
            _setHoldPeriod(abi.decode(data, (uint256)));
        } else if (key == POSITION_CAP) {
            (address token, uint256 cap) = abi.decode(data, (address, uint256));
            _setPositionCap(token, cap);
        } else if (key == PAIR) {
            (address a, address b, uint24 fee, bool allowed) = abi.decode(data, (address, address, uint24, bool));
            _setPair(a, b, fee, allowed);
        } else if (key == TRADER) {
            (address account, bool allowed) = abi.decode(data, (address, bool));
            _setTrader(account, allowed);
        } else if (key == UNPAUSE) {
            paused = false;
            emit FleetUnpaused();
        } else if (key == UNFREEZE) {
            address account = abi.decode(data, (address));
            frozen[account] = false;
            emit AgentUnfrozen(account);
        } else if (key == ROUTER || key == TREASURY || key == GUARDIAN || key == RISK || key == OWNER) {
            _setAddress(key, abi.decode(data, (address)));
        } else {
            revert UnknownKey(key);
        }
    }

    /// @dev Current value for `key` in the same encoding as `data`. Reverts on unknown keys.
    function _currentData(bytes32 key, bytes calldata data) internal view returns (bytes memory) {
        if (key == C_FLEET) return abi.encode(cFleet);
        if (key == THRESHOLDS) return abi.encode(t1, t2);
        if (key == S_MAX_BPS) return abi.encode(sMaxBps);
        if (key == TWAP_WINDOW) return abi.encode(twapWindow);
        if (key == HOLD_PERIOD) return abi.encode(holdPeriod);
        if (key == POSITION_CAP) {
            (address token,) = abi.decode(data, (address, uint256));
            return abi.encode(token, positionCap[token]);
        }
        if (key == PAIR) {
            (address a, address b, uint24 fee,) = abi.decode(data, (address, address, uint24, bool));
            return abi.encode(a, b, fee, _pools[_pairKey(a, b, fee)] != address(0));
        }
        if (key == TRADER) {
            (address account,) = abi.decode(data, (address, bool));
            return abi.encode(account, isTrader[account]);
        }
        if (key == UNPAUSE) return abi.encode(paused);
        if (key == UNFREEZE) {
            address account = abi.decode(data, (address));
            return abi.encode(account, frozen[account]);
        }
        if (key == ROUTER) return abi.encode(router);
        if (key == TREASURY) return abi.encode(treasury);
        if (key == GUARDIAN) return abi.encode(guardian);
        if (key == RISK) return abi.encode(risk);
        if (key == OWNER) return abi.encode(owner);
        revert UnknownKey(key);
    }

    // ---------------------------------------------------------------- internal: validation

    /// @dev Decodes `data` for `key` and runs the same checks the setter will run. Reverts on bad input.
    function _validate(bytes32 key, bytes memory data) internal view {
        if (key == C_FLEET) {
            _checkCFleet(abi.decode(data, (uint256)));
        } else if (key == THRESHOLDS) {
            (uint256 a, uint256 b) = abi.decode(data, (uint256, uint256));
            _checkThresholds(a, b);
        } else if (key == S_MAX_BPS) {
            _checkSMax(abi.decode(data, (uint256)));
        } else if (key == TWAP_WINDOW) {
            _checkTwapWindow(abi.decode(data, (uint32)));
        } else if (key == HOLD_PERIOD) {
            _checkHoldPeriod(abi.decode(data, (uint256)));
        } else if (key == POSITION_CAP) {
            (address token,) = abi.decode(data, (address, uint256));
            if (token == address(0)) revert ZeroAddress();
        } else if (key == PAIR) {
            (address a, address b, uint24 fee, bool allowed) = abi.decode(data, (address, address, uint24, bool));
            _checkPair(a, b, fee, allowed);
        } else if (key == TRADER) {
            (address account,) = abi.decode(data, (address, bool));
            if (account == address(0)) revert ZeroAddress();
        } else if (key == UNPAUSE) {
            if (data.length != 0) revert InvalidValue(UNPAUSE);
        } else if (key == UNFREEZE) {
            abi.decode(data, (address));
        } else if (key == ROUTER || key == TREASURY || key == GUARDIAN || key == RISK || key == OWNER) {
            if (abi.decode(data, (address)) == address(0)) revert ZeroAddress();
        } else {
            revert UnknownKey(key);
        }
    }

    function _checkCFleet(uint256 v) internal pure {
        if (v == 0) revert InvalidValue(C_FLEET);
    }

    function _checkThresholds(uint256 a, uint256 b) internal pure {
        if (a == 0 || a > b) revert InvalidValue(THRESHOLDS);
    }

    function _checkSMax(uint256 v) internal pure {
        if (v == 0 || v > MAX_S_MAX_BPS) revert InvalidValue(S_MAX_BPS);
    }

    function _checkTwapWindow(uint32 v) internal pure {
        if (v < MIN_TWAP_WINDOW || v > MAX_TWAP_WINDOW) revert InvalidValue(TWAP_WINDOW);
    }

    function _checkHoldPeriod(uint256 v) internal pure {
        if (v < MIN_HOLD_PERIOD || v > MAX_HOLD_PERIOD) revert InvalidValue(HOLD_PERIOD);
    }

    function _checkPair(address a, address b, uint24 fee, bool allowed) internal view returns (address pool) {
        if (a != quoteToken && b != quoteToken) revert PairWithoutQuoteToken();
        if (a == b) revert InvalidValue(PAIR);
        if (allowed) {
            pool = uniswapFactory.getPool(a, b, fee);
            if (pool == address(0)) revert PoolNotFound(a, b, fee);
        }
    }

    // ---------------------------------------------------------------- internal: setters

    function _setAddress(bytes32 key, address v) internal {
        if (v == address(0)) revert ZeroAddress();
        if (key == ROUTER) router = v;
        else if (key == TREASURY) treasury = v;
        else if (key == GUARDIAN) guardian = v;
        else if (key == RISK) risk = v;
        else owner = v; // OWNER
    }

    function _setCFleet(uint256 v) internal {
        _checkCFleet(v);
        cFleet = v;
    }

    function _setThresholds(uint256 a, uint256 b) internal {
        _checkThresholds(a, b);
        t1 = a;
        t2 = b;
    }

    function _setSMax(uint256 v) internal {
        _checkSMax(v);
        sMaxBps = v;
    }

    function _setTwapWindow(uint32 v) internal {
        _checkTwapWindow(v);
        twapWindow = v;
    }

    function _setHoldPeriod(uint256 v) internal {
        _checkHoldPeriod(v);
        holdPeriod = v;
    }

    function _setPositionCap(address token, uint256 cap) internal {
        if (token == address(0)) revert ZeroAddress();
        positionCap[token] = cap;
    }

    function _setTrader(address account, bool allowed) internal {
        if (account == address(0)) revert ZeroAddress();
        isTrader[account] = allowed;
    }

    function _setPair(address a, address b, uint24 fee, bool allowed) internal {
        address pool = _checkPair(a, b, fee, allowed);
        bytes32 k = _pairKey(a, b, fee);
        if (allowed) {
            _pools[k] = pool;
            _pairFee[k] = fee;
            _allowedPairs.add(k);
        } else {
            delete _pools[k];
            delete _pairFee[k];
            _allowedPairs.remove(k);
        }
    }

    function _maxAllowedFee() internal view returns (uint256 f) {
        uint256 n = _allowedPairs.length();
        for (uint256 i; i < n; ++i) {
            uint24 fee = _pairFee[_allowedPairs.at(i)];
            if (fee > f) f = fee;
        }
    }

    function _pairKey(address a, address b, uint24 fee) internal pure returns (bytes32) {
        (address x, address y) = a < b ? (a, b) : (b, a);
        return keccak256(abi.encode(x, y, fee));
    }

    function _emitBound() internal {
        (uint256 b,) = bound();
        emit BoundUpdated(b);
    }
}
