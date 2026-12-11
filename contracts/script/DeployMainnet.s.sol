// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {GuardrailController} from "../src/GuardrailController.sol";
import {DecisionRegistry} from "../src/DecisionRegistry.sol";
import {IndexVault} from "../src/IndexVault.sol";
import {AggregatorV3Interface} from "../src/interfaces/AggregatorV3Interface.sol";
import {UniswapV3Adapter, ISwapRouter02} from "../src/adapters/UniswapV3Adapter.sol";
import {ConfigureMainnet} from "./ConfigureMainnet.s.sol";

/// One-shot Robinhood Chain mainnet deployment.
///
/// Roles when the script ends:
///   - owner of the controller, the vault and the adapter: a TimelockController with a 48 h delay. Every admin
///     change (list an asset, allow an adapter, change a limit or cap, swap the executor) is queued on chain and
///     can only run 48 h later, so depositors can see it coming and leave.
///   - proposer/executor of the timelock: the signer (ideally a Safe or hardware wallet).
///   - guardian (can only pause, halt cash exits): GUARDIAN, defaults to the signer.
///   - executor (the clerks' hot key, can only rebalance inside the limits): EXECUTOR, required, must differ.
///
/// Sign from your own wallet, never paste a key into a file:
///   EXECUTOR=0x.. forge script script/DeployMainnet.s.sol --rpc-url https://rpc.mainnet.chain.robinhood.com \
///     --sender <your admin address> --interactive --broadcast --slow     (or --ledger / --account <keystore>)
contract DeployMainnet is Script {
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant ROUTER = 0xCaf681a66D020601342297493863E78C959E5cb2;
    uint256 constant DELAY = 48 hours;

    struct Out { TimelockController timelock; GuardrailController guard; DecisionRegistry registry; IndexVault vault; UniswapV3Adapter dex; }

    function run() external returns (Out memory o) {
        require(block.chainid == 4663, "Robinhood Chain mainnet only");
        address me = msg.sender;
        require(me != 0x1804c8AB1F12E6bbf3894d4083f33e07309d1f38, "pass --sender <your admin address>");
        address executor = vm.envAddress("EXECUTOR");
        address guardian = vm.envOr("GUARDIAN", me);
        require(executor != me && executor != address(0), "EXECUTOR must be a separate key");
        ConfigureMainnet.Asset[12] memory a = new ConfigureMainnet().assets();

        vm.startBroadcast(me);
        // the timelock starts with no delay so this script can hand it ownership, then locks itself to 48 h
        address[] memory roles = new address[](1);
        roles[0] = me;
        o.timelock = new TimelockController(0, roles, roles, address(0));

        o.guard = new GuardrailController(me, guardian, AggregatorV3Interface(address(0))); // no sequencer feed is published for this chain
        o.registry = new DecisionRegistry();
        o.vault = new IndexVault(IERC20Metadata(USDG), "Stockfoil Index", "sfIDX", o.guard, o.registry, me, executor);
        o.registry.setVault(address(o.vault));
        o.dex = new UniswapV3Adapter(ISwapRouter02(ROUTER), me);
        for (uint256 i; i < a.length; ++i) {
            o.guard.listAsset(a[i].token, AggregatorV3Interface(a[i].feed), a[i].capBps, 5 days);
            o.dex.setPoolFee(USDG, a[i].token, a[i].fee);
        }
        o.guard.setAdapter(address(o.dex), true);
        o.guard.setFreshAge(a[7].token, 26 hours); // SGOV: its feed prints once a day and the fund barely moves
        require(keccak256(bytes(a[7].sym)) == keccak256("SGOV"), "SGOV slot");

        // hand everything to the timelock (Ownable2Step: transfer, then the timelock accepts)
        o.guard.transferOwnership(address(o.timelock));
        o.vault.transferOwnership(address(o.timelock));
        o.dex.transferOwnership(address(o.timelock));
        address[] memory targets = new address[](4);
        uint256[] memory values = new uint256[](4);
        bytes[] memory data = new bytes[](4);
        (targets[0], targets[1], targets[2], targets[3]) = (address(o.guard), address(o.vault), address(o.dex), address(o.timelock));
        bytes memory accept = abi.encodeWithSignature("acceptOwnership()");
        (data[0], data[1], data[2]) = (accept, accept, accept);
        data[3] = abi.encodeCall(TimelockController.updateDelay, (DELAY));
        o.timelock.scheduleBatch(targets, values, data, bytes32(0), bytes32("stockfoil-launch"), 0);
        o.timelock.executeBatch(targets, values, data, bytes32(0), bytes32("stockfoil-launch"));
        vm.stopBroadcast();

        require(o.guard.owner() == address(o.timelock) && o.vault.owner() == address(o.timelock), "ownership");
        require(o.dex.owner() == address(o.timelock) && o.timelock.getMinDelay() == DELAY, "timelock");
        console2.log("TimelockController (owner, 48h)", address(o.timelock));
        console2.log("GuardrailController", address(o.guard));
        console2.log("DecisionRegistry", address(o.registry));
        console2.log("IndexVault", address(o.vault));
        console2.log("UniswapV3Adapter", address(o.dex));
        console2.log("Executor (clerks)", executor);
        console2.log("Guardian", guardian);
    }
}
