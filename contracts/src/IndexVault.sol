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
///      If any oracle is stale, NAV-based deposits/withdrawals revert; redeemInKind still works.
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
    }

    // ------------------------------------------------------------------ admin

    function setExecutor(address e) external onlyOwner {
        executor = e;
        emit ExecutorSet(e);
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

    function _baseToUsd(uint256 amt) internal view returns (uint256) {
        return amt * 10 ** (18 - _baseDecimals);
    }

    function _priceOf(address token) internal view returns (uint256) {
        if (token == asset()) return 1e18;
        return guard.price(token);
    }

    function _decimalsOf(address token) internal view returns (uint8) {
        if (token == asset()) return _baseDecimals;
        return guard.config(token).decimals;
    }

    // ------------------------------------------------------------------ ERC-4626 limits

    function maxDeposit(address) public view override returns (uint256) {
        return guard.paused() ? 0 : type(uint256).max;
    }

    function maxMint(address) public view override returns (uint256) {
        return guard.paused() ? 0 : type(uint256).max;
    }

    /// Cash withdrawals are limited by the cash on hand; the rest is reachable through redeemInKind.
    function maxWithdraw(address owner_) public view override returns (uint256) {
        uint256 cash = IERC20(asset()).balanceOf(address(this));
        return Math.min(_convertToAssets(balanceOf(owner_), Math.Rounding.Floor), cash);
    }

    function maxRedeem(address owner_) public view override returns (uint256) {
        uint256 cash = IERC20(asset()).balanceOf(address(this));
        return Math.min(balanceOf(owner_), _convertToShares(cash, Math.Rounding.Floor));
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
            amounts[i] = IERC20(tokens[i]).balanceOf(address(this)).mulDiv(shares, denom, Math.Rounding.Floor);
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

    /// Runs one swap. Returns the oracle USD value sold if tokenIn is a basket asset (counts as turnover),
    /// or 0 when cash is being deployed into the basket.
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
        uint256 usdIn = tr.amountIn.mulDiv(_priceOf(tr.tokenIn), 10 ** _decimalsOf(tr.tokenIn));
        uint256 expected = usdIn.mulDiv(10 ** _decimalsOf(tr.tokenOut), _priceOf(tr.tokenOut));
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
        if (tr.tokenIn != base) soldUsd = spent.mulDiv(_priceOf(tr.tokenIn), 10 ** _decimalsOf(tr.tokenIn));
    }

    /// Binding checks on the real portfolio after the trades. Returns turnover in bps of NAV.
    /// Turnover = value of basket assets sold / NAV before. Deploying cash into the basket is not counted
    /// (new deposits must be investable); any rotation out of a position is.
    function _checkPortfolio(
        address[] memory tokens,
        uint256[] memory v0,
        uint256 t0,
        uint256[] memory v1,
        uint256 t1,
        uint256 soldUsd
    ) internal returns (uint256 turnover) {
        // 1. total value may not drop more than maxValueLossBps
        if (t1 * BPS < t0 * (BPS - guard.maxValueLossBps())) revert ValueLoss(t0, t1);
        if (t1 == 0) revert EmptyVault();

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
        turnover = soldUsd.mulDiv(BPS, t0, Math.Rounding.Ceil);

        // 4. daily turnover budget (UTC day buckets)
        uint256 day = block.timestamp / 1 days;
        uint256 used = day == turnoverDay ? turnoverUsedBps : 0;
        used += turnover;
        if (used > guard.maxDailyTurnoverBps()) revert DailyTurnover(used, guard.maxDailyTurnoverBps());
        turnoverDay = day;
        turnoverUsedBps = used;
    }
}
