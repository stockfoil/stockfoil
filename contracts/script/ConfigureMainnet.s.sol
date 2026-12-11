// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {GuardrailController} from "../src/GuardrailController.sol";
import {AggregatorV3Interface} from "../src/interfaces/AggregatorV3Interface.sol";
import {UniswapV3Adapter, ISwapRouter02} from "../src/adapters/UniswapV3Adapter.sol";

/// After Deploy.s.sol on Robinhood Chain mainnet (chain 4663): deploys the Uniswap v3 adapter and lists every basket
/// asset that has both a Chainlink feed and a live USDG pool. Run with the OWNER key of the GuardrailController.
///   GUARD=0x.. forge script script/ConfigureMainnet.s.sol --rpc-url https://rpc.mainnet.chain.robinhood.com --private-key ... --broadcast
/// Addresses: docs.robinhood.com/chain/contracts (tokens), Chainlink feed directory (feeds), Uniswap v3 deployments (router).
/// Plus SPY and QQQ (index funds, 25%) and AMD and MU (15%). Not listed: AVGO (no Chainlink feed), JPM (no feed or pool),
/// BRK.B (not tokenized), and names whose pools quote worse than 0.5% for 1,000 USDG (ASML, TSM, DELL, ...).
contract ConfigureMainnet is Script {
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant ROUTER = 0xCaf681a66D020601342297493863E78C959E5cb2; // SwapRouter02

    struct Asset { string sym; address token; address feed; uint16 capBps; uint24 fee; }

    function assets() public pure returns (Asset[12] memory a) {
        a[0] = Asset("NVDA", 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC, 0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15, 1500, 500);
        a[1] = Asset("MSFT", 0xe93237C50D904957Cf27E7B1133b510C669c2e74, 0x45C3C877C15E6BA2EBB19eA114Ea508d14C1Af2E, 1500, 3000);
        a[2] = Asset("AAPL", 0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9, 0x6B22A786bAa607d76728168703a39Ea9C99f2cD0, 1500, 500);
        a[3] = Asset("AMZN", 0x12f190a9F9d7D37a250758b26824B97CE941bF54, 0xD5a1508ceD74c084eBf3cBe853e2C968fB2a651C, 1500, 3000);
        a[4] = Asset("GOOGL", 0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3, 0xF6f373a037c30F0e5010d854385cA89185AE638b, 1500, 500);
        a[5] = Asset("META", 0xc0D6457C16Cc70d6790Dd43521C899C87ce02f35, 0x7C38C00C30BEe9378381E7B6135d7283356D71b1, 1500, 500);
        a[6] = Asset("TSLA", 0x322F0929c4625eD5bAd873c95208D54E1c003b2d, 0x4A1166a659A55625345e9515b32adECea5547C38, 1500, 3000);
        a[7] = Asset("SGOV", 0x92FD66527192E3e61d4DDd13322Aa222DE86F9B5, 0xa0DF4ee0fFf975306345875E3548Fcc519577A11, 2500, 500); // T-bill sleeve
        a[8] = Asset("SPY", 0x117cc2133c37B721F49dE2A7a74833232B3B4C0C, 0x319724394D3A0e3669269846abE664Cd621f9f6A, 2500, 500); // S&P 500 ETF
        a[9] = Asset("QQQ", 0xD5f3879160bc7c32ebb4dC785F8a4F505888de68, 0x80901d846d5D7B030F26B480776EE3b29374C2ae, 2500, 500); // Nasdaq-100 ETF
        a[10] = Asset("AMD", 0x86923f96303D656E4aa86D9d42D1e57ad2023fdC, 0x943A29E7ae51A4798823ca9eEd2ed533B2A22C72, 1500, 3000);
        a[11] = Asset("MU", 0xfF080c8ce2E5feadaCa0Da81314Ae59D232d4afD, 0x425EEFdCf05ed6526C3cE61Af99429A228a6d596, 1500, 3000);
    }

    function run() external {
        require(block.chainid == 4663, "Robinhood Chain mainnet only");
        GuardrailController guard = GuardrailController(vm.envAddress("GUARD"));
        vm.startBroadcast();
        UniswapV3Adapter dex = new UniswapV3Adapter(ISwapRouter02(ROUTER), msg.sender);
        Asset[12] memory a = assets();
        for (uint256 i; i < a.length; ++i) {
            guard.listAsset(a[i].token, AggregatorV3Interface(a[i].feed), a[i].capBps, 5 days);
            dex.setPoolFee(USDG, a[i].token, a[i].fee);
            console2.log(a[i].sym, a[i].token);
        }
        guard.setAdapter(address(dex), true);
        guard.setFreshAge(a[7].token, 26 hours); // SGOV prints once a day
        vm.stopBroadcast();
        console2.log("UniswapV3Adapter", address(dex));
    }
}
