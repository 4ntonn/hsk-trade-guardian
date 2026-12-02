// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {TradeGuardianVault} from "../src/TradeGuardianVault.sol";
import {IHSKSwapRouter} from "../src/IHSKSwapRouter.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Plain mintable ERC20 used as both sides of a mock swap.
contract MockToken is ERC20 {
    uint8 private immutable _dec;

    constructor(string memory name_, string memory sym_, uint8 dec_) ERC20(name_, sym_) {
        _dec = dec_;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice Stand-in for SwapRouter02: swaps at a fixed rate (rateBps / 10000),
///         pulls tokenIn via transferFrom and pays tokenOut from its own balance.
///         Reverts on slippage exactly like a real V3 router would.
contract MockRouter {
    uint256 public rateBps = 10_000; // 1:1 by default

    function setRate(uint256 r) external {
        rateBps = r;
    }

    function exactInputSingle(IHSKSwapRouter.ExactInputSingleParams calldata p)
        external
        payable
        returns (uint256 amountOut)
    {
        amountOut = (p.amountIn * rateBps) / 10_000;
        require(amountOut >= p.amountOutMinimum, "slippage");
        IERC20(p.tokenIn).transferFrom(msg.sender, address(this), p.amountIn);
        IERC20(p.tokenOut).transfer(p.recipient, amountOut);
    }
}

contract TradeGuardianVaultExecuteTest is Test {
    TradeGuardianVault vault;
    MockToken tokenIn; // 6 decimals, like tUSDT
    MockToken tokenOut; // 6 decimals
    MockRouter router;
    address owner = address(0xA11CE);
    address agent = address(0xA6E17);
    address stranger = address(0x57A6E);

    uint256 constant U = 1e6;
    uint256 constant PER_TRADE_CAP = 100 * U;
    uint256 constant DAILY_LOSS_CAP = 50 * U;
    uint256 constant MAX_EXPOSURE = 200 * U;

    function setUp() public {
        tokenIn = new MockToken("Mock USDT", "mUSDT", 6);
        tokenOut = new MockToken("Mock WHSK", "mWHSK", 6);
        router = new MockRouter();
        vault = new TradeGuardianVault(owner, agent, PER_TRADE_CAP, DAILY_LOSS_CAP, MAX_EXPOSURE);
        vm.prank(owner);
        vault.setRouter(address(router));
        // Fund the vault with 10_000 tokenIn; fund the router with 10_000 tokenOut.
        tokenIn.mint(address(vault), 10_000 * U);
        tokenOut.mint(address(router), 10_000 * U);
    }

    function testExecuteSwapHappyPath() public {
        vm.prank(agent);
        uint256 out = vault.executeSwap(address(tokenIn), address(tokenOut), 50 * U, 1);
        assertEq(out, 50 * U);
        assertEq(vault.currentExposure(), 50 * U);
        assertEq(tokenIn.balanceOf(address(vault)), 9_950 * U);
        assertEq(tokenOut.balanceOf(address(vault)), 50 * U);
    }

    function testExecuteSwapRejectsOversizeTrade() public {
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(TradeGuardianVault.TradeCapExceeded.selector, 101 * U, PER_TRADE_CAP)
        );
        vault.executeSwap(address(tokenIn), address(tokenOut), 101 * U, 1);
        // No funds moved, no exposure booked.
        assertEq(vault.currentExposure(), 0);
        assertEq(tokenIn.balanceOf(address(vault)), 10_000 * U);
    }

    function testExecuteSwapRejectsWhenPausedKillSwitch() public {
        vm.prank(owner);
        vault.pause();
        vm.prank(agent);
        vm.expectRevert();
        vault.executeSwap(address(tokenIn), address(tokenOut), 10 * U, 1);
    }

    function testExecuteSwapOnlyAgent() public {
        vm.prank(stranger);
        vm.expectRevert(TradeGuardianVault.OnlyAgent.selector);
        vault.executeSwap(address(tokenIn), address(tokenOut), 10 * U, 1);
    }

    function testExecuteSwapRejectsSlippage() public {
        // Router at 1:1; demanding more out than the rate gives must revert.
        vm.prank(agent);
        vm.expectRevert("slippage");
        vault.executeSwap(address(tokenIn), address(tokenOut), 50 * U, 51 * U);
        assertEq(vault.currentExposure(), 0);
    }

    function testExecuteSwapRejectsInsufficientBalance() public {
        // Drain the vault first: withdraw everything as owner, then trade.
        vm.prank(owner);
        vault.withdraw(address(tokenIn), owner, 10_000 * U);
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(TradeGuardianVault.InsufficientBalance.selector, 10 * U, 0)
        );
        vault.executeSwap(address(tokenIn), address(tokenOut), 10 * U, 1);
    }

    function testRecordTradeAllowedWhilePaused() public {
        // Open a position, then hit the kill switch: settlement must still record.
        vm.prank(agent);
        vault.executeSwap(address(tokenIn), address(tokenOut), 50 * U, 1);
        vm.prank(owner);
        vault.pause();
        vm.prank(agent);
        vault.recordTrade(address(tokenIn), address(tokenOut), 50 * U, 40 * U, -int256(10 * U));
        assertEq(vault.dailyLossTracked(), 10 * U);
        assertEq(vault.currentExposure(), 0);
    }

    function testDailyLossCapBlocksNextSwapAfterLoss() public {
        // Lose the full daily budget on one trade; the next swap is refused on-chain.
        vm.prank(agent);
        vault.executeSwap(address(tokenIn), address(tokenOut), 50 * U, 1);
        vm.prank(agent);
        vault.recordTrade(address(tokenIn), address(tokenOut), 50 * U, 0, -int256(50 * U));
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(TradeGuardianVault.DailyLossCapExceeded.selector, 50 * U, DAILY_LOSS_CAP)
        );
        vault.executeSwap(address(tokenIn), address(tokenOut), 10 * U, 1);
    }

    function testExposureCapBlocksSwap() public {
        vm.prank(agent);
        vault.executeSwap(address(tokenIn), address(tokenOut), 100 * U, 1);
        vm.prank(agent);
        vault.executeSwap(address(tokenIn), address(tokenOut), 100 * U, 1);
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(TradeGuardianVault.ExposureCapExceeded.selector, 201 * U, MAX_EXPOSURE)
        );
        vault.executeSwap(address(tokenIn), address(tokenOut), 1 * U, 1);
    }

    function testRoundTripBuyThenSell() public {
        // BUY tokenOut with tokenIn, then SELL tokenOut back: vault ends with
        // tokenIn again (minus a 2% adverse move simulated by the router rate).
        vm.prank(agent);
        uint256 bought = vault.executeSwap(address(tokenIn), address(tokenOut), 50 * U, 1);
        assertEq(bought, 50 * U);

        // Router now pays 0.98 per unit on the way back.
        router.setRate(9_800);
        // For the sell leg the vault needs tokenOut balance (it has 50) and the
        // router needs tokenIn to pay out (fund it).
        tokenIn.mint(address(router), 10_000 * U);
        vm.prank(agent);
        uint256 sold = vault.executeSwap(address(tokenOut), address(tokenIn), 50 * U, 1);
        assertEq(sold, 49 * U);
        // Settle both legs (invariant: every executeSwap pairs with one
        // recordTrade): buy leg realised a loss of 1 unit, sell leg settled flat.
        vm.prank(agent);
        vault.recordTrade(address(tokenIn), address(tokenOut), 50 * U, 49 * U, -int256(1 * U));
        vm.prank(agent);
        vault.recordTrade(address(tokenOut), address(tokenIn), 50 * U, 49 * U, 0);
        assertEq(vault.dailyLossTracked(), 1 * U);
        assertEq(vault.currentExposure(), 0);
    }
}
