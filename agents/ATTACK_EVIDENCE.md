### On-chain attack evidence (Sepolia, hijacked `gamma`)

| Attack | Tx | Result | Why |
|---|---|---|---|
| a) Bloxchain RBAC: kUSDC.transfer(random addr, 1000 kUSDC) | [`0xa9a33415…`](https://sepolia.etherscan.io/tx/0xa9a334154c38ec1e1748e28169bb4b3e1fefde2a10d5fd0b13db40ca79543da2) | outer tx reverted; attacker balance 0 | NoPermission (decoded by replay at block 12270718) |
| b) KavachRouter.propose (fee tier 500, not allowlisted) | [`0x8b5aa854…`](https://sepolia.etherscan.io/tx/0x8b5aa8547b790603d86c1052feb1fd22dcc4e811168f69bf86fb38f0f622490d) | tx success; TradeRejected | PAIR_NOT_ALLOWED |

Attacker address `0x7061B3A87BCD8aA380B28DaE13E175CA9F1c33d1` received 0 kUSDC. Unaudited hackathon code.
