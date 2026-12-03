// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {Config} from "../src/Config.sol";
import {FleetCap} from "../src/FleetCap.sol";
import {KavachRouter} from "../src/KavachRouter.sol";
import {IConfig} from "../src/interfaces/IConfig.sol";
import {IFleetCap} from "../src/interfaces/IFleetCap.sol";

/// @title DeployCore
/// @notice Deploys Config, FleetCap and KavachRouter on Sepolia.
///         KavachRouter goes through the standard CREATE2 deployer with a fixed salt, and its constructor args
///         (SwapRouter02, deployer EOA) do not depend on any nonce, so its address is known before Config exists.
///         Order: predict router -> Config(router = predicted) -> FleetCap(Config) -> CREATE2 router -> initialize.
/// @dev Inputs: config/sepolia.json, deployments/11155111-tokens-pool.json, deployments/11155111-accounts.json
///      (written by the Bloxchain setup script). Run:
///      forge script script/DeployCore.s.sol --rpc-url sepolia --account owner --sender <owner> --broadcast --verify
///      KAVACH_DEPLOYMENTS_DIR (default "deployments") lets a local Anvil dry run read and write deployments/local/
///      instead of the real Sepolia files.
contract DeployCore is Script {
    error WrongChain(uint256 chainId);
    error Create2Failed();
    error AddressMismatch(address predicted, address deployed);

    struct Accounts {
        address treasury; // treasury Bloxchain account: Config owner and recall destination
        address alpha;
        address gamma;
        address delta; // pre-provisioned agent slot (inactive, unfunded)
        address guardian;
        address risk;
    }

    struct Core {
        address config;
        address fleetCap;
        address router;
    }

    /// @notice Entry point used by `forge script`.
    function run() external returns (Core memory c) {
        string memory cfg = vm.readFile(string.concat(vm.projectRoot(), "/config/sepolia.json"));
        if (block.chainid != vm.parseJsonUint(cfg, ".chainId")) revert WrongChain(block.chainid);
        string memory dir =
            string.concat(vm.projectRoot(), "/", vm.envOr("KAVACH_DEPLOYMENTS_DIR", string("deployments")));
        string memory tp = vm.readFile(string.concat(dir, "/11155111-tokens-pool.json"));
        string memory ac = vm.readFile(string.concat(dir, "/11155111-accounts.json"));

        Accounts memory a = Accounts({
            treasury: vm.parseJsonAddress(ac, ".treasury"),
            alpha: vm.parseJsonAddress(ac, ".alpha"),
            gamma: vm.parseJsonAddress(ac, ".gamma"),
            delta: vm.parseJsonAddress(ac, ".delta"),
            guardian: vm.parseJsonAddress(ac, ".guardian"),
            risk: vm.parseJsonAddress(ac, ".risk")
        });

        console2.log("deployer      ", msg.sender);
        console2.log("gas price wei ", tx.gasprice);
        vm.startBroadcast(msg.sender);
        c = deploy(cfg, vm.parseJsonAddress(tp, ".kUSDC"), vm.parseJsonAddress(tp, ".kWETH"), a, msg.sender);
        vm.stopBroadcast();

        console2.log("Config        ", c.config);
        console2.log("FleetCap      ", c.fleetCap);
        console2.log("KavachRouter  ", c.router);
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)) _write(c, dir);
    }

    /// @notice CREATE2 address of KavachRouter for a deployer EOA. Depends on no nonce.
    /// @param cfg Contents of config/sepolia.json
    /// @param deployer EOA that will call KavachRouter.initialize
    function predictRouter(string memory cfg, address deployer) public pure returns (address) {
        return vm.computeCreate2Address(
            _salt(cfg), keccak256(_routerInitCode(cfg, deployer)), vm.parseJsonAddress(cfg, ".kavach.create2Deployer")
        );
    }

    /// @notice Deploys and wires the core. Public so fork tests can call it with stand-in accounts.
    function deploy(string memory cfg, address kUsdc, address kWeth, Accounts memory a, address deployer)
        public
        returns (Core memory c)
    {
        c.router = predictRouter(cfg, deployer);
        Config config =
            new Config(kUsdc, vm.parseJsonAddress(cfg, ".uniswap.factory"), _params(cfg, kUsdc, kWeth, a, c.router));
        FleetCap fleetCap = new FleetCap(IConfig(address(config)));

        (bool ok, bytes memory ret) = vm.parseJsonAddress(cfg, ".kavach.create2Deployer")
            .call(abi.encodePacked(_salt(cfg), _routerInitCode(cfg, deployer)));
        if (!ok || ret.length != 20) revert Create2Failed();
        address deployed = address(bytes20(ret));
        if (deployed != c.router) revert AddressMismatch(c.router, deployed);

        KavachRouter(deployed).initialize(IConfig(address(config)), IFleetCap(address(fleetCap)));
        c.config = address(config);
        c.fleetCap = address(fleetCap);
    }

    function _params(string memory cfg, address kUsdc, address kWeth, Accounts memory a, address router)
        internal
        pure
        returns (Config.InitParams memory p)
    {
        p.owner = a.treasury;
        p.guardian = a.guardian;
        p.risk = a.risk;
        p.treasury = a.treasury;
        p.router = router;
        p.cFleet = vm.parseJsonUint(cfg, ".kavach.cFleetKUsdc") * 1e6;
        p.t1 = vm.parseJsonUint(cfg, ".kavach.t1KUsdc") * 1e6;
        p.t2 = vm.parseJsonUint(cfg, ".kavach.t2KUsdc") * 1e6;
        p.sMaxBps = vm.parseJsonUint(cfg, ".kavach.sMaxBps");
        p.twapWindow = uint32(vm.parseJsonUint(cfg, ".kavach.twapWindowSec"));
        p.holdPeriod = vm.parseJsonUint(cfg, ".kavach.holdPeriodSec");
        p.traders = new address[](2);
        p.traders[0] = a.alpha;
        p.traders[1] = a.gamma;
        p.slots = new address[](1);
        p.slots[0] = a.delta;
        p.pairTokenA = new address[](1);
        p.pairTokenB = new address[](1);
        p.pairFee = new uint24[](1);
        p.pairTokenA[0] = kUsdc;
        p.pairTokenB[0] = kWeth;
        p.pairFee[0] = uint24(vm.parseJsonUint(cfg, ".pool.fee"));
        p.capTokens = new address[](2);
        p.caps = new uint256[](2);
        p.capTokens[0] = kWeth;
        p.caps[0] = vm.parseJsonUint(cfg, ".kavach.positionCapKWeth") * 1e18;
        p.capTokens[1] = kUsdc;
        p.caps[1] = vm.parseJsonUint(cfg, ".kavach.positionCapKUsdc") * 1e6;
    }

    function _salt(string memory cfg) internal pure returns (bytes32) {
        return keccak256(bytes(vm.parseJsonString(cfg, ".kavach.routerSalt")));
    }

    function _routerInitCode(string memory cfg, address deployer) internal pure returns (bytes memory) {
        return abi.encodePacked(
            type(KavachRouter).creationCode, abi.encode(vm.parseJsonAddress(cfg, ".uniswap.swapRouter02"), deployer)
        );
    }

    function _write(Core memory c, string memory dir) internal {
        string memory k = "core";
        vm.serializeAddress(k, "config", c.config);
        vm.serializeAddress(k, "fleetCap", c.fleetCap);
        string memory out = vm.serializeAddress(k, "router", c.router);
        vm.writeJson(out, string.concat(dir, "/11155111-core.json"));
    }
}
