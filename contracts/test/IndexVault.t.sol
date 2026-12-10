// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {GuardrailController} from "../src/GuardrailController.sol";
import {DecisionRegistry} from "../src/DecisionRegistry.sol";
import {IndexVault} from "../src/IndexVault.sol";
import {AggregatorV3Interface} from "../src/interfaces/AggregatorV3Interface.sol";
import {MockERC20, MockFeed, MockAdapter} from "./mocks/Mocks.sol";

contract IndexVaultTest is Test {
    address owner = makeAddr("owner");
    address guardian = makeAddr("guardian");
    address pm = makeAddr("pmAgent");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    MockERC20 usdg;
    MockERC20 nvda;
    MockERC20 aapl;
    MockERC20 bill; // tokenized T-bill
    MockFeed fN;
    MockFeed fA;
    MockFeed fB;
    MockFeed seq;
    MockAdapter dex;
    GuardrailController guard;
    DecisionRegistry reg;
    IndexVault vault;

    uint256 constant M = 1e6; // 1 USDG

    function setUp() public {
        vm.warp(1_800_000_000);
        usdg = new MockERC20("USDG", "USDG", 6);
        nvda = new MockERC20("NVDA token", "NVDA", 18);
        aapl = new MockERC20("AAPL token", "AAPL", 18);
        bill = new MockERC20("T-bill token", "BILL", 18);
        fN = new MockFeed(8, 100e8);
        fA = new MockFeed(8, 200e8);
        fB = new MockFeed(8, 100e8);
        seq = new MockFeed(0, 0);
        seq.setRaw(0, block.timestamp - 2 days, block.timestamp);

        guard = new GuardrailController(owner, guardian, AggregatorV3Interface(address(seq)));
        reg = new DecisionRegistry();
        vault = new IndexVault(IERC20Metadata(address(usdg)), "Stockfoil Index", "sfIDX", guard, reg, owner, pm);
        reg.setVault(address(vault));

        dex = new MockAdapter();
        dex.setPrice(address(usdg), 1e18);
        dex.setPrice(address(nvda), 100e18);
        dex.setPrice(address(aapl), 200e18);
        dex.setPrice(address(bill), 100e18);

        vm.startPrank(owner);
        guard.listAsset(address(nvda), fN, 1500, 1 days);
        guard.listAsset(address(aapl), fA, 1500, 1 days);
        guard.listAsset(address(bill), fB, 2500, 3 days);
        guard.setAdapter(address(dex), true);
        vault.setCaps(type(uint256).max, 0);
        guard.setSafety(26 hours, 1_000, 0, 0); // limit tests below use exact amounts: no fees here (see AuditFixes)
        guard.setLimits(500, 100, 150, 200);
        vm.stopPrank();

        _deposit(alice, 1_000_000 * M);
    }

    // ---------------------------------------------------------------- helpers

    function _deposit(address who, uint256 amt) internal returns (uint256 shares) {
        usdg.mint(who, amt);
        vm.startPrank(who);
        usdg.approve(address(vault), amt);
        shares = vault.deposit(amt, who);
        vm.stopPrank();
    }

    function _targets(uint16 n, uint16 a, uint16 b) internal pure returns (uint16[] memory t) {
        t = new uint16[](4);
        t[0] = n;
        t[1] = a;
        t[2] = b;
        t[3] = 10_000 - n - a - b;
    }

    function _one(address tin, address tout, uint256 amt) internal view returns (IndexVault.Trade[] memory t) {
        t = new IndexVault.Trade[](1);
        t[0] = IndexVault.Trade(address(dex), tin, tout, amt, 0);
    }

    function _reb(IndexVault.Trade[] memory t) internal returns (uint256) {
        vm.prank(pm);
        return vault.rebalance(t, _targets(1400, 1400, 2000), keccak256("rationale"), "ipfs://demo");
    }

    function _buildBasket() internal {
        IndexVault.Trade[] memory t = new IndexVault.Trade[](3);
        t[0] = IndexVault.Trade(address(dex), address(usdg), address(nvda), 140_000 * M, 0);
        t[1] = IndexVault.Trade(address(dex), address(usdg), address(aapl), 140_000 * M, 0);
        t[2] = IndexVault.Trade(address(dex), address(usdg), address(bill), 200_000 * M, 0);
        _reb(t);
    }

    // ---------------------------------------------------------------- happy paths

    function test_depositMintsSharesAtNav() public view {
        assertEq(vault.totalAssets(), 1_000_000 * M);
        assertEq(vault.navUsd(), 1_000_000e18);
        assertEq(vault.convertToAssets(vault.balanceOf(alice)), 1_000_000 * M);
    }

    function test_rebalanceBuildsBasketAndRecordsDecision() public {
        _buildBasket();
        assertEq(nvda.balanceOf(address(vault)), 1400e18);
        assertEq(aapl.balanceOf(address(vault)), 700e18);
        assertEq(bill.balanceOf(address(vault)), 2000e18);
        assertEq(vault.totalAssets(), 1_000_000 * M);
        assertEq(reg.count(), 1);
        DecisionRegistry.Decision memory d = reg.get(0);
        assertEq(d.rationaleHash, keccak256("rationale"));
        assertEq(d.turnoverBps, 0); // deploying cash is not turnover
        assertEq(vault.targetBps(address(nvda)), 1400);
    }

    function test_navFollowsOraclePrice() public {
        _buildBasket();
        fN.set(110e8); // NVDA +10% -> +14_000 USD
        assertEq(vault.totalAssets(), 1_014_000 * M);
    }

    function test_rotationToCashWithinDailyTurnover() public {
        _buildBasket();
        // sell 40k of NVDA into cash = 4% turnover, under the 5% limit
        _reb(_one(address(nvda), address(usdg), 400e18));
        assertEq(vault.turnoverUsedBps(), 400);
        // next 2% the same day breaks the 5% budget
        vm.prank(pm);
        vm.expectRevert(abi.encodeWithSelector(IndexVault.DailyTurnover.selector, 600, 500));
        vault.rebalance(_one(address(nvda), address(usdg), 200e18), _targets(800, 1400, 2000), 0, "");
        // a day later the budget resets
        vm.warp(block.timestamp + 1 days);
        fN.set(100e8); fA.set(200e8); fB.set(100e8);
        seq.setRaw(0, block.timestamp - 3 days, block.timestamp);
        vm.prank(pm);
        vault.rebalance(_one(address(nvda), address(usdg), 200e18), _targets(800, 1400, 2000), 0, "");
        assertEq(vault.turnoverUsedBps(), 200);
    }

    function test_withdrawLimitedToCashThenInKind() public {
        _buildBasket(); // 52% cash left
        assertEq(vault.maxWithdraw(alice), 520_000 * M);
        vm.startPrank(alice);
        vault.withdraw(500_000 * M, alice, alice);
        uint256 rest = vault.balanceOf(alice);
        vault.redeemInKind(rest, alice, alice);
        vm.stopPrank();
        assertEq(vault.totalSupply(), 0);
        assertApproxEqAbs(nvda.balanceOf(alice), 1400e18, 1e15);
        assertApproxEqAbs(usdg.balanceOf(alice), 1_000_000 * M - 140_000 * M - 140_000 * M - 200_000 * M, 2);
    }

    // ---------------------------------------------------------------- the agent cannot break limits

    function test_revert_notExecutor() public {
        vm.prank(alice);
        vm.expectRevert(IndexVault.NotExecutor.selector);
        vault.rebalance(_one(address(usdg), address(nvda), 1 * M), _targets(0, 0, 0), 0, "");
    }

    function test_revert_concentrationCap() public {
        vm.prank(pm);
        vm.expectRevert(abi.encodeWithSelector(IndexVault.ConcentrationCap.selector, address(nvda), 2000, 1500));
        vault.rebalance(_one(address(usdg), address(nvda), 200_000 * M), _targets(1500, 0, 0), 0, "");
    }

    function test_revert_targetsAboveCap() public {
        vm.prank(pm);
        vm.expectRevert(IndexVault.BadTargets.selector);
        vault.rebalance(_one(address(usdg), address(nvda), 1 * M), _targets(1600, 0, 0), 0, "");
    }

    function test_revert_slippageVsOracle() public {
        dex.setQuality(9_850); // venue returns 1.5% less than the oracle value; limit is 1%
        vm.prank(pm);
        vm.expectRevert(abi.encodeWithSelector(IndexVault.Slippage.selector, 1379e18, 1386e18));
        vault.rebalance(_one(address(usdg), address(nvda), 140_000 * M), _targets(1400, 0, 0), 0, "");
    }

    function test_revert_valueLossAcrossTrades() public {
        vm.prank(owner);
        guard.setLimits(500, 100, 10, 200); // NAV may drop at most 0.10% per rebalance
        dex.setQuality(9_910); // 0.9% per trade passes the slippage check
        vm.prank(pm);
        vm.expectRevert(abi.encodeWithSelector(IndexVault.ValueLoss.selector, 1_000_000e18, 998_740e18));
        vault.rebalance(_one(address(usdg), address(nvda), 140_000 * M), _targets(1400, 0, 0), 0, "");
    }

    function test_revert_cashBuffer() public {
        MockERC20 x = new MockERC20("X", "X", 18);
        vm.prank(owner);
        guard.listAsset(address(x), fB, 2500, 1 days); // a 4th listed asset, unused
        vm.prank(owner);
        guard.setLimits(500, 100, 150, 5_000); // keep 50% cash
        IndexVault.Trade[] memory t = new IndexVault.Trade[](3);
        t[0] = IndexVault.Trade(address(dex), address(usdg), address(nvda), 150_000 * M, 0);
        t[1] = IndexVault.Trade(address(dex), address(usdg), address(aapl), 150_000 * M, 0);
        t[2] = IndexVault.Trade(address(dex), address(usdg), address(bill), 250_000 * M, 0);
        uint16[] memory tg = new uint16[](5);
        (tg[0], tg[1], tg[2], tg[3], tg[4]) = (1500, 1500, 2000, 0, 5000);
        vm.prank(pm);
        vm.expectRevert(abi.encodeWithSelector(IndexVault.CashBuffer.selector, 4500, 5000));
        vault.rebalance(t, tg, 0, "");
    }

    function test_revert_adapterNotAllowed() public {
        MockAdapter rogue = new MockAdapter();
        IndexVault.Trade[] memory t = new IndexVault.Trade[](1);
        t[0] = IndexVault.Trade(address(rogue), address(usdg), address(nvda), 1 * M, 0);
        vm.prank(pm);
        vm.expectRevert(abi.encodeWithSelector(IndexVault.AdapterNotAllowed.selector, address(rogue)));
        vault.rebalance(t, _targets(0, 0, 0), 0, "");
    }

    function test_revert_unlistedTokenOut() public {
        MockERC20 meme = new MockERC20("MEME", "MEME", 18);
        vm.prank(pm);
        vm.expectRevert(abi.encodeWithSelector(IndexVault.UnknownToken.selector, address(meme)));
        vault.rebalance(_one(address(usdg), address(meme), 1 * M), _targets(0, 0, 0), 0, "");
    }

    function test_revert_delistedCannotBeBought_butCanBeSold() public {
        _buildBasket();
        vm.prank(owner);
        guard.updateAsset(address(aapl), 1500, 1 days, false);
        vm.prank(pm);
        vm.expectRevert(abi.encodeWithSelector(IndexVault.NotBuyable.selector, address(aapl)));
        vault.rebalance(_one(address(usdg), address(aapl), 1 * M), _targets(1400, 1400, 2000), 0, "");
        _reb(_one(address(aapl), address(usdg), 100e18)); // selling is allowed
    }

    function test_revert_reentrantDepositDuringTrade() public {
        dex.setReenter(address(vault), IERC20(address(usdg)));
        usdg.mint(address(dex), 1e6);
        vm.prank(pm);
        vm.expectRevert(IndexVault.Reentered.selector);
        vault.rebalance(_one(address(usdg), address(nvda), 10_000 * M), _targets(100, 0, 0), 0, "");
    }

    // ---------------------------------------------------------------- oracle + circuit breaker

    function test_staleOracleBlocksNavButNotInKindExit() public {
        _buildBasket();
        vm.warp(block.timestamp + 1 days + 1); // NVDA/AAPL feeds now stale
        vm.expectRevert(abi.encodeWithSelector(GuardrailController.StalePrice.selector, address(nvda)));
        vault.totalAssets();
        vm.prank(pm);
        vm.expectRevert(abi.encodeWithSelector(GuardrailController.StalePrice.selector, address(nvda)));
        vault.rebalance(_one(address(usdg), address(nvda), 1 * M), _targets(1400, 1400, 2000), 0, "");
        uint256 sh = vault.balanceOf(alice);
        vm.prank(alice);
        vault.redeemInKind(sh, alice, alice);
        assertGt(nvda.balanceOf(alice), 0);
    }

    function test_sequencerDownAndGrace() public {
        seq.setRaw(1, block.timestamp, block.timestamp);
        vm.expectRevert(GuardrailController.SequencerDown.selector);
        guard.price(address(nvda));
        seq.setRaw(0, block.timestamp - 10, block.timestamp);
        vm.expectRevert(GuardrailController.SequencerGrace.selector);
        guard.price(address(nvda));
    }

    function test_pauseStopsDepositsAndRebalances_exitsStayOpen() public {
        _buildBasket();
        vm.prank(guardian);
        guard.pause();
        usdg.mint(bob, 10 * M);
        vm.startPrank(bob);
        usdg.approve(address(vault), 10 * M);
        vm.expectRevert(abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxDeposit.selector, bob, 10 * M, 0));
        vault.deposit(10 * M, bob);
        vm.stopPrank();
        vm.prank(pm);
        vm.expectRevert(IndexVault.Paused.selector);
        vault.rebalance(_one(address(usdg), address(nvda), 1 * M), _targets(1400, 1400, 2000), 0, "");
        vm.prank(alice);
        vault.withdraw(1_000 * M, alice, alice);
        vm.prank(guardian);
        vm.expectRevert(); // only owner restarts
        guard.unpause();
    }

    // ---------------------------------------------------------------- admin ceilings + ERC-4626 safety

    function test_ownerCannotExceedHardCeilings() public {
        vm.startPrank(owner);
        vm.expectRevert(GuardrailController.AboveHardCeiling.selector);
        guard.updateAsset(address(nvda), 2501, 1 days, true);
        vm.expectRevert(GuardrailController.AboveHardCeiling.selector);
        guard.setLimits(2001, 100, 150, 200);
        vm.expectRevert(GuardrailController.AboveHardCeiling.selector);
        guard.setLimits(500, 301, 150, 200);
        vm.stopPrank();
    }

    function test_inflationAttackIsUneconomic() public {
        // fresh vault, attacker front-runs the first depositor with a 1-unit deposit + donation
        DecisionRegistry r2 = new DecisionRegistry();
        IndexVault v2 = new IndexVault(IERC20Metadata(address(usdg)), "T", "T", guard, r2, owner, pm);
        vm.prank(owner);
        v2.setCaps(type(uint256).max, 0);
        address attacker = makeAddr("attacker");
        usdg.mint(attacker, 100_001 * M);
        vm.startPrank(attacker);
        usdg.approve(address(v2), 1);
        v2.deposit(1, attacker);
        usdg.transfer(address(v2), 100_000 * M);
        vm.stopPrank();
        usdg.mint(bob, 100_000 * M);
        vm.startPrank(bob);
        usdg.approve(address(v2), 100_000 * M);
        uint256 sh = v2.deposit(100_000 * M, bob);
        vm.stopPrank();
        assertGt(sh, 0);
        // bob keeps almost all of his deposit; the attacker loses almost all of the donation
        assertGt(v2.convertToAssets(sh), 99_999 * M);
    }

    function testFuzz_buyNeverExceedsCap(uint256 amt) public {
        amt = bound(amt, 1 * M, 900_000 * M);
        vm.prank(pm);
        try vault.rebalance(_one(address(usdg), address(nvda), amt), _targets(1500, 0, 0), 0, "") {
            (, uint256[] memory v, uint256 t) = vault.snapshot();
            assertLe(v[0] * 10_000 / t, 1500);
        } catch {
            assertGt(amt, 150_000 * M);
        }
    }
}
