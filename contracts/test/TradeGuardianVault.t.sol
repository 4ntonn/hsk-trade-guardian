// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {TradeGuardianVault} from "../src/TradeGuardianVault.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract MockUSDT is ERC20 {
    constructor() ERC20("Mock USDT", "mUSDT") {
        _mint(msg.sender, 1_000_000 ether); // raw units; 6-decimal token, plenty for tests
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }
}

contract TradeGuardianVaultTest is Test {
    TradeGuardianVault vault;
    MockUSDT usdt;
    address owner = address(0xA11CE);
    address agent = address(0xA6E17);
    address stranger = address(0x57A6E);
    address router = address(0xB0B);

    uint256 constant U = 1e6; // mUSDT has 6 decimals; all caps/amounts are raw mUSDT units
    uint256 constant PER_TRADE_CAP = 100 * U;
    uint256 constant DAILY_LOSS_CAP = 50 * U;
    uint256 constant MAX_EXPOSURE = 200 * U;

    function setUp() public {
        usdt = new MockUSDT();
        vault = new TradeGuardianVault(owner, agent, PER_TRADE_CAP, DAILY_LOSS_CAP, MAX_EXPOSURE);
        vm.prank(owner);
        vault.setRouter(router);
        // Fund the vault with 10_000 mUSDT (6 decimals -> 10_000 * 1e6).
        usdt.transfer(address(vault), 10_000 * 1e6);
    }

    function testAuthorizeTradeWithinLimits() public {
        vm.prank(agent);
        bool ok = vault.authorizeTrade(address(usdt), address(0xBEEF), 50 * U, 1);
        assertTrue(ok);
        assertEq(vault.currentExposure(), 50 * U);
    }

    function testPerTradeCapRejectsOversizeTrade() public {
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(
                TradeGuardianVault.TradeCapExceeded.selector, 101 * U, PER_TRADE_CAP
            )
        );
        vault.authorizeTrade(address(usdt), address(0xBEEF), 101 * U, 1);
    }

    function testPerTradeCapBoundaryExactlyAtCapPasses() public {
        vm.prank(agent);
        bool ok = vault.authorizeTrade(address(usdt), address(0xBEEF), PER_TRADE_CAP, 1);
        assertTrue(ok);
    }

    function testExposureCapRejectsSecondTradeOverMax() public {
        vm.prank(agent);
        vault.authorizeTrade(address(usdt), address(0xBEEF), 100 * U, 1);
        vm.prank(agent);
        vault.authorizeTrade(address(usdt), address(0xBEEF), 100 * U, 1);
        // Third trade of any size would push exposure past 200.
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(
                TradeGuardianVault.ExposureCapExceeded.selector, 201 * U, MAX_EXPOSURE
            )
        );
        vault.authorizeTrade(address(usdt), address(0xBEEF), 1 * U, 1);
    }

    function testDailyLossCapRejectsTradeAfterLosses() public {
        vm.prank(agent);
        vault.authorizeTrade(address(usdt), address(0xBEEF), 50 * U, 1);
        // Settle with a 50-unit loss -> daily loss budget fully consumed.
        vm.prank(agent);
        vault.recordTrade(address(usdt), address(0xBEEF), 50 * U, 0, -int256(50 * U));
        assertEq(vault.dailyLossTracked(), 50 * U);
        assertEq(vault.dailyLossRemaining(), 0);

        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(
                TradeGuardianVault.DailyLossCapExceeded.selector, 50 * U, DAILY_LOSS_CAP
            )
        );
        vault.authorizeTrade(address(usdt), address(0xBEEF), 10 * U, 1);
    }

    function testDailyLossResetsNextDay() public {
        vm.prank(agent);
        vault.authorizeTrade(address(usdt), address(0xBEEF), 50 * U, 1);
        vm.prank(agent);
        vault.recordTrade(address(usdt), address(0xBEEF), 50 * U, 0, -int256(50 * U));

        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(agent);
        bool ok = vault.authorizeTrade(address(usdt), address(0xBEEF), 10 * U, 1);
        assertTrue(ok);
        assertEq(vault.dailyLossTracked(), 0);
    }

    function testPauseBlocksTradesKillSwitch() public {
        vm.prank(owner);
        vault.pause();
        assertTrue(vault.paused());

        vm.prank(agent);
        vm.expectRevert();
        vault.authorizeTrade(address(usdt), address(0xBEEF), 10 * U, 1);

        vm.prank(owner);
        vault.unpause();
        vm.prank(agent);
        bool ok = vault.authorizeTrade(address(usdt), address(0xBEEF), 10 * U, 1);
        assertTrue(ok);
    }

    function testOnlyAgentCanAuthorize() public {
        vm.prank(stranger);
        vm.expectRevert(TradeGuardianVault.OnlyAgent.selector);
        vault.authorizeTrade(address(usdt), address(0xBEEF), 10 * U, 1);
    }

    function testOnlyOwnerCanPause() public {
        vm.prank(agent);
        vm.expectRevert();
        vault.pause();
    }

    function testWinningTradeReducesExposure() public {
        vm.prank(agent);
        vault.authorizeTrade(address(usdt), address(0xBEEF), 50 * U, 1);
        vm.prank(agent);
        vault.recordTrade(address(usdt), address(0xBEEF), 50 * U, 60 * U, int256(10 * U));
        assertEq(vault.currentExposure(), 0);
        assertEq(vault.dailyLossTracked(), 0);
    }

    function testTradeWithoutRouterReverts() public {
        TradeGuardianVault fresh = new TradeGuardianVault(owner, agent, PER_TRADE_CAP, DAILY_LOSS_CAP, MAX_EXPOSURE);
        vm.prank(agent);
        vm.expectRevert(TradeGuardianVault.RouterNotSet.selector);
        fresh.authorizeTrade(address(usdt), address(0xBEEF), 10 * U, 1);
    }

    function testDepositAndWithdraw() public {
        usdt.approve(address(vault), 100 * 1e6);
        vault.deposit(address(usdt), 100 * 1e6);
        assertEq(vault.vaultBalance(address(usdt)), 10_100 * 1e6);

        vm.prank(owner);
        vault.withdraw(address(usdt), owner, 100 * 1e6);
        assertEq(usdt.balanceOf(owner), 100 * 1e6);
    }
}
