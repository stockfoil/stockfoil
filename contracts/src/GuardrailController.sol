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
    uint32 public constant HARD_MAX_PRICE_AGE = 3 days;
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
    uint16 public maxSlippageBps = 100; // each trade must return >= oracle value - 1%
    uint16 public maxValueLossBps = 150; // NAV after a rebalance >= NAV before - 1.5%
    uint16 public minCashBps = 200; // keep >= 2% in the base stablecoin for withdrawals
    uint32 public sequencerGrace = 1 hours;

    AggregatorV3Interface public immutable sequencerFeed; // zero = no L2 sequencer check
    address public guardian;
    bool public paused;

    address[] internal _assets;
    mapping(address => AssetConfig) internal _cfg;
    mapping(address => bool) public adapterAllowed;

    event AssetListed(address indexed token, address feed, uint16 maxWeightBps, uint32 maxAge);
    event AssetUpdated(address indexed token, uint16 maxWeightBps, uint32 maxAge, bool buyable);
    event AdapterSet(address indexed adapter, bool allowed);
    event LimitsSet(uint16 maxDailyTurnoverBps, uint16 maxSlippageBps, uint16 maxValueLossBps, uint16 minCashBps);
    event GuardianSet(address guardian);
    event Paused(address by);
    event Unpaused(address by);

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

    /// USD price with 18 decimals. Reverts if the sequencer is down or just restarted,
    /// or the answer is non-positive, from the future, or older than the asset's maxAge.
    /// (Chainlink's pause flag on Robinhood equity feeds is advisory; staleness is the guard.)
    function price(address token) public view returns (uint256) {
        AssetConfig storage c = _cfg[token];
        if (!c.listed) revert NotListed();
        checkSequencer();
        (, int256 answer,, uint256 updatedAt,) = c.feed.latestRoundData();
        if (answer <= 0) revert BadPrice(token);
        if (updatedAt > block.timestamp || block.timestamp - updatedAt > c.maxAge) revert StalePrice(token);
        uint8 d = c.feed.decimals();
        return d <= 18 ? uint256(answer) * 10 ** (18 - d) : uint256(answer) / 10 ** (d - 18);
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
