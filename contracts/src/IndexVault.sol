// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {IERC20, IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {GuardrailController} from "./GuardrailController.sol";
import {DecisionRegistry} from "./DecisionRegistry.sol";
import {ISwapAdapter} from "./interfaces/ISwapAdapter.sol";

/// @title IndexVault
/// @notice ERC-4626 vault over a stablecoin (USDG). Shares track a basket of listed tokens plus cash.
///         The executor (the Portfolio Manager agent's key) can only swap between the base and listed
///         tokens through allow-listed adapters, at oracle price minus the slippage limit, and only when
///         the resulting portfolio passes every limit in GuardrailController. It has no transfer path.
/// @dev Base stablecoin is valued at exactly $1. Listed tokens are valued with the controller's oracle reads.
///      Cash deposits and withdrawals need every held asset's price to be fresh (GuardrailController.freshAge),
///      pay a small entry/exit fee that stays in the vault, and are capped while the vault is young.
///      redeemInKind needs no oracle and always works, and can skip a token that refuses transfers.
contract IndexVault is ERC4626, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;
    using Math for uint256;

    uint256 internal constant BPS = 10_000;
    uint256 public constant MAX_TRADES = 32;

    GuardrailController public immutable guard;
    DecisionRegistry public immutable registry;
    uint8 internal immutable _baseDecimals;

    address public executor;
    uint256 public turnoverDay; // block.timestamp / 1 days of the last rebalance
    uint256 public turnoverUsedBps; // turnover spent in that day
    mapping(address => uint16) public targetBps; // last published target per asset (address(this) = cash)
    uint256 public lossWeek; // block.timestamp / 7 days of the last losing rebalance
    uint256 public lossUsedBps; // NAV lost to rebalances in that window
    uint256 public depositCap; // max total assets (base units); 0 = deposits closed
    uint256 public accountCap; // max assets one address may hold (base units); 0 = no per-address cap

    struct Trade {
        address adapter;
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint256 minOut; // executor's own floor; the vault uses max(this, oracle floor)
    }

    event ExecutorSet(address executor);
    event TradeExecuted(address indexed adapter, address indexed tokenIn, address indexed tokenOut, uint256 spent, uint256 got);
    event Rebalanced(uint256 indexed decisionId, uint256 navBefore, uint256 navAfter, uint256 turnoverBps);
    event RedeemedInKind(address indexed owner, address indexed receiver, uint256 shares);
    event CapsSet(uint256 depositCap, uint256 accountCap);

    error NotExecutor();
    error Paused();
    error Reentered();
    error TooManyTrades();
    error AdapterNotAllowed(address adapter);
    error UnknownToken(address token);
    error NotBuyable(address token);
    error SameToken();
    error OverSpent(uint256 spent, uint256 amountIn);
    error Slippage(uint256 got, uint256 minOut);
    error ValueLoss(uint256 navBefore, uint256 navAfter);
    error ConcentrationCap(address token, uint256 weightBps, uint256 capBps);
    error CashBuffer(uint256 cashBps, uint256 minBps);
    error DailyTurnover(uint256 usedBps, uint256 maxBps);
    error BadTargets();
    error EmptyVault();
    error WeeklyLoss(uint256 usedBps, uint256 maxBps);

    constructor(
        IERC20Metadata base,
        string memory name_,
        string memory symbol_,
        GuardrailController guard_,
        DecisionRegistry registry_,
        address owner_,
        address executor_
    ) ERC20(name_, symbol_) ERC4626(base) Ownable(owner_) {
        require(base.decimals() <= 18, "base decimals");
        guard = guard_;
        registry = registry_;
        _baseDecimals = base.decimals();
        executor = executor_;
        emit ExecutorSet(executor_);
        depositCap = 25_000 * 10 ** base.decimals(); // launch cap; raise through the owner (timelock)
        accountCap = 5_000 * 10 ** base.decimals();
        emit CapsSet(depositCap, accountCap);
    }

    // ------------------------------------------------------------------ admin

    function setExecutor(address e) external onlyOwner {
        executor = e;
        emit ExecutorSet(e);
    }

    function setCaps(uint256 total, uint256 perAccount) external onlyOwner {
        depositCap = total;
        accountCap = perAccount;
        emit CapsSet(total, perAccount);
    }

    // ------------------------------------------------------------------ valuation

    /// Values (USD, 18 decimals) of each listed asset, with cash in the last slot, and their total.
    function snapshot() public view returns (address[] memory tokens, uint256[] memory vals, uint256 total) {
        address[] memory a = guard.assets();
        uint256 n = a.length;
        tokens = new address[](n + 1);
        vals = new uint256[](n + 1);
        for (uint256 i; i < n; ++i) {
            tokens[i] = a[i];
            if (a[i] == asset()) continue; // listing the base by mistake must not count cash twice
            uint256 bal = IERC20(a[i]).balanceOf(address(this));
            if (bal != 0) vals[i] = guard.value(a[i], bal);
            total += vals[i];
        }
        tokens[n] = asset();
        vals[n] = _baseToUsd(IERC20(asset()).balanceOf(address(this)));
        total += vals[n];
    }

    function navUsd() public view returns (uint256 total) {
        (,, total) = snapshot();
    }

    function totalAssets() public view override returns (uint256) {
        return navUsd() / 10 ** (18 - _baseDecimals);
    }

    function _decimalsOffset() internal pure override returns (uint8) {
        return 6; // virtual shares: makes the first-depositor inflation attack uneconomic
    }

    /// True when every asset the vault holds has a fresh price and nothing blocks pricing.
    function pricesFresh() public view returns (bool) {
        address[] memory a = guard.assets();
        for (uint256 i; i < a.length; ++i) {
            if (a[i] == asset() || IERC20(a[i]).balanceOf(address(this)) == 0) continue;
            if (!guard.isFresh(a[i])) return false;
        }
        return true;
    }

    function _totalAssetsSafe() internal view returns (bool ok, uint256 total) {
        if (!pricesFresh()) return (false, 0);
        return (true, totalAssets());
    }

    function _baseToUsd(uint256 amt) internal view returns (uint256) {
        return amt * 10 ** (18 - _baseDecimals);
    }

    function _priceOf(address token) internal view returns (uint256) {
        if (token == asset()) return 1e18;
        return guard.price(token);
    }

    function _freshPriceOf(address token) internal view returns (uint256) {
        if (token == asset()) return 1e18;
        return guard.freshPrice(token);
    }

    function _decimalsOf(address token) internal view returns (uint8) {
        if (token == asset()) return _baseDecimals;
        return guard.config(token).decimals;
    }

    // ------------------------------------------------------------------ ERC-4626 limits and fees

    /// 0 while paused, while any held price is stale, or once the caps are reached. Never reverts.
    function maxDeposit(address receiver) public view override returns (uint256) {
        if (guard.paused()) return 0;
        (bool ok, uint256 total) = _totalAssetsSafe();
        if (!ok || total >= depositCap) return 0;
        uint256 room = depositCap - total;
        if (accountCap != 0) {
            uint256 held = _convertToAssets(balanceOf(receiver), Math.Rounding.Ceil);
            if (held >= accountCap) return 0;
            room = Math.min(room, accountCap - held);
        }
        return room;
    }

    function maxMint(address receiver) public view override returns (uint256) {
        uint256 assets = maxDeposit(receiver);
        return assets == 0 ? 0 : previewDeposit(assets);
    }

    /// Cash withdrawals are limited by the cash on hand and need fresh prices; the rest is reachable
    /// through redeemInKind. Never reverts.
    function maxWithdraw(address owner_) public view override returns (uint256) {
        if (guard.exitsHalted() || !pricesFresh()) return 0;
        uint256 cash = IERC20(asset()).balanceOf(address(this));
        return Math.min(previewRedeem(balanceOf(owner_)), cash);
    }

    function maxRedeem(address owner_) public view override returns (uint256) {
        if (guard.exitsHalted() || !pricesFresh()) return 0;
        uint256 cash = IERC20(asset()).balanceOf(address(this));
        return Math.min(balanceOf(owner_), _convertToShares(cash, Math.Rounding.Floor));
    }

    // Fees stay in the vault (no recipient): they accrue to the holders who remain.
    function previewDeposit(uint256 assets) public view override returns (uint256) {
        return super.previewDeposit(assets - _feeOnTotal(assets, guard.entryFeeBps()));
    }

    function previewMint(uint256 shares) public view override returns (uint256) {
        uint256 assets = super.previewMint(shares);
        return assets + _feeOnRaw(assets, guard.entryFeeBps());
    }

    function previewWithdraw(uint256 assets) public view override returns (uint256) {
        return super.previewWithdraw(assets + _feeOnRaw(assets, guard.exitFeeBps()));
    }

    function previewRedeem(uint256 shares) public view override returns (uint256) {
        uint256 assets = super.previewRedeem(shares);
        return assets - _feeOnTotal(assets, guard.exitFeeBps());
    }

    function _feeOnRaw(uint256 assets, uint256 bps) internal pure returns (uint256) {
        return assets.mulDiv(bps, BPS, Math.Rounding.Ceil);
    }

    function _feeOnTotal(uint256 assets, uint256 bps) internal pure returns (uint256) {
        return assets.mulDiv(bps, bps + BPS, Math.Rounding.Ceil);
    }

    // Block deposits/withdrawals while a rebalance is mid-flight (an adapter re-entering would see a
    // temporarily low NAV and mint cheap shares).
    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override {
        if (_reentrancyGuardEntered()) revert Reentered();
        super._deposit(caller, receiver, assets, shares);
    }

    function _withdraw(address caller, address receiver, address owner_, uint256 assets, uint256 shares)
        internal
        override
    {
        if (_reentrancyGuardEntered()) revert Reentered();
        super._withdraw(caller, receiver, owner_, assets, shares);
    }

    /// Exit path that needs no oracle and works while paused: burns shares for a pro-rata slice of every
    /// token the vault holds.
    function redeemInKind(uint256 shares, address receiver, address owner_)
        external
        returns (address[] memory tokens, uint256[] memory amounts)
    {
        return redeemInKindSkipping(shares, receiver, owner_, new address[](0));
    }

    /// Same, but leaves out the listed `skip` tokens (e.g. one the issuer has paused or that refuses transfers
    /// to the receiver). The caller gives up its slice of those tokens to the remaining holders.
    function redeemInKindSkipping(uint256 shares, address receiver, address owner_, address[] memory skip)
        public
        nonReentrant
        returns (address[] memory tokens, uint256[] memory amounts)
    {
        if (msg.sender != owner_) _spendAllowance(owner_, msg.sender, shares);
        uint256 denom = totalSupply() + 10 ** _decimalsOffset();
        address[] memory a = guard.assets();
        uint256 n = a.length;
        tokens = new address[](n + 1);
        amounts = new uint256[](n + 1);
        for (uint256 i; i <= n; ++i) {
            tokens[i] = i < n ? a[i] : asset();
            if (i < n && a[i] == asset()) continue; // base is paid once, in the last slot
            bool skipped;
            for (uint256 j; j < skip.length; ++j) {
                if (skip[j] == tokens[i]) skipped = true;
            }
            if (!skipped) amounts[i] = IERC20(tokens[i]).balanceOf(address(this)).mulDiv(shares, denom, Math.Rounding.Floor);
        }
        _burn(owner_, shares);
        for (uint256 i; i <= n; ++i) {
            if (amounts[i] != 0) IERC20(tokens[i]).safeTransfer(receiver, amounts[i]);
        }
        emit RedeemedInKind(owner_, receiver, shares);
    }

    // ------------------------------------------------------------------ rebalance

    /// @param trades swaps to run in order
    /// @param targets published target weights, one per listed asset in guard.assets() order, then cash;
    ///        must sum to 10000 and respect caps. Recorded for transparency; the binding checks run on the
    ///        actual portfolio after the trades.
    /// @param rationaleHash hash of the agents' published rationale (e.g. IPFS CID digest)
    /// @param uri where the rationale can be read
    function rebalance(Trade[] calldata trades, uint16[] calldata targets, bytes32 rationaleHash, string calldata uri)
        external
        nonReentrant
        returns (uint256 decisionId)
    {
        if (msg.sender != executor) revert NotExecutor();
        if (guard.paused()) revert Paused();
        if (trades.length > MAX_TRADES) revert TooManyTrades();

        (address[] memory tokens, uint256[] memory v0, uint256 t0) = snapshot();
        if (t0 == 0) revert EmptyVault();
        _setTargets(tokens, targets);

        uint256 soldUsd;
        for (uint256 i; i < trades.length; ++i) {
            soldUsd += _trade(trades[i]);
        }

        (, uint256[] memory v1, uint256 t1) = snapshot();
        uint256 turnover = _checkPortfolio(tokens, v0, t0, v1, t1, soldUsd);
        decisionId = registry.record(rationaleHash, uri, t0, t1, uint16(turnover));
        emit Rebalanced(decisionId, t0, t1, turnover);
    }

    function _setTargets(address[] memory tokens, uint16[] calldata targets) internal {
        uint256 n = tokens.length; // includes cash
        if (targets.length != n) revert BadTargets();
        uint256 sum;
        for (uint256 i; i < n; ++i) {
            sum += targets[i];
            if (i < n - 1) {
                if (targets[i] > guard.config(tokens[i]).maxWeightBps) revert BadTargets();
                targetBps[tokens[i]] = targets[i];
            } else {
                if (targets[i] < guard.minCashBps()) revert BadTargets();
                targetBps[address(this)] = targets[i];
            }
        }
        if (sum != BPS) revert BadTargets();
    }

    /// Runs one swap at fresh oracle prices. Returns the oracle USD value sold if tokenIn is a basket asset
    /// (counts as turnover), or 0 when cash is being deployed into the basket (bounded by the loss budgets).
    function _trade(Trade calldata tr) internal returns (uint256 soldUsd) {
        if (!guard.adapterAllowed(tr.adapter)) revert AdapterNotAllowed(tr.adapter);
        if (tr.tokenIn == tr.tokenOut) revert SameToken();
        address base = asset();
        if (tr.tokenIn != base && !guard.isListed(tr.tokenIn)) revert UnknownToken(tr.tokenIn);
        if (tr.tokenOut != base) {
            GuardrailController.AssetConfig memory c = guard.config(tr.tokenOut);
            if (!c.listed) revert UnknownToken(tr.tokenOut);
            if (!c.buyable) revert NotBuyable(tr.tokenOut);
        }

        // oracle floor: value of amountIn, expressed in tokenOut, minus the slippage limit
        uint256 pIn = _freshPriceOf(tr.tokenIn);
        uint256 usdIn = tr.amountIn.mulDiv(pIn, 10 ** _decimalsOf(tr.tokenIn));
        uint256 expected = usdIn.mulDiv(10 ** _decimalsOf(tr.tokenOut), _freshPriceOf(tr.tokenOut));
        uint256 floor = expected.mulDiv(BPS - guard.maxSlippageBps(), BPS);
        uint256 minOut = Math.max(tr.minOut, floor);

        IERC20 tin = IERC20(tr.tokenIn);
        IERC20 tout = IERC20(tr.tokenOut);
        uint256 inBefore = tin.balanceOf(address(this));
        uint256 outBefore = tout.balanceOf(address(this));

        tin.forceApprove(tr.adapter, tr.amountIn);
        ISwapAdapter(tr.adapter).swap(tr.tokenIn, tr.tokenOut, tr.amountIn, minOut);
        tin.forceApprove(tr.adapter, 0);

        uint256 inAfter = tin.balanceOf(address(this));
        uint256 outAfter = tout.balanceOf(address(this));
        uint256 spent = inBefore > inAfter ? inBefore - inAfter : 0;
        if (spent > tr.amountIn) revert OverSpent(spent, tr.amountIn);
        uint256 got = outAfter > outBefore ? outAfter - outBefore : 0;
        if (got < minOut) revert Slippage(got, minOut);
        emit TradeExecuted(tr.adapter, tr.tokenIn, tr.tokenOut, spent, got);
        if (tr.tokenIn != base) soldUsd = spent.mulDiv(pIn, 10 ** _decimalsOf(tr.tokenIn));
    }

    /// Binding checks on the real portfolio after the trades. Returns turnover in bps of NAV.
    /// Turnover = value of basket assets sold / NAV before. Deploying cash is not counted (deposits must be
    /// investable); its cost is bounded per trade by the slippage floor and per week by the loss budget.
    function _checkPortfolio(
        address[] memory tokens,
        uint256[] memory v0,
        uint256 t0,
        uint256[] memory v1,
        uint256 t1,
        uint256 tradedUsd
    ) internal returns (uint256 turnover) {
        // 1. total value may not drop more than maxValueLossBps
        if (t1 * BPS < t0 * (BPS - guard.maxValueLossBps())) revert ValueLoss(t0, t1);
        if (t1 == 0) revert EmptyVault();

        // 1b. rolling loss budget: rebalances together may lose at most maxWeeklyLossBps per 7-day window
        if (t1 < t0) {
            uint256 week = block.timestamp / 7 days;
            uint256 lost = (week == lossWeek ? lossUsedBps : 0) + (t0 - t1).mulDiv(BPS, t0, Math.Rounding.Ceil);
            if (lost > guard.maxWeeklyLossBps()) revert WeeklyLoss(lost, guard.maxWeeklyLossBps());
            lossWeek = week;
            lossUsedBps = lost;
        }

        uint256 n = tokens.length - 1;
        for (uint256 i; i <= n; ++i) {
            uint256 w0 = v0[i] * BPS / t0;
            uint256 w1 = v1[i] * BPS / t1;
            if (i < n) {
                // 2. concentration: above the cap is only allowed if this rebalance did not raise it
                uint256 cap = guard.config(tokens[i]).maxWeightBps;
                if (w1 > cap && w1 > w0) revert ConcentrationCap(tokens[i], w1, cap);
            } else {
                // 3. cash buffer: below the floor is only allowed if this rebalance did not lower it
                uint256 minCash = guard.minCashBps();
                if (w1 < minCash && w1 < w0) revert CashBuffer(w1, minCash);
            }
        }
        turnover = tradedUsd.mulDiv(BPS, t0, Math.Rounding.Ceil);

        // 4. daily turnover budget (UTC day buckets)
        uint256 day = block.timestamp / 1 days;
        uint256 used = day == turnoverDay ? turnoverUsedBps : 0;
        used += turnover;
        if (used > guard.maxDailyTurnoverBps()) revert DailyTurnover(used, guard.maxDailyTurnoverBps());
        turnoverDay = day;
        turnoverUsedBps = used;
    }
}
