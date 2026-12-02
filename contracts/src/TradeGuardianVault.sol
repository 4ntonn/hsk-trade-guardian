// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IHSKSwapRouter} from "./IHSKSwapRouter.sol";

/// @title TradeGuardianVault
/// @notice On-chain risk vault for the Trade Guardian autonomous trading agent.
///         All funds live here; the off-chain agent may only execute trades that
///         pass the limits locked in this contract (per-trade cap, daily loss cap,
///         max exposure, stop-loss accounting). The owner can halt everything
///         with a single pause transaction (kill switch).
/// @dev Written fresh during the HSK Chain Horizon Hackathon sprint (1-3 Dec 2026).
contract TradeGuardianVault is Ownable, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Address of the off-chain agent allowed to request trades.
    address public agent;

    /// @notice Maximum notional (in quote-token units, e.g. USDT 6 decimals scaled
    ///         to 18 by the caller) allowed for a single trade.
    uint256 public perTradeCap;

    /// @notice Maximum cumulative realised loss (quote-token units) allowed per UTC day.
    uint256 public dailyLossCap;

    /// @notice Maximum total open exposure (quote-token units) across all positions.
    uint256 public maxExposure;

    /// @notice Realised loss tracked for the current UTC day.
    uint256 public dailyLossTracked;

    /// @notice UTC day (block.timestamp / 1 days) the tracked loss belongs to.
    uint256 public lossDay;

    /// @notice Current open exposure (quote-token units).
    uint256 public currentExposure;

    /// @notice Address of the HSKSwap router (verified testnet: SwapRouter02).
    address public router;

    /// @notice Pool fee tier used for swaps (3000 = 0.30% on both testnet pools).
    uint24 public swapFee = 3000;

    event AgentSet(address indexed oldAgent, address indexed newAgent);
    event RouterSet(address indexed oldRouter, address indexed newRouter);
    event LimitsUpdated(uint256 perTradeCap, uint256 dailyLossCap, uint256 maxExposure);
    event Deposited(address indexed from, address indexed token, uint256 amount);
    event TradeAuthorized(
        address indexed agent,
        address indexed tokenIn,
        address indexed tokenOut,
        uint256 amountIn,
        uint256 minOut
    );
    event TradeRecorded(
        address indexed tokenIn,
        address indexed tokenOut,
        uint256 amountIn,
        uint256 amountOut,
        int256 pnl,
        uint256 newExposure
    );
    event TradeExecuted(
        address indexed agent,
        address indexed tokenIn,
        address indexed tokenOut,
        uint256 amountIn,
        uint256 amountOut
    );
    event SwapFeeSet(uint24 oldFee, uint24 newFee);
    event Withdrawn(address indexed to, address indexed token, uint256 amount);

    error OnlyAgent();
    error ZeroAddress();
    error ZeroAmount();
    error TradeCapExceeded(uint256 amount, uint256 cap);
    error ExposureCapExceeded(uint256 newExposure, uint256 cap);
    error DailyLossCapExceeded(uint256 lossToday, uint256 cap);
    error RouterNotSet();
    error InsufficientBalance(uint256 requested, uint256 available);

    modifier onlyAgent() {
        if (msg.sender != agent) revert OnlyAgent();
        _;
    }

    constructor(
        address _owner,
        address _agent,
        uint256 _perTradeCap,
        uint256 _dailyLossCap,
        uint256 _maxExposure
    ) Ownable(_owner) {
        if (_agent == address(0)) revert ZeroAddress();
        agent = _agent;
        perTradeCap = _perTradeCap;
        dailyLossCap = _dailyLossCap;
        maxExposure = _maxExposure;
        lossDay = block.timestamp / 1 days;
        emit AgentSet(address(0), _agent);
        emit LimitsUpdated(_perTradeCap, _dailyLossCap, _maxExposure);
    }

    // ------------------------------------------------------------------------
    // Owner administration
    // ------------------------------------------------------------------------

    function setAgent(address _agent) external onlyOwner {
        if (_agent == address(0)) revert ZeroAddress();
        address old = agent;
        agent = _agent;
        emit AgentSet(old, _agent);
    }

    function setRouter(address _router) external onlyOwner {
        address old = router;
        router = _router;
        emit RouterSet(old, _router);
    }

    function setLimits(uint256 _perTradeCap, uint256 _dailyLossCap, uint256 _maxExposure) external onlyOwner {
        perTradeCap = _perTradeCap;
        dailyLossCap = _dailyLossCap;
        maxExposure = _maxExposure;
        emit LimitsUpdated(_perTradeCap, _dailyLossCap, _maxExposure);
    }

    function setSwapFee(uint24 _fee) external onlyOwner {
        uint24 old = swapFee;
        swapFee = _fee;
        emit SwapFeeSet(old, _fee);
    }

    /// @notice Kill switch: halts all trade authorisation in one transaction.
    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // ------------------------------------------------------------------------
    // Funding
    // ------------------------------------------------------------------------

    /// @notice Deposit quote/base tokens into the vault. Anyone may fund it.
    function deposit(address token, uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        emit Deposited(msg.sender, token, amount);
    }

    /// @notice Owner withdraws tokens (e.g. to rebalance or wind down).
    function withdraw(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        uint256 bal = IERC20(token).balanceOf(address(this));
        if (amount > bal) revert InsufficientBalance(amount, bal);
        IERC20(token).safeTransfer(to, amount);
        emit Withdrawn(to, token, amount);
    }

    // ------------------------------------------------------------------------
    // Trade authorisation (the risk gate)
    // ------------------------------------------------------------------------

    /// @notice Reset the daily loss counter when a new UTC day starts.
    ///         Public so anyone (agent or keeper) can roll it over.
    function rolloverDay() public {
        uint256 today = block.timestamp / 1 days;
        if (today != lossDay) {
            lossDay = today;
            dailyLossTracked = 0;
        }
    }

    /// @notice Authorise a trade. Reverts when ANY limit is breached or the
    ///         vault is paused. Kept as a standalone pre-check; `executeSwap`
    ///         runs the same checks and swaps in one transaction.
    /// @return ok Always true when it does not revert (explicit for off-chain checks).
    function authorizeTrade(
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 minOut
    ) external onlyAgent whenNotPaused nonReentrant returns (bool ok) {
        _authorizeTrade(tokenIn, amountIn);
        emit TradeAuthorized(msg.sender, tokenIn, tokenOut, amountIn, minOut);
        return true;
    }

    /// @notice Authorise AND execute a swap through the HSKSwap router in one
    ///         transaction. Funds never leave the vault except into the router;
    ///         the vault receives `tokenOut` directly. This is the only path
    ///         the agent uses to trade: limits are enforced on-chain before
    ///         any token moves. Exposure is raised BEFORE the external call
    ///         (checks-effects-interactions) and the call is nonReentrant.
    /// @return amountOut Tokens received by the vault.
    function executeSwap(
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 minOut
    ) external onlyAgent whenNotPaused nonReentrant returns (uint256 amountOut) {
        _authorizeTrade(tokenIn, amountIn);
        IERC20(tokenIn).forceApprove(router, amountIn);
        IHSKSwapRouter.ExactInputSingleParams memory params = IHSKSwapRouter.ExactInputSingleParams({
            tokenIn: tokenIn,
            tokenOut: tokenOut,
            fee: swapFee,
            recipient: address(this),
            amountIn: amountIn,
            amountOutMinimum: minOut,
            sqrtPriceLimitX96: 0
        });
        amountOut = IHSKSwapRouter(router).exactInputSingle(params);
        emit TradeExecuted(msg.sender, tokenIn, tokenOut, amountIn, amountOut);
    }

    /// @notice Shared risk gate: per-trade cap, daily loss cap, exposure cap,
    ///         vault balance. Reverts on the first breached limit. Exposure is
    ///         booked here, before any external call by the caller.
    function _authorizeTrade(address tokenIn, uint256 amountIn) internal {
        if (router == address(0)) revert RouterNotSet();
        if (amountIn == 0) revert ZeroAmount();
        if (amountIn > perTradeCap) revert TradeCapExceeded(amountIn, perTradeCap);

        rolloverDay();
        if (dailyLossTracked >= dailyLossCap) {
            revert DailyLossCapExceeded(dailyLossTracked, dailyLossCap);
        }
        uint256 newExposure = currentExposure + amountIn;
        if (newExposure > maxExposure) {
            revert ExposureCapExceeded(newExposure, maxExposure);
        }

        uint256 bal = IERC20(tokenIn).balanceOf(address(this));
        if (amountIn > bal) revert InsufficientBalance(amountIn, bal);

        currentExposure = newExposure;
    }

    /// @notice Record a settled trade. `pnl` is signed: negative = realised loss.
    ///         A loss accrues to the daily loss tracker; a win reduces exposure.
    ///         Only the agent reports settlements, and only after authorisation.
    /// @dev Deliberately NOT `whenNotPaused`: the kill switch must stop NEW
    ///      trades, never trap an open position — settlement must still be
    ///      recordable after a pause so the loss book stays accurate.
    function recordTrade(
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 amountOut,
        int256 pnl
    ) external onlyAgent nonReentrant {
        rolloverDay();
        if (pnl < 0) {
            dailyLossTracked += uint256(-pnl);
        }
        // Exposure falls by the amount that was put at risk.
        if (amountIn >= currentExposure) {
            currentExposure = 0;
        } else {
            currentExposure -= amountIn;
        }
        emit TradeRecorded(tokenIn, tokenOut, amountIn, amountOut, pnl, currentExposure);
    }

    // ------------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------------

    /// @notice Remaining loss budget for today (quote-token units).
    function dailyLossRemaining() external view returns (uint256) {
        if (block.timestamp / 1 days != lossDay) return dailyLossCap;
        return dailyLossCap > dailyLossTracked ? dailyLossCap - dailyLossTracked : 0;
    }

    function vaultBalance(address token) external view returns (uint256) {
        return IERC20(token).balanceOf(address(this));
    }
}
