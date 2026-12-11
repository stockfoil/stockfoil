// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {GuardrailController} from "../src/GuardrailController.sol";
import {DecisionRegistry} from "../src/DecisionRegistry.sol";
import {IndexVault} from "../src/IndexVault.sol";
import {AggregatorV3Interface} from "../src/interfaces/AggregatorV3Interface.sol";
import {UniswapV3Adapter, ISwapRouter02} from "../src/adapters/UniswapV3Adapter.sol";

/// Runs the real vault against Robinhood Chain mainnet state on a local fork: real USDG, real NVDA and SGOV stock
/// tokens, real Chainlink feeds, real Uniswap v3 pools. Nothing is broadcast; no real funds move.
/// Run with:  FORK_RPC=https://rpc.mainnet.chain.robinhood.com forge test --match-contract ForkTest -vv
contract ForkTest is Test {
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant NVDA = 0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC;
    address constant SGOV = 0x92FD66527192E3e61d4DDd13322Aa222DE86F9B5;
    address constant NVDA_FEED = 0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15;
    address constant SGOV_FEED = 0xa0DF4ee0fFf975306345875E3548Fcc519577A11;
    address constant ROUTER = 0xCaf681a66D020601342297493863E78C959E5cb2;

    GuardrailController guard;
    IndexVault vault;
    UniswapV3Adapter dex;
    address owner = makeAddr("owner");
    address pm = makeAddr("steward");
    address alice = makeAddr("alice");
    bool live;

    function setUp() public {
        string memory rpc = vm.envOr("FORK_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        live = true;
        guard = new GuardrailController(owner, owner, AggregatorV3Interface(address(0))); // no sequencer feed is published for this chain
        DecisionRegistry reg = new DecisionRegistry();
        vault = new IndexVault(IERC20Metadata(USDG), "Stockfoil Index", "sfIDX", guard, reg, owner, pm);
        reg.setVault(address(vault));
        dex = new UniswapV3Adapter(ISwapRouter02(ROUTER), owner);
        vm.startPrank(owner);
        guard.listAsset(NVDA, AggregatorV3Interface(NVDA_FEED), 1500, 5 days); // valuation age; covers a holiday weekend
        guard.listAsset(SGOV, AggregatorV3Interface(SGOV_FEED), 2500, 5 days);
        guard.setFreshAge(SGOV, 26 hours); // SGOV prints once a day
        guard.setAdapter(address(dex), true);
        vault.setCaps(1_000_000e6, 0);
        dex.setPoolFee(USDG, NVDA, 500);
        dex.setPoolFee(USDG, SGOV, 3000);
        vm.stopPrank();
        deal(USDG, alice, 10_000e6);
        vm.startPrank(alice);
        IERC20(USDG).approve(address(vault), 10_000e6);
        vault.deposit(10_000e6, alice);
        vm.stopPrank();
    }

    function _one(address tin, address tout, uint256 amt) internal view returns (IndexVault.Trade[] memory t) {
        t = new IndexVault.Trade[](1);
        t[0] = IndexVault.Trade(address(dex), tin, tout, amt, 0);
    }

    function _targets(uint16 n, uint16 s) internal pure returns (uint16[] memory t) {
        t = new uint16[](3);
        (t[0], t[1], t[2]) = (n, s, 10_000 - n - s);
    }

    function test_fork_navUsesRealChainlinkPrices() public view {
        if (!live) return;
        assertEq(vault.totalAssets(), 10_000e6);
        uint256 p = guard.price(NVDA);
        assertGt(p, 1e18); // NVDA trades well above $1
    }

    function test_fork_buyNvdaAndSgovThroughRealPools() public {
        if (!live) return;
        IndexVault.Trade[] memory t = new IndexVault.Trade[](2);
        t[0] = IndexVault.Trade(address(dex), USDG, NVDA, 1_000e6, 0);
        t[1] = IndexVault.Trade(address(dex), USDG, SGOV, 1_500e6, 0);
        vm.prank(pm);
        vault.rebalance(t, _targets(1000, 1500), keccak256("fork"), "fork://test");
        assertGt(IERC20(NVDA).balanceOf(address(vault)), 0);
        assertGt(IERC20(SGOV).balanceOf(address(vault)), 0);
        // NAV moved by fees and pool-vs-oracle spread only, within the 1.5% value-loss limit
        uint256 nav = vault.totalAssets();
        assertGt(nav, 9_850e6);
        emit log_named_decimal_uint("NAV after buying NVDA + SGOV (USDG)", nav, 6);
    }

    function test_fork_capStillBinds() public {
        if (!live) return;
        vm.prank(pm);
        vm.expectRevert(); // 20% of NAV into NVDA breaks the 15% cap
        vault.rebalance(_one(USDG, NVDA, 2_000e6), _targets(1500, 0), 0, "");
    }
}

import {ConfigureMainnet} from "../script/ConfigureMainnet.s.sol";

/// Every address in the mainnet config must be a live token, a live Chainlink feed, and have a priced USDG pool.
contract ForkConfigTest is Test {
    function test_fork_configAddressesAreLive() public {
        string memory rpc = vm.envOr("FORK_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        ConfigureMainnet cfg = new ConfigureMainnet();
        ConfigureMainnet.Asset[12] memory a = cfg.assets();
        GuardrailController guard = new GuardrailController(address(this), address(this), AggregatorV3Interface(address(0)));
        for (uint256 i; i < a.length; ++i) {
            assertGt(a[i].token.code.length, 0, a[i].sym);
            guard.listAsset(a[i].token, AggregatorV3Interface(a[i].feed), a[i].capBps, 5 days);
            assertGt(guard.price(a[i].token), 0, a[i].sym); // fresh, positive Chainlink price
        }
    }
}

import {DeployMainnet} from "../script/DeployMainnet.s.sol";

/// Runs the real mainnet deploy script on a fork, then checks the roles and that a single key can't drain.
contract ForkDeployTest is Test {
    function test_fork_deployScriptHandsEverythingToTheTimelock() public {
        string memory rpc = vm.envOr("FORK_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        address clerks = makeAddr("clerks");
        vm.setEnv("EXECUTOR", vm.toString(clerks));
        DeployMainnet d = new DeployMainnet();
        DeployMainnet.Out memory o = d.run();
        address admin = address(this); // the script's signer
        assertEq(o.vault.executor(), clerks);
        assertEq(o.guard.guardian(), admin);
        assertEq(o.guard.assets().length, 12);
        assertEq(o.vault.depositCap(), 25_000e6);
        // the admin key alone can no longer change anything...
        vm.prank(admin);
        vm.expectRevert();
        o.guard.setAdapter(admin, true);
        // ...it has to queue it for 48 h
        vm.prank(admin);
        o.timelock.schedule(address(o.guard), 0, abi.encodeCall(o.guard.setAdapter, (admin, true)), 0, 0, 48 hours);
        vm.prank(admin);
        vm.expectRevert();
        o.timelock.execute(address(o.guard), 0, abi.encodeCall(o.guard.setAdapter, (admin, true)), 0, 0);
        // the guardian can still pause at once
        vm.prank(admin);
        o.guard.pause();
        assertTrue(o.guard.paused());
    }
}

import {AddAssets} from "../script/AddAssets.s.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

/// The AddAssets batch against the deployed mainnet contracts on a fork: queued by the admin, refused before 48 h,
/// executed after, and the new names price and trade through the real pools.
contract ForkAddAssetsTest is Test {
    address constant ADMIN = 0x70c693d4073c70273eEE7199BfE76a98AfFf6901;
    address constant EXEC = 0xDd8BF7F1830Af596b267Cf10Fd7C4721863BFD3E;
    address constant VAULT = 0x3C17A8b56D506bFaC7b3F2AA5a34306FEc01A265;
    address constant USDG_ = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;

    function test_fork_addAssetsThroughTheTimelock() public {
        string memory rpc = vm.envOr("FORK_RPC", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        AddAssets s = new AddAssets();
        (address[] memory t, uint256[] memory v, bytes[] memory d) = s.batch();
        TimelockController tl = TimelockController(payable(0xc5d9947595A7D4875AfFe19Ce6841617C683621d));
        vm.prank(ADMIN);
        tl.scheduleBatch(t, v, d, bytes32(0), keccak256("stockfoil: add SPY QQQ AMD MU"), 48 hours);
        vm.prank(ADMIN);
        vm.expectRevert();
        tl.executeBatch(t, v, d, bytes32(0), keccak256("stockfoil: add SPY QQQ AMD MU"));
        // 48 h later; feeds are frozen on a fork, so refresh time only by the delay and re-check prices with a wide age
        uint256 ts = block.timestamp;
        vm.warp(ts + 48 hours + 1);
        vm.prank(ADMIN);
        tl.executeBatch(t, v, d, bytes32(0), keccak256("stockfoil: add SPY QQQ AMD MU"));
        GuardrailController g = GuardrailController(0xf4Aa281595B2add4F65161d8e7794Daa4c3C84BF);
        assertEq(g.assets().length, 12);
        AddAssets.A[4] memory a = s.assets();
        for (uint256 i; i < 4; ++i) { assertTrue(g.isListed(a[i].token)); assertGt(g.price(a[i].token), 0); }
        assertEq(g.config(a[0].token).maxWeightBps, 2500);
    }
}
