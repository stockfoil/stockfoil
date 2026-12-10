// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// A swap venue wrapper the vault may route through. It pulls `amountIn` of `tokenIn`
/// from the caller (exact allowance) and sends `tokenOut` back to the caller.
/// The vault never trusts the return value: it measures its own balances before and after.
interface ISwapAdapter {
    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut) external returns (uint256 out);
}
