// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {AggregatorV3Interface} from "./interfaces/AggregatorV3Interface.sol";

/// @title GuardrailController
/// @notice Holds every limit the index vault enforces on its executor (the Portfolio Manager agent key),
///         and the oracle reads those limits depend on. The off-chain Risk agent mirrors these numbers,
///         but only the checks in IndexVault, fed by this contract, are binding.
/// @dev Roles: owner (admin, should be a multisig or timelock), guardian (can only pause).
///      The owner can tune limits, but never past the HARD_* ceilings below.
contract GuardrailController is Ownable2Step {
    // ---- hard ceilings: no owner setting can exceed these ----
    uint16 public constant BPS = 10_000;
    uint16 public constant HARD_MAX_WEIGHT_BPS = 2_500; // 25% per asset
    uint16 public constant HARD_MAX_DAILY_TURNOVER_BPS = 2_000; // 20% of NAV per day
    uint16 public constant HARD_MAX_SLIPPAGE_BPS = 300; // 3% per trade vs oracle
    uint16 public constant HARD_MAX_VALUE_LOSS_BPS = 500; // 5% NAV loss per rebalance
    uint32 public constant HARD_MAX_PRICE_AGE = 5 days; // valuation only: covers a holiday weekend; cash in/out needs freshAge
    uint32 public constant HARD_MAX_FRESH_AGE = 26 hours;
    uint32 public constant MIN_FRESH_AGE = 15 minutes;
    uint16 public constant HARD_MAX_WEEKLY_LOSS_BPS = 1_000; // 10% NAV loss from rebalances per 7 days
    uint16 public constant HARD_MAX_FEE_BPS = 100; // 1% entry or exit fee, kept by the vault for remaining holders
    uint32 public constant CORPORATE_ACTION_WINDOW = 1 days;
    uint32 public constant MIN_SEQUENCER_GRACE = 10 minutes;
    uint8 public constant MAX_ASSETS = 16;

    struct AssetConfig {
        AggregatorV3Interface feed; // USD price feed
        uint32 maxAge; // seconds a price may be old before it is refused
        uint16 maxWeightBps; // concentration cap
        uint8 decimals; // token decimals, cached at listing
        bool listed;
        bool buyable; // false = the executor may only sell it (delisting path)
    }

    // ---- current limits (defaults from the spec) ----
    uint16 public maxDailyTurnoverBps = 500; // <= 5% of NAV moved per 24h
    uint16 public maxSlippageBps = 50; // each trade must return >= oracle value - 0.5%
    uint16 public maxValueLossBps = 150; // NAV after a rebalance >= NAV before - 1.5%
    uint16 public minCashBps = 200; // keep >= 2% in the base stablecoin for withdrawals
    uint32 public sequencerGrace = 1 hours;
    // ---- launch safety (audit H-1, M-3) ----
    uint32 public freshAge = 6 hours; // cash deposits/withdrawals and trades need every price in use to be this fresh
    uint16 public maxWeeklyLossBps = 50; // rebalances may lose at most 0.5% of NAV per 7-day window in total
    uint16 public entryFeeBps = 30; // 0.3%: covers the oracle's deviation threshold so stale-price entry is unprofitable
    uint16 public exitFeeBps = 30; // 0.3% on cash exits; in-kind exits pay none

    AggregatorV3Interface public immutable sequencerFeed; // zero = no L2 sequencer check
    address public guardian;
    bool public paused;
    bool public exitsHalted; // guardian switch: stops cash withdrawals at a NAV it does not trust; in-kind stays open

    address[] internal _assets;
    mapping(address => AssetConfig) internal _cfg;
    mapping(address => bool) public adapterAllowed;
    mapping(address => uint32) public freshAgeOf; // per-asset override of freshAge (e.g. a T-bill fund priced daily)

    event AssetListed(address indexed token, address feed, uint16 maxWeightBps, uint32 maxAge);
    event AssetUpdated(address indexed token, uint16 maxWeightBps, uint32 maxAge, bool buyable);
    event AdapterSet(address indexed adapter, bool allowed);
    event LimitsSet(uint16 maxDailyTurnoverBps, uint16 maxSlippageBps, uint16 maxValueLossBps, uint16 minCashBps);
    event GuardianSet(address guardian);
    event Paused(address by);
    event Unpaused(address by);
    event ExitsHalted(address by, bool halted);
    event FreshAgeSet(address indexed token, uint32 age);
    event SafetySet(uint32 freshAge, uint16 maxWeeklyLossBps, uint16 entryFeeBps, uint16 exitFeeBps);

    error NotGuardian();
    error AboveHardCeiling();
    error AlreadyListed();
    error NotListed();
    error TooManyAssets();
    error BadFeed();
    error SequencerDown();
    error SequencerGrace();
    error BadPrice(address token);
    error StalePrice(address token);
    error OraclePaused(address token);
    error CorporateAction(address token);

    constructor(address owner_, address guardian_, AggregatorV3Interface sequencerFeed_) Ownable(owner_) {
        guardian = guardian_;
        sequencerFeed = sequencerFeed_;
        emit GuardianSet(guardian_);
    }

    // ------------------------------------------------------------------ admin

    function listAsset(address token, AggregatorV3Interface feed, uint16 maxWeightBps, uint32 maxAge)
        external
        onlyOwner
    {
        if (_cfg[token].listed) revert AlreadyListed();
        if (_assets.length >= MAX_ASSETS) revert TooManyAssets();
        if (address(feed) == address(0) || feed.decimals() > 36) revert BadFeed();
        if (maxWeightBps > HARD_MAX_WEIGHT_BPS || maxAge == 0 || maxAge > HARD_MAX_PRICE_AGE) revert AboveHardCeiling();
        _cfg[token] = AssetConfig(feed, maxAge, maxWeightBps, IERC20Metadata(token).decimals(), true, true);
        _assets.push(token);
        emit AssetListed(token, address(feed), maxWeightBps, maxAge);
    }

    /// Assets are never removed (the vault may still hold them and must keep valuing them).
    /// Set buyable=false to wind a position down.
    function updateAsset(address token, uint16 maxWeightBps, uint32 maxAge, bool buyable) external onlyOwner {
        AssetConfig storage c = _cfg[token];
        if (!c.listed) revert NotListed();
        if (maxWeightBps > HARD_MAX_WEIGHT_BPS || maxAge == 0 || maxAge > HARD_MAX_PRICE_AGE) revert AboveHardCeiling();
        c.maxWeightBps = maxWeightBps;
        c.maxAge = maxAge;
        c.buyable = buyable;
        emit AssetUpdated(token, maxWeightBps, maxAge, buyable);
    }

    function setAdapter(address adapter, bool allowed) external onlyOwner {
        adapterAllowed[adapter] = allowed;
        emit AdapterSet(adapter, allowed);
    }

    function setLimits(uint16 dailyTurnover, uint16 slippage, uint16 valueLoss, uint16 minCash) external onlyOwner {
        if (
            dailyTurnover > HARD_MAX_DAILY_TURNOVER_BPS || slippage > HARD_MAX_SLIPPAGE_BPS
                || valueLoss > HARD_MAX_VALUE_LOSS_BPS || minCash > BPS
        ) revert AboveHardCeiling();
        maxDailyTurnoverBps = dailyTurnover;
        maxSlippageBps = slippage;
        maxValueLossBps = valueLoss;
        minCashBps = minCash;
        emit LimitsSet(dailyTurnover, slippage, valueLoss, minCash);
    }

    function setSafety(uint32 fresh, uint16 weeklyLoss, uint16 entryFee, uint16 exitFee) external onlyOwner {
        if (
            fresh < MIN_FRESH_AGE || fresh > HARD_MAX_FRESH_AGE || weeklyLoss > HARD_MAX_WEEKLY_LOSS_BPS
                || entryFee > HARD_MAX_FEE_BPS || exitFee > HARD_MAX_FEE_BPS
        ) revert AboveHardCeiling();
        freshAge = fresh;
        maxWeeklyLossBps = weeklyLoss;
        entryFeeBps = entryFee;
        exitFeeBps = exitFee;
        emit SafetySet(fresh, weeklyLoss, entryFee, exitFee);
    }

    /// Per-asset freshness, for feeds that update on a slower schedule than the stocks (0 = use freshAge).
    function setFreshAge(address token, uint32 age) external onlyOwner {
        if (!_cfg[token].listed) revert NotListed();
        if (age != 0 && (age < MIN_FRESH_AGE || age > HARD_MAX_FRESH_AGE)) revert AboveHardCeiling();
        freshAgeOf[token] = age;
        emit FreshAgeSet(token, age);
    }

    function setSequencerGrace(uint32 grace) external onlyOwner {
        if (grace < MIN_SEQUENCER_GRACE) revert AboveHardCeiling();
        sequencerGrace = grace;
    }

    function setGuardian(address g) external onlyOwner {
        guardian = g;
        emit GuardianSet(g);
    }

    /// Circuit breaker: the guardian or owner can stop deposits and rebalances. Only the owner restarts.
    /// In-kind redemption in the vault stays open while paused.
    function pause() external {
        if (msg.sender != guardian && msg.sender != owner()) revert NotGuardian();
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Unpaused(msg.sender);
    }

    /// The guardian or owner can stop cash withdrawals (e.g. around a corporate action); only the owner reopens.
    function haltExits() external {
        if (msg.sender != guardian && msg.sender != owner()) revert NotGuardian();
        exitsHalted = true;
        emit ExitsHalted(msg.sender, true);
    }

    function resumeExits() external onlyOwner {
        exitsHalted = false;
        emit ExitsHalted(msg.sender, false);
    }

    // ------------------------------------------------------------------ views

    function assets() external view returns (address[] memory) {
        return _assets;
    }

    function config(address token) external view returns (AssetConfig memory) {
        return _cfg[token];
    }

    function isListed(address token) external view returns (bool) {
        return _cfg[token].listed;
    }

    /// USD price with 18 decimals, for valuation. Reverts if the sequencer is down or just restarted, the answer
    /// is non-positive, from the future or older than the asset's maxAge, the issuer has paused the token's
    /// oracle, or a corporate action (UI multiplier change) is within a day.
    function price(address token) public view returns (uint256) {
        return _price(token, _cfg[token].maxAge);
    }

    /// Same as price(), but the answer must also be no older than freshAge. Used for cash in/out and trades.
    function freshPrice(address token) public view returns (uint256) {
        uint32 a = _cfg[token].maxAge;
        uint32 f = freshAgeOf[token] != 0 ? freshAgeOf[token] : freshAge;
        return _price(token, f < a ? f : a);
    }

    /// Non-reverting freshness check for ERC-4626 max* views.
    function isFresh(address token) external view returns (bool) {
        try this.freshPrice(token) returns (uint256) {
            return true;
        } catch {
            return false;
        }
    }

    function _price(address token, uint256 maxAge) internal view returns (uint256) {
        AssetConfig storage c = _cfg[token];
        if (!c.listed) revert NotListed();
        checkSequencer();
        _checkIssuer(token);
        (, int256 answer,, uint256 updatedAt,) = c.feed.latestRoundData();
        if (answer <= 0) revert BadPrice(token);
        if (updatedAt > block.timestamp || block.timestamp - updatedAt > maxAge) revert StalePrice(token);
        uint8 d = c.feed.decimals();
        return d <= 18 ? uint256(answer) * 10 ** (18 - d) : uint256(answer) / 10 ** (d - 18);
    }

    /// Robinhood stock tokens expose oraclePaused() and a scheduled UI multiplier (splits, dividends). Tokens
    /// without these functions skip the check.
    function _checkIssuer(address token) internal view {
        (bool ok, bytes memory r) = token.staticcall(abi.encodeWithSignature("oraclePaused()"));
        if (ok && r.length >= 32 && abi.decode(r, (bool))) revert OraclePaused(token);
        (bool ok1, bytes memory m) = token.staticcall(abi.encodeWithSignature("uiMultiplier()"));
        (bool ok2, bytes memory nm) = token.staticcall(abi.encodeWithSignature("newUIMultiplier()"));
        (bool ok3, bytes memory at) = token.staticcall(abi.encodeWithSignature("effectiveAt()"));
        if (!(ok1 && ok2 && ok3) || m.length < 32 || nm.length < 32 || at.length < 32) return;
        if (abi.decode(m, (uint256)) == abi.decode(nm, (uint256))) return;
        uint256 when = abi.decode(at, (uint256));
        uint256 dist = when > block.timestamp ? when - block.timestamp : block.timestamp - when;
        if (dist <= CORPORATE_ACTION_WINDOW) revert CorporateAction(token);
    }

    /// USD value (18 decimals) of `amount` raw units of a listed token.
    function value(address token, uint256 amount) external view returns (uint256) {
        return amount * price(token) / 10 ** _cfg[token].decimals;
    }

    function checkSequencer() public view {
        if (address(sequencerFeed) == address(0)) return;
        (, int256 answer, uint256 startedAt,,) = sequencerFeed.latestRoundData();
        if (answer != 0) revert SequencerDown(); // 0 = up, 1 = down
        if (block.timestamp - startedAt <= sequencerGrace) revert SequencerGrace();
    }
}
