// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ISwapAdapter} from "../interfaces/ISwapAdapter.sol";

/// Uniswap v3 SwapRouter02 (no deadline field in the params struct).
interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

/// @title UniswapV3Adapter
/// @notice Swap venue for IndexVault: single-hop exact-input swaps through a Uniswap v3 pool whose fee tier the owner
///         picked for each pair. Pulls exactly `amountIn` from the caller and sends the output straight back to it.
///         Holds nothing between calls. The vault never trusts this contract: it measures its own balances and
///         enforces its oracle floor itself.
contract UniswapV3Adapter is ISwapAdapter, Ownable2Step {
    using SafeERC20 for IERC20;

    ISwapRouter02 public immutable router;
    mapping(bytes32 => uint24) public feeFor; // keccak(sorted pair) -> fee tier

    event PoolFeeSet(address indexed tokenA, address indexed tokenB, uint24 fee);

    error NoPool(address tokenIn, address tokenOut);

    constructor(ISwapRouter02 router_, address owner_) Ownable(owner_) {
        router = router_;
    }

    function _key(address a, address b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encode(a, b)) : keccak256(abi.encode(b, a));
    }

    function setPoolFee(address tokenA, address tokenB, uint24 fee) external onlyOwner {
        feeFor[_key(tokenA, tokenB)] = fee;
        emit PoolFeeSet(tokenA, tokenB, fee);
    }

    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut) external returns (uint256 out) {
        uint24 fee = feeFor[_key(tokenIn, tokenOut)];
        if (fee == 0) revert NoPool(tokenIn, tokenOut);
        IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amountIn);
        IERC20(tokenIn).forceApprove(address(router), amountIn);
        out = router.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams(tokenIn, tokenOut, fee, msg.sender, amountIn, minOut, 0)
        );
        IERC20(tokenIn).forceApprove(address(router), 0);
    }
}
