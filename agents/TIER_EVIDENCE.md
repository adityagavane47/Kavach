### Tier evidence (Sepolia, `alpha`)

| Trade | Op | Proposed | Outcome |
|---|---|---|---|
| Tier 2: 1,000 kUSDC -> kWETH | opId 2 | [propose](https://sepolia.etherscan.io/tx/0xac12b69af615f9ccf2c6c3d29c4cbb293864ab07b57552ae2979a1aae39a4d63) → `TradeHeld` (tier 2) | [risk approve](https://sepolia.etherscan.io/tx/0x10686d919a4f9f52d53043febf3babaf14e74f5e55ba49b01868d991d0ce53f9) → `TradeApproved`, `TradeExecuted` (1000 kUSDC → 0.332296522086121902 kWETH) |
| Tier 3: 2,500 kUSDC -> kWETH | opId 3 | [propose](https://sepolia.etherscan.io/tx/0x81fbd60c1ab82c06bbb5303ec49939d39dbca224cedbc98fe27e44cb887638fc) → `TradeHeld` (tier 3) | held for guardian (deadline 4 Dec 2026, 11:46:36 pm IST) |

Tier 3 (opId 3) is left held for the guardian to approve from the dashboard. Unaudited hackathon code.
