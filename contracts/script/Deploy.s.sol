// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {TradeGuardianVault} from "../src/TradeGuardianVault.sol";

/// @notice Deploy TradeGuardianVault to HSK Chain testnet (chain 133).
/// @dev Run: forge script script/Deploy.s.sol --rpc-url hsk_testnet --broadcast
///      Requires: OWNER, AGENT env vars; deployer key via --private-key (testnet only).
contract Deploy is Script {
    function run() external returns (TradeGuardianVault) {
        address owner = vm.envAddress("OWNER");
        address agent = vm.envAddress("AGENT");
        address router = vm.envAddress("ROUTER"); // 0xa6914E66690c6794244B5f66a09eAEbf66254237
        uint256 perTradeCap = vm.envUint("PER_TRADE_CAP");
        uint256 dailyLossCap = vm.envUint("DAILY_LOSS_CAP");
        uint256 maxExposure = vm.envUint("MAX_EXPOSURE");

        vm.startBroadcast();
        TradeGuardianVault vault = new TradeGuardianVault(owner, agent, perTradeCap, dailyLossCap, maxExposure);
        vault.setRouter(router);
        vm.stopBroadcast();

        console.log("TradeGuardianVault deployed:", address(vault));
        console.log("owner:", owner);
        console.log("agent:", agent);
        console.log("router:", router);
        return vault;
    }
}
