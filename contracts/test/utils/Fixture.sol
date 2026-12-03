// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {TestToken} from "../../src/tokens/TestToken.sol";
import {Config} from "../../src/Config.sol";
import {FleetCap} from "../../src/FleetCap.sol";
import {IConfig} from "../../src/interfaces/IConfig.sol";
import {MockFactory, MockPool} from "./Mocks.sol";

/// @notice Config + FleetCap wired to mock Uniswap contracts, with the CLAUDE.md testnet defaults.
abstract contract Fixture is Test {
    address internal owner = makeAddr("owner"); // stands in for the treasury Bloxchain account
    address internal guardian = makeAddr("guardian");
    address internal risk = makeAddr("risk");
    address internal treasury = makeAddr("treasury");
    address internal router = makeAddr("router");
    address internal alpha = makeAddr("alphaAccount");
    address internal gamma = makeAddr("gammaAccount");
    address internal attacker = makeAddr("attacker");
    address internal delta = makeAddr("deltaAccount");

    TestToken internal usdc;
    TestToken internal weth;
    MockFactory internal factory;
    MockPool internal pool;
    Config internal config;
    FleetCap internal cap;

    uint256 internal constant C_FLEET = 10_000e6;
    uint256 internal constant T1 = 500e6;
    uint256 internal constant T2 = 2_000e6;
    uint256 internal constant S_MAX = 100; // 1%
    uint32 internal constant TWAP = 30 minutes;
    uint256 internal constant HOLD = 1 hours;

    function setUp() public virtual {
        usdc = new TestToken("Kavach USD Coin", "kUSDC", 6, address(this));
        weth = new TestToken("Kavach Wrapped Ether", "kWETH", 18, address(this));
        factory = new MockFactory();
        pool = new MockPool();
        factory.setPool(address(usdc), address(weth), 3000, address(pool));
        _beforeConfig();
        config = new Config(address(usdc), address(factory), _defaults());
        cap = new FleetCap(IConfig(address(config)));
    }

    /// @dev Hook for fixtures that must know addresses (e.g. the router's CREATE2 address) before Config exists.
    function _beforeConfig() internal virtual {}

    function _defaults() internal view virtual returns (Config.InitParams memory p) {
        p.owner = owner;
        p.guardian = guardian;
        p.risk = risk;
        p.treasury = treasury;
        p.router = router;
        p.cFleet = C_FLEET;
        p.t1 = T1;
        p.t2 = T2;
        p.sMaxBps = S_MAX;
        p.twapWindow = TWAP;
        p.holdPeriod = HOLD;
        p.traders = new address[](2);
        p.traders[0] = alpha;
        p.traders[1] = gamma;
        p.slots = new address[](1);
        p.slots[0] = delta;
        p.pairTokenA = new address[](1);
        p.pairTokenB = new address[](1);
        p.pairFee = new uint24[](1);
        p.pairTokenA[0] = address(usdc);
        p.pairTokenB[0] = address(weth);
        p.pairFee[0] = 3000;
        p.capTokens = new address[](2);
        p.caps = new uint256[](2);
        p.capTokens[0] = address(weth);
        p.caps[0] = 5e18;
        p.capTokens[1] = address(usdc);
        p.caps[1] = 20_000e6;
    }

    /// @dev queue as owner, wait DELAY, execute.
    function _changeNow(bytes32 key, bytes memory data) internal returns (uint256 id) {
        vm.prank(owner);
        id = config.queueChange(key, data);
        vm.warp(block.timestamp + config.DELAY());
        config.executeChange(id);
    }
}
