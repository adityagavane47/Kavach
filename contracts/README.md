# Kavach contracts

Foundry project for Kavach's on-chain rules: `KavachRouter`, `FleetCap`, `Config`, test tokens and their tests.
Unaudited hackathon code on Ethereum Sepolia (chain id 11155111).

## Value path

```
trader Bloxchain account ──propose()──▶ KavachRouter ──exactInputSingle(recipient = account)──▶ Uniswap v3 SwapRouter02 ──▶ kUSDC/kWETH 0.3% pool
                                          │
                                          ├─ Config: pause / freeze / trader + pair allowlists / position caps / s_max / tiers
                                          ├─ TwapOracle: 30-min TWAP from pool.observe() → minOut floor and notional
                                          └─ FleetCap.consume(notional): one cap for the whole fleet, sliding 24h window
```

## Contracts

| File | What it does |
|---|---|
| `src/KavachRouter.sol` | The only path for value. No recipient parameter: output always goes to the calling account. Tiers by notional: below T1 executes now; T1 to T2 is held for risk; above T2 is held for the guardian. Held trades are re-checked at execution and expire after `holdPeriod`. Rejected proposals do not revert: they emit `TradeRejected` and bump a per-account counter, and 3 counted rejections within 10 minutes freeze the account on-chain. `recall` (guardian only) sends funds only to `Config.treasury`. Deployed with CREATE2 at a fixed salt. |
| `src/Config.sol` | Fleet rules, owned by the treasury Bloxchain account. Every change goes through Config's **own** time-lock (queue → 24h → execute, 7-day grace), independent of Bloxchain's meta-tx path. Guardian or owner can cancel. Pause and freeze are instant; unpause and unfreeze are time-locked. At most 32 pending changes, so a stolen owner key cannot flood the queue until the guardian's cancel runs out of gas. `bound()` returns B, taking the worst case of any pending change, and flags pending router/treasury/owner/guardian swaps. |
| `src/FleetCap.sol` | One notional cap shared by all trader accounts over an **exact sliding** 24h window. At every `consume`, usage in (now − 24h, now] stays ≤ cap, so any 24h interval sees ≤ C_fleet. A fixed daily window would allow 2× around midnight. |
| `src/lib/KavachChecks.sol` | Pure check functions, no storage reads (portable to a Zodiac Roles custom condition): `validate`, `effectiveMinOut`, `tierOf`, `withinPositionCap`, `lossBound`. |
| `src/lib/TwapOracle.sol` | Mean tick from `observe([window, 0])`, priced with Uniswap's `OracleLibrary.getQuoteAtTick`. |
| `src/tokens/TestToken.sol` | Owner-mintable ERC-20 (kUSDC 6dp, kWETH 18dp). |

### Loss bound

`B(T) = C_fleet × ceil(T / W) × (s_max + f_pool)`. With the defaults (10,000 kUSDC per 24h, s_max 1%, 0.3% pool, T = 24h), B = **130 kUSDC**. `Config.bound()` computes it on-chain.

### Pre-provisioned agent slot

`delta` is registered at deploy time as a **pre-provisioned agent slot**: an inactive, unfunded trader account. Before activation, the router rejects its proposals as `NOT_TRADER`.

The guardian can activate it instantly with `Config.activate(delta)`. Activation only flips that slot to an active trader. It raises no cap, adds no pair or target, and changes no Config value. The fleet cap is shared, so **B is unchanged** (`test_slot_activationLeavesBoundUnchanged`, `test_deltaSlot_inactiveThenActivated`).

Activation needs no time-lock because the slot was approved in the deploy-time configuration. Adding any *other* trader still goes through the 24h queue. The slot starts unfunded: it can trade only after the owner allocates tokens to it and it approves the router for exactly that amount.

## Uniswap integration (exact lines)

- Swap: `src/KavachRouter.sol:269`, `SwapRouter02.exactInputSingle` with `recipient: op.account` (line 274), output verified by balance delta (line 280)
- TWAP: `src/lib/TwapOracle.sol:27` (`pool.observe`) and `:49` (`OracleLibrary.getQuoteAtTick`); used at `src/KavachRouter.sol:246`, minOut floor at `:260`
- Pool resolution and verification via the factory: `src/Config.sol:424` (`uniswapFactory.getPool`)
- Pool setup: `script/DeployTokensAndPool.s.sol:89` (`createAndInitializePoolIfNecessary`), `:108` (`NonfungiblePositionManager.mint`, full range), `:99` (`increaseObservationCardinalityNext(100)`)

Addresses (Uniswap docs, Sepolia): factory `0x0227628f…DaC1c`, NonfungiblePositionManager `0x1238536…cDA52`, SwapRouter02 `0x3bFA476…Ae48E`; full list in `config/sepolia.json`.
The oracle and tick math come from Uniswap's official `0.8` branches of `v3-core` / `v3-periphery` (GPL-2.0-or-later).

## Deploy order

1. `script/DeployTokensAndPool.s.sol`: kUSDC, kWETH, pool, liquidity, observation cardinality. **Done:** block 12264448.
2. Bloxchain accounts (`script/bloxchain/`, TypeScript, not yet written): treasury, alpha, gamma, delta. Writes `deployments/11155111-accounts.json` (`treasury, alpha, gamma, delta, guardian, risk`).
3. `script/DeployCore.s.sol`: predicts the CREATE2 router address, deploys `Config(router = predicted)`, deploys `FleetCap`, CREATE2-deploys the router through `0x4e59b448…956C`, then calls `initialize`.
4. `node script/export-shared.mjs`: writes `shared/addresses.json` and `shared/abis/`.

## Known limitations

- **Standing allowance.** Each trader account gives KavachRouter a standing ERC-20 allowance per token equal to that token's position cap, so `recall` can return swap proceeds as well as the original allocation. A bug in KavachRouter could therefore pull up to the position cap of each token from each trader account. The router has no other way to move these funds: swaps pay only the account itself (balance-delta checked), and `recall` pays only `Config.treasury`, guardian only. Changing the router address in Config does not move these allowances; a new router needs fresh approvals through Bloxchain (owner signs, guardian submits).
- **Thin test pool.** A 30-min TWAP on a test pool is cheaper to move than on mainnet (assumption 4).
- **Unaudited** hackathon code; B assumes these contracts are correct.

## Commands

```bash
forge build && forge test -vvv
forge test --match-contract Invariant -vv           # prints campaign metrics (executions, max 24h notional/loss)
SEPOLIA_RPC=... forge test --match-path 'test/fork/*' -vv   # real Uniswap on a Sepolia fork
```

## Tests

- Unit tests for every check (`test/*.t.sol`).
- Invariant `test/invariant/FleetInvariant.t.sol`, under fuzzed agent, risk, guardian, stolen-owner and attacker actions, including correlated bursts and time-locked unfreezes. In every 24h window, fleet loss ≤ B and notional ≤ C_fleet. The attacker's balance stays 0, and no token leaves the known fleet holders. Rules never change before the time-lock. The router holds nothing.
  - Mutation checks: disabling both cap layers broke the notional invariant. Sending swap output to the approver and removing the balance check broke the exfiltration invariant.
- Fork tests (`test/fork/`) run the deploy scripts and real swaps against Sepolia Uniswap.
