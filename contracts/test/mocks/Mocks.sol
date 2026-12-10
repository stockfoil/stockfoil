// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {AggregatorV3Interface} from "../../src/interfaces/AggregatorV3Interface.sol";
import {ISwapAdapter} from "../../src/interfaces/ISwapAdapter.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";

contract MockERC20 is ERC20 {
    uint8 internal immutable _d;

    constructor(string memory n, string memory s, uint8 d) ERC20(n, s) {
        _d = d;
    }

    function decimals() public view override returns (uint8) {
        return _d;
    }

    function mint(address to, uint256 amt) external {
        _mint(to, amt);
    }
}

contract MockFeed is AggregatorV3Interface {
    uint8 public decimals;
    int256 public answer;
    uint256 public updatedAt;
    uint256 public startedAt;

    constructor(uint8 d, int256 a) {
        decimals = d;
        set(a);
    }

    function set(int256 a) public {
        answer = a;
        updatedAt = block.timestamp;
    }

    function setRaw(int256 a, uint256 started, uint256 updated) external {
        answer = a;
        startedAt = started;
        updatedAt = updated;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, answer, startedAt, updatedAt, 1);
    }
}

/// Swaps at oracle-implied rate times `qualityBps`/10000. Modes simulate a misbehaving venue.
contract MockAdapter is ISwapAdapter {
    enum Mode { Honest, Reenter }

    mapping(address => uint256) public usdPrice; // 18 decimals
    uint256 public qualityBps = 10_000;
    Mode public mode;
    address public vault;
    IERC20 public base;

    function setPrice(address t, uint256 p) external { usdPrice[t] = p; }
    function setQuality(uint256 q) external { qualityBps = q; }
    function setReenter(address v, IERC20 b) external { mode = Mode.Reenter; vault = v; base = b; }

    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256) external returns (uint256 out) {
        IERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn);
        if (mode == Mode.Reenter) {
            base.approve(vault, type(uint256).max);
            IERC4626(vault).deposit(1e6, address(this));
        }
        uint8 di = ERC20(tokenIn).decimals();
        uint8 dout = ERC20(tokenOut).decimals();
        uint256 usd = amountIn * usdPrice[tokenIn] / 10 ** di;
        out = usd * 10 ** dout / usdPrice[tokenOut] * qualityBps / 10_000;
        MockERC20(tokenOut).mint(msg.sender, out);
    }
}

/// Demo-only feed for testnets that have no Chainlink: a fixed price that always reads as just updated.
/// Clearly not an oracle; it lets the real vault rules run on a chain without real prices.
contract DemoFeed is AggregatorV3Interface {
    uint8 public immutable decimals;
    int256 public immutable answer;

    constructor(uint8 d, int256 a) {
        decimals = d;
        answer = a;
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (1, answer, block.timestamp, block.timestamp, 1);
    }
}
