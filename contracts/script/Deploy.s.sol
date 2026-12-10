// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {GuardrailController} from "../src/GuardrailController.sol";
import {DecisionRegistry} from "../src/DecisionRegistry.sol";
import {IndexVault} from "../src/IndexVault.sol";
import {AggregatorV3Interface} from "../src/interfaces/AggregatorV3Interface.sol";
import {MockERC20, DemoFeed, MockAdapter} from "../test/mocks/Mocks.sol";

/// Deploys GuardrailController, DecisionRegistry and IndexVault, and wires them.
///
/// Real network (needs every address to exist on that chain):
///   BASE_TOKEN=0x..(USDG)  SEQUENCER_FEED=0x..|0x0  OWNER=0x..  GUARDIAN=0x..  EXECUTOR=0x..
///   forge script script/Deploy.s.sol --rpc-url $RPC --private-key $(cat ~/.stockfoil-testnet/deployer.key) --broadcast
///   then list assets and adapters with the owner key:  cast send $GUARD "listAsset(address,address,uint16,uint32)" ...
///
/// Demo (testnet without stock tokens): DEMO=true also deploys a labelled mock USDG, three mock stock tokens
/// with mock price feeds and a mock DEX adapter, lists them, and seeds the vault with a deposit. These are test
/// tokens with no value; they only exercise the real vault and limits on a real chain.
contract Deploy is Script {
    function run() external {
        bool demo = vm.envOr("DEMO", false);
        address sender = msg.sender;
        address owner = vm.envOr("OWNER", sender);
        address guardian = vm.envOr("GUARDIAN", sender);
        address executor = vm.envOr("EXECUTOR", sender);
        address sequencer = vm.envOr("SEQUENCER_FEED", address(0));

        vm.startBroadcast();
        address base = demo ? address(new MockERC20("Stockfoil demo USDG (no value)", "dUSDG", 6)) : vm.envAddress("BASE_TOKEN");
        // in demo mode the deployer is owner, so it can list the mock assets below
        GuardrailController guard = new GuardrailController(demo ? sender : owner, guardian, AggregatorV3Interface(sequencer));
        DecisionRegistry registry = new DecisionRegistry();
        IndexVault vault = new IndexVault(IERC20Metadata(base), "Stockfoil Index", "sfIDX", guard, registry, demo ? sender : owner, executor);
        registry.setVault(address(vault));

        if (demo) {
            MockAdapter dex = new MockAdapter();
            dex.setPrice(base, 1e18);
            string[3] memory syms = ["dNVDA", "dMSFT", "dBILL"];
            int256[3] memory px = [int256(132e8), int256(410e8), int256(100e8)];
            uint16[3] memory caps = [uint16(1500), uint16(1500), uint16(2500)];
            for (uint256 i; i < 3; ++i) {
                MockERC20 t = new MockERC20(string.concat("Stockfoil demo ", syms[i], " (no value)"), syms[i], 18);
                DemoFeed f = new DemoFeed(8, px[i]);
                guard.listAsset(address(t), f, caps[i], 3 days);
                dex.setPrice(address(t), uint256(px[i]) * 1e10);
                console2.log(syms[i], address(t), address(f));
            }
            guard.setAdapter(address(dex), true);
            vault.setCaps(1_000_000e6, 0); // demo tokens have no value: no launch cap
            MockERC20(base).mint(sender, 100_000e6);
            MockERC20(base).approve(address(vault), 100_000e6);
            vault.deposit(100_000e6, sender);
            if (owner != sender) { guard.transferOwnership(owner); vault.transferOwnership(owner); }
            console2.log("MockAdapter", address(dex));
        }
        vm.stopBroadcast();

        console2.log("BaseToken", base);
        console2.log("GuardrailController", address(guard));
        console2.log("DecisionRegistry", address(registry));
        console2.log("IndexVault", address(vault));
    }
}
