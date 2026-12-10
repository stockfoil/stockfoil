// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {GuardrailController} from "../src/GuardrailController.sol";
import {DecisionRegistry} from "../src/DecisionRegistry.sol";
import {IndexVault} from "../src/IndexVault.sol";
import {AggregatorV3Interface} from "../src/interfaces/AggregatorV3Interface.sol";
import {ISwapAdapter} from "../src/interfaces/ISwapAdapter.sol";
import {MockERC20, MockFeed, MockAdapter} from "./mocks/Mocks.sol";

/// Stock token with an issuer pause, like the Robinhood tokens (tokenPaused()).
contract PausableStock is MockERC20 {
    bool public tokenPaused;

    constructor(string memory n) MockERC20(n, n, 18) {}

    function setPaused(bool p) external {
        tokenPaused = p;
    }

    function _update(address from, address to, uint256 v) internal override {
        require(!tokenPaused, "token paused");
        super._update(from, to, v);
    }
}

/// Stock token exposing Robinhood's issuer signals.
contract IssuerStock is MockERC20 {
    bool public oraclePaused;
    uint256 public uiMultiplier = 1e18;
    uint256 public newUIMultiplier = 1e18;
    uint256 public effectiveAt;

    constructor() MockERC20("RH", "RH", 18) {}

    function setOraclePaused(bool p) external {
        oraclePaused = p;
    }

    function schedule(uint256 m, uint256 at) external {
        newUIMultiplier = m;
        effectiveAt = at;
    }
}

/// Owner-allowlisted adapter that pays the vault in a worthless token the attacker controls.
contract DrainAdapter is ISwapAdapter {
    address immutable thief;

    constructor(address t) {
        thief = t;
    }

    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut) external returns (uint256) {
        IERC20(tokenIn).transferFrom(msg.sender, thief, amountIn);
        MockERC20(tokenOut).mint(msg.sender, minOut);
        return minOut;
    }
}

contract AuditFixesTest is Test {
    address owner = makeAddr("owner");
    address guardian = makeAddr("guardian");
    address pm = makeAddr("pm");
    address alice = makeAddr("alice");
    address eve = makeAddr("eve");

    MockERC20 usdg;
    PausableStock nvda;
    MockERC20 aapl;
    MockERC20 sgov;
    MockFeed fN;
    MockFeed fA;
    MockFeed fS;
    MockAdapter dex;
    GuardrailController guard;
    IndexVault vault;

    uint256 constant M = 1e6;

    function setUp() public {
        // Sunday 2026-12-06 12:00 UTC
        vm.warp(1_796_558_400);
        usdg = new MockERC20("USDG", "USDG", 6);
        nvda = new PausableStock("NVDA");
        aapl = new MockERC20("AAPL", "AAPL", 18);
        sgov = new MockERC20("SGOV", "SGOV", 18);
        fN = new MockFeed(8, 100e8);
        fA = new MockFeed(8, 200e8);
        fS = new MockFeed(8, 100e8);
        // production config: no sequencer feed
        guard = new GuardrailController(owner, guardian, AggregatorV3Interface(address(0)));
        DecisionRegistry reg = new DecisionRegistry();
        vault = new IndexVault(IERC20Metadata(address(usdg)), "S", "S", guard, reg, owner, pm);
        reg.setVault(address(vault));
        dex = new MockAdapter();
        dex.setPrice(address(usdg), 1e18);
        dex.setPrice(address(nvda), 100e18);
        dex.setPrice(address(aapl), 200e18);
        dex.setPrice(address(sgov), 100e18);
        vm.startPrank(owner);
        guard.listAsset(address(nvda), fN, 1500, 3 days); // production maxAge
        guard.listAsset(address(aapl), fA, 1500, 3 days);
        guard.listAsset(address(sgov), fS, 2500, 3 days);
        guard.setAdapter(address(dex), true);
        vault.setCaps(type(uint256).max, 0); // the launch caps are tested on their own below
        vm.stopPrank();
        _deposit(alice, 1_000_000 * M);
        _buildBasket(); // 15% NVDA, 15% AAPL, 25% SGOV, 45% cash
    }

    function _deposit(address who, uint256 amt) internal returns (uint256 sh) {
        usdg.mint(who, amt);
        vm.startPrank(who);
        usdg.approve(address(vault), amt);
        sh = vault.deposit(amt, who);
        vm.stopPrank();
    }

    function _tg() internal pure returns (uint16[] memory t) {
        t = new uint16[](4);
        (t[0], t[1], t[2], t[3]) = (1500, 1500, 2500, 4500);
    }

    function _buildBasket() internal {
        IndexVault.Trade[] memory t = new IndexVault.Trade[](3);
        t[0] = IndexVault.Trade(address(dex), address(usdg), address(nvda), 150_000 * M, 0);
        t[1] = IndexVault.Trade(address(dex), address(usdg), address(aapl), 150_000 * M, 0);
        t[2] = IndexVault.Trade(address(dex), address(usdg), address(sgov), 250_000 * M, 0);
        vm.prank(pm);
        vault.rebalance(t, _tg(), 0, "");
    }

    function _refreshFeeds() internal {
        fN.set(fN.answer());
        fA.set(fA.answer());
        fS.set(fS.answer());
    }

    // H-1: deposits and cash exits need fresh prices; weekend (stale) entry is refused, in-kind exit stays open
    function test_fix_H1_weekendDepositAndCashExitRefused() public {
        vm.warp(block.timestamp + 36 hours); // Sunday: feeds froze Friday
        assertEq(vault.maxDeposit(eve), 0);
        assertEq(vault.maxWithdraw(alice), 0);
        usdg.mint(eve, 1_000_000 * M);
        vm.startPrank(eve);
        usdg.approve(address(vault), 1_000_000 * M);
        vm.expectRevert();
        vault.deposit(1_000_000 * M, eve);
        vm.stopPrank();
        vm.prank(alice);
        vm.expectRevert();
        vault.withdraw(1 * M, alice, alice);
        uint256 sh = vault.balanceOf(alice) / 10;
        vm.prank(alice);
        vault.redeemInKind(sh, alice, alice); // always open
    }

    // H-1 instant: deposit then redeemInKind pays the entry fee, so it costs money instead of buying at a discount
    function test_fix_H1_depositThenRedeemInKindCostsTheFee() public {
        uint256 shares = _deposit(eve, 1_000_000 * M);
        vm.prank(eve);
        (address[] memory tk, uint256[] memory amt) = vault.redeemInKind(shares, eve, eve);
        uint256 usd;
        for (uint256 i; i < tk.length - 1; ++i) {
            if (amt[i] != 0) usd += guard.value(tk[i], amt[i]);
        }
        usd = usd / 1e12 + amt[tk.length - 1];
        assertLt(usd, 999_000 * M); // the round trip loses money (eve gets back only her share of her own fee)
        assertGt(vault.convertToAssets(vault.balanceOf(alice)), 1_001_400 * M);
    }

    // M-1: a holiday weekend no longer freezes valuation; max* views return 0 instead of reverting
    function test_fix_M1_holidayWeekendValuationStillWorks() public {
        vm.startPrank(owner); // production config lists every asset with a 5-day valuation age
        guard.updateAsset(address(nvda), 1500, 5 days, true);
        guard.updateAsset(address(aapl), 1500, 5 days, true);
        guard.updateAsset(address(sgov), 2500, 5 days, true);
        vm.stopPrank();
        vm.warp(block.timestamp + 4 days);
        assertGt(vault.totalAssets(), 0);
        assertEq(vault.maxWithdraw(alice), 0);
        assertEq(vault.maxRedeem(alice), 0);
        assertEq(vault.maxDeposit(alice), 0);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(); // past 5 days a price is refused even for valuation
        vault.totalAssets();
    }

    // M-2: a paused token can be skipped on the in-kind exit
    function test_fix_M2_skipPausedTokenOnInKindExit() public {
        nvda.setPaused(true);
        uint256 sh = vault.balanceOf(alice) / 2;
        address[] memory skip = new address[](1);
        skip[0] = address(nvda);
        vm.prank(alice);
        (, uint256[] memory amt) = vault.redeemInKindSkipping(sh, alice, alice, skip);
        assertEq(amt[0], 0);
        assertGt(amt[3], 0);
        assertGt(aapl.balanceOf(alice), 0);
    }

    // M-3: a compromised executor bleeding NAV is stopped by the weekly loss budget (set tight here to show it)
    function test_fix_M3_weeklyLossBudgetStopsTheBleed() public {
        // honest trim first so a falling NAV does not push NVDA/AAPL over their caps
        IndexVault.Trade[] memory h = new IndexVault.Trade[](2);
        h[0] = IndexVault.Trade(address(dex), address(nvda), address(usdg), 200e18, 0);
        h[1] = IndexVault.Trade(address(dex), address(aapl), address(usdg), 100e18, 0);
        vm.prank(pm);
        vault.rebalance(h, _tg(), 0, "");
        dex.setQuality(9_950); // executor's sandwich pays exactly the new 0.5% floor
        vm.prank(owner);
        guard.setSafety(6 hours, 10, 30, 30); // 0.1% per week
        uint256 nav0 = vault.totalAssets();
        uint256 now_ = block.timestamp;
        bool stopped;
        for (uint256 d; d < 30 && !stopped; ++d) {
            now_ += 1 days;
            vm.warp(now_);
            _refreshFeeds();
            for (uint256 k; k < 2 && !stopped; ++k) {
                IndexVault.Trade[] memory t = new IndexVault.Trade[](1);
                t[0] = k == 0
                    ? IndexVault.Trade(address(dex), address(sgov), address(usdg), sgov.balanceOf(address(vault)) / 10, 0)
                    : IndexVault.Trade(address(dex), address(usdg), address(sgov), 20_000 * M, 0);
                vm.prank(pm);
                try vault.rebalance(t, _tg(), 0, "") {} catch (bytes memory err) {
                    if (bytes4(err) == IndexVault.WeeklyLoss.selector) stopped = true;
                    else if (bytes4(err) != IndexVault.DailyTurnover.selector) {
                        emit log_bytes(err);
                        revert("unexpected");
                    }
                }
            }
        }
        assertTrue(stopped);
        assertGe(vault.totalAssets(), nav0 * 9_989 / 10_000); // at most the 0.1% budget (plus rounding) in the first week
    }

    // M-3b: trading at a stale (weekend) price is refused
    function test_fix_M3b_noTradingOnStalePrices() public {
        vm.warp(block.timestamp + 13 hours);
        IndexVault.Trade[] memory t = new IndexVault.Trade[](1);
        t[0] = IndexVault.Trade(address(dex), address(usdg), address(nvda), 10_000 * M, 0);
        uint16[] memory tg = _tg();
        vm.prank(pm);
        vm.expectRevert(abi.encodeWithSelector(GuardrailController.StalePrice.selector, address(nvda)));
        vault.rebalance(t, tg, 0, "");
    }

    // M-4: issuer oracle pause and a corporate action within a day stop pricing; guardian can halt cash exits
    function test_fix_M4_issuerSignalsAndExitHalt() public {
        IssuerStock rh = new IssuerStock();
        MockFeed f = new MockFeed(8, 50e8);
        vm.prank(owner);
        guard.listAsset(address(rh), f, 1000, 3 days);
        assertEq(guard.price(address(rh)), 50e18);
        rh.setOraclePaused(true);
        vm.expectRevert(abi.encodeWithSelector(GuardrailController.OraclePaused.selector, address(rh)));
        guard.price(address(rh));
        rh.setOraclePaused(false);
        rh.schedule(10e18, block.timestamp + 12 hours); // 10:1 split tomorrow morning
        vm.expectRevert(abi.encodeWithSelector(GuardrailController.CorporateAction.selector, address(rh)));
        guard.price(address(rh));
        rh.schedule(10e18, block.timestamp + 3 days);
        assertEq(guard.price(address(rh)), 50e18);

        vm.prank(guardian);
        guard.haltExits();
        assertEq(vault.maxWithdraw(alice), 0);
        vm.prank(alice);
        vm.expectRevert();
        vault.withdraw(1 * M, alice, alice);
        uint256 sh = vault.balanceOf(alice) / 10;
        vm.prank(alice);
        vault.redeemInKind(sh, alice, alice);
    }

    // Launch caps: 25k total, 5k per address by default
    function test_launchCaps() public {
        GuardrailController g = new GuardrailController(owner, guardian, AggregatorV3Interface(address(0)));
        IndexVault v = new IndexVault(IERC20Metadata(address(usdg)), "S", "S", g, new DecisionRegistry(), owner, pm);
        assertEq(v.maxDeposit(eve), 5_000 * M);
        usdg.mint(eve, 6_000 * M);
        vm.startPrank(eve);
        usdg.approve(address(v), 6_000 * M);
        vm.expectRevert();
        v.deposit(5_001 * M, eve);
        v.deposit(5_000 * M, eve);
        assertEq(v.maxDeposit(eve), 0);
        vm.stopPrank();
    }

    // L-5: listing the base asset by mistake does not double-count cash
    function test_fix_L5_baseListedByMistake() public {
        uint256 nav = vault.totalAssets();
        MockFeed one = new MockFeed(8, 1e8);
        vm.prank(owner);
        guard.listAsset(address(usdg), one, 2500, 3 days);
        assertEq(vault.totalAssets(), nav);
    }
}
