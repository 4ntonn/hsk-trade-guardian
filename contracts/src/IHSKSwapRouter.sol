// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IHSKSwapRouter
/// @notice Minimal interface for the HSKSwap SwapRouter02 (Uniswap V3 fork).
///         Testnet router (verified on explorer): 0xa6914E66690c6794244B5f66a09eAEbf66254237.
///         Quotes go through QuoterV2 (off-chain, see agent/src/price.ts),
///         never through this interface.
interface IHSKSwapRouter {
    /// HSKSwap's struct has NO `deadline` field (unlike stock Uniswap V3):
    /// verified against the deployed router's ABI + bytecode on
    /// testnet-explorer (selector 0x04e45aaf). Stock 8-field struct reverts.
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    /// @notice Swap an exact amount of tokenIn for as much tokenOut as possible.
    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}
