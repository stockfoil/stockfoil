// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {GuardrailController} from "../src/GuardrailController.sol";
import {AggregatorV3Interface} from "../src/interfaces/AggregatorV3Interface.sol";
import {UniswapV3Adapter} from "../src/adapters/UniswapV3Adapter.sol";

/// Adds SPY and QQQ (index funds, cap 25%) and AMD and MU (stocks, cap 15%) to the mainnet vault, through the 48 h
/// timelock. Run twice with the admin (timelock proposer) key:
///   ACTION=schedule forge script script/AddAssets.s.sol --rpc-url https://rpc.mainnet.chain.robinhood.com --sender <admin> --private-key ... --broadcast
///   (48 hours later)
///   ACTION=execute  forge script ... same flags
/// Addresses: Robinhood asset registry (tokens), Chainlink directory (feeds); each pool quoted within 0.5% for $1,000.
contract AddAssets is Script {
    TimelockController constant TL = TimelockController(payable(0xc5d9947595A7D4875AfFe19Ce6841617C683621d));
    address constant GUARD = 0xf4Aa281595B2add4F65161d8e7794Daa4c3C84BF;
    address constant DEX = 0x2C9FC69084fd2eE204B2F86251350ba49A6C6794;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    bytes32 constant SALT = keccak256("stockfoil: add SPY QQQ AMD MU");

    struct A { string sym; address token; address feed; uint16 cap; uint24 fee; }

    function assets() public pure returns (A[4] memory a) {
        a[0] = A("SPY", 0x117cc2133c37B721F49dE2A7a74833232B3B4C0C, 0x319724394D3A0e3669269846abE664Cd621f9f6A, 2500, 500);
        a[1] = A("QQQ", 0xD5f3879160bc7c32ebb4dC785F8a4F505888de68, 0x80901d846d5D7B030F26B480776EE3b29374C2ae, 2500, 500);
        a[2] = A("AMD", 0x86923f96303D656E4aa86D9d42D1e57ad2023fdC, 0x943A29E7ae51A4798823ca9eEd2ed533B2A22C72, 1500, 3000);
        a[3] = A("MU", 0xfF080c8ce2E5feadaCa0Da81314Ae59D232d4afD, 0x425EEFdCf05ed6526C3cE61Af99429A228a6d596, 1500, 3000);
    }

    function batch() public pure returns (address[] memory t, uint256[] memory v, bytes[] memory d) {
        A[4] memory a = assets();
        t = new address[](8); v = new uint256[](8); d = new bytes[](8);
        for (uint256 i; i < 4; ++i) {
            t[i] = GUARD;
            d[i] = abi.encodeCall(GuardrailController.listAsset, (a[i].token, AggregatorV3Interface(a[i].feed), a[i].cap, 5 days));
            t[4 + i] = DEX;
            d[4 + i] = abi.encodeCall(UniswapV3Adapter.setPoolFee, (USDG, a[i].token, a[i].fee));
        }
    }

    function run() external {
        require(block.chainid == 4663, "Robinhood Chain mainnet only");
        (address[] memory t, uint256[] memory v, bytes[] memory d) = batch();
        bytes32 id = TL.hashOperationBatch(t, v, d, bytes32(0), SALT);
        string memory action = vm.envOr("ACTION", string("schedule"));
        vm.startBroadcast();
        if (keccak256(bytes(action)) == keccak256("execute")) {
            TL.executeBatch(t, v, d, bytes32(0), SALT);
            console2.log("executed; SPY, QQQ, AMD, MU are listed");
        } else {
            TL.scheduleBatch(t, v, d, bytes32(0), SALT, TL.getMinDelay());
            console2.log("scheduled; runnable after (unix):", block.timestamp + TL.getMinDelay());
        }
        vm.stopBroadcast();
        console2.logBytes32(id);
    }
}
