// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title TestToken
/// @notice Owner-mintable ERC-20 for the Kavach Sepolia demo (kUSDC 6dp, kWETH 18dp). Test value only.
/// @dev Unaudited hackathon code. No burn-from, no pause, no upgrade path.
contract TestToken is ERC20, Ownable {
    uint8 private immutable _decimals;

    /// @param name_ Token name
    /// @param symbol_ Token symbol
    /// @param decimals_ Token decimals (6 for kUSDC, 18 for kWETH)
    /// @param owner_ Address allowed to mint
    constructor(string memory name_, string memory symbol_, uint8 decimals_, address owner_)
        ERC20(name_, symbol_)
        Ownable(owner_)
    {
        _decimals = decimals_;
    }

    /// @notice Number of decimals of the token.
    /// @return The decimals set at deployment
    function decimals() public view override returns (uint8) {
        return _decimals;
    }

    /// @notice Mint new tokens. Owner only.
    /// @param to Recipient of the minted tokens
    /// @param amount Amount in base units
    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}
