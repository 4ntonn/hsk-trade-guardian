// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IHSKSwapRouter
/// @notice Minimal interface for the HSKSwap SwapRouter02 (Uniswap V3 fork).
///         The testnet router address is still TBD (research in progress);
///         the vault stores it via `setRouter` once verified on the explorer.
///         Until then the agent uses the fallback constant-product AMM
///         (see `contracts/src/FallbackAMM.sol`, Day 2) or a quote-only stub.
interface IHSKSwapRouter {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    /// @notice Swap an exact amount of tokenIn for as much tokenOut as possible.
    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);

    /// @notice Quote the output of an exact-input swap (via QuoterV2 in production;
    ///         kept here so the agent has one call surface for both paths).
    function quoteExactInputSingle(
        address tokenIn,
        address tokenOut,
        uint24 fee,
        uint256 amountIn,
        uint160 sqrtPriceLimitX96
    ) external returns (uint256 amountOut);
}
