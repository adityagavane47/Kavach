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

Activation needs no time-lock because the slot was approved in the deploy-time configuration. Adding any *other* trader still goes through the 24h queue. The slot is fully configured at setup (its Bloxchain signer and relayer roles, router approvals = position caps) but holds no tokens. Spawning delta is `Config.activate(delta)` plus its ENS subname; no Bloxchain change is needed. It trades only once the owner allocates tokens to it.

## Uniswap integration (exact lines)

- Swap: `src/KavachRouter.sol:269`, `SwapRouter02.exactInputSingle` with `recipient: op.account` (line 274), output verified by balance delta (line 280)
- TWAP: `src/lib/TwapOracle.sol:27` (`pool.observe`) and `:49` (`OracleLibrary.getQuoteAtTick`); used at `src/KavachRouter.sol:246`, minOut floor at `:260`
- Pool resolution and verification via the factory: `src/Config.sol:424` (`uniswapFactory.getPool`)
- Pool setup: `script/DeployTokensAndPool.s.sol:89` (`createAndInitializePoolIfNecessary`), `:108` (`NonfungiblePositionManager.mint`, full range), `:99` (`increaseObservationCardinalityNext(100)`)

Addresses (Uniswap docs, Sepolia): factory `0x0227628f…DaC1c`, NonfungiblePositionManager `0x1238536…cDA52`, SwapRouter02 `0x3bFA476…Ae48E`; full list in `config/sepolia.json`.
The oracle and tick math come from Uniswap's official `0.8` branches of `v3-core` / `v3-periphery` (GPL-2.0-or-later).

## Deploy order

1. `script/DeployTokensAndPool.s.sol`: kUSDC, kWETH, pool, liquidity, observation cardinality. **Done:** block 12264448.
2. `script/bloxchain/setup.ts accounts`: clones treasury, alpha, gamma, delta from the official Bloxchain `BasicFactory` (deterministic index 0..3; owner = owner EOA, broadcaster = guardian, 24h time-lock). Writes `deployments/11155111-accounts.json`.
3. `script/DeployCore.s.sol`: predicts the CREATE2 router address, deploys `Config(router = predicted)`, deploys `FleetCap`, CREATE2-deploys the router through `0x4e59b448…956C`, then calls `initialize`.
4. `script/bloxchain/setup.ts configure`: guard batch, role batch and router approvals on every account (below).
5. `node script/export-shared.mjs`: writes `shared/addresses.json` and `shared/abis/`.

## Bloxchain accounts (`script/bloxchain/setup.ts`)

Every configuration change is a meta-tx that the **owner signs** and the **guardian (broadcaster) submits**. Both steps read chain state first and send only what is missing, so re-running is safe. A re-run of `configure` also tops each allowance back up to the position cap after trades have used it.

| Account | Registered + whitelisted | Roles and grants |
|---|---|---|
| alpha, gamma, delta | `KavachRouter.propose(Trade)` → router only; `approve(address,uint256)` → kUSDC, kWETH only | `KAVACH_TRADER` (agent EOA, 1 wallet): may **sign** propose only. `KAVACH_RELAYER` (relayer EOA): may **submit** propose only. OWNER signs + BROADCASTER submits `approve` (allowance = position cap). |
| treasury | `Config.queueChange`, `Config.cancelChange` → Config only | OWNER signs + BROADCASTER submits. Config's own 24h time-lock still applies to every queued change. |

Nothing else is registered, granted or whitelisted. There is no `transfer`, no native-ETH transfer grant, and no attached-payment recipient. `configure` ends by reading everything back and fails on any extra permission or whitelist target.

The local dry run (Anvil fork of Sepolia, dev accounts unlocked, no keys) also runs `demo`. The allowed action: the alpha agent signs `propose(100 kUSDC → kWETH)`, the relayer submits it, and the trade executes. Refused actions:

| Attempt | Refused with |
|---|---|
| agent signs `kUSDC.transfer(attacker)` | `NoPermission` |
| agent signs `SwapRouter02.exactInputSingle(recipient = attacker)` | `ResourceNotFound` (selector not registered) |
| agent signs `propose` aimed at the attacker | `TargetNotWhitelisted` |
| agent signs `propose` carrying 1 wei | inner call FAILED; the account's ETH is unchanged |
| agent signs `kUSDC.approve(attacker, max)` | `NoPermission` |
| gamma's key signs for the alpha account | `SignerNotAuthorized` |
| relayer submits an owner-signed role batch | `NoPermission` (only the broadcaster may) |

Measured gas on the fork:

| Operation | Gas |
|---|---|
| `cloneBlox` | 76.7M (sent with 100M) |
| guard batch | about 10M |
| trader role batch | about 18M |
| `approve` via `requestAndApproveExecution` | about 1.4M outer, 128k inner |
| `propose` via `requestAndApproveExecution` | about 2.7–3.2M outer, about 1M inner |

Agents should sign propose meta-txs with an inner `gasLimit` of 3M and operationType `keccak256("KAVACH_PROPOSE")`.

```bash
# all commands from contracts/;  S="npx --prefix script/bloxchain tsx script/bloxchain/setup.ts"
(cd script/bloxchain && npm ci)

# local dry run: Anvil fork of Sepolia (dev accounts unlocked, no keys)
anvil --fork-url $SEPOLIA_RPC &
mkdir -p deployments/local && cp deployments/11155111-tokens-pool.json deployments/local/
$S accounts                                     # writes deployments/local/
KAVACH_DEPLOYMENTS_DIR=deployments/local forge script script/DeployCore.s.sol \
  --rpc-url http://127.0.0.1:8545 --unlocked --sender 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 --broadcast
rm -rf broadcast/DeployCore.s.sol cache/DeployCore.s.sol   # fork shares chain id 11155111: drop its records
$S configure && $S demo

# Sepolia (addresses only in env; owner/guardian keys come from the Foundry keystores, passwords prompted)
export SEPOLIA_RPC=... GUARDIAN_ADDRESS=... RECOVERY_ADDRESS=... RISK_ADDRESS=... RELAYER_ADDRESS=... \
       ALPHA_SIGNER=... GAMMA_SIGNER=... DELTA_SIGNER=...
$S accounts  --network sepolia --dry-run        # read-only: predicted addresses + gas price
$S accounts  --network sepolia                  # prints gas price, asks "yes", 4 clones
forge script script/DeployCore.s.sol --rpc-url sepolia --account owner --sender <owner> --broadcast --verify
$S configure --network sepolia --dry-run
$S configure --network sepolia                  # owner signs, guardian submits; asks "yes"

# starting balances (owner mints the test tokens; delta gets 0)
acct() { node -p "require('./deployments/11155111-accounts.json').$1"; }
KUSDC=$(node -p "require('./deployments/11155111-tokens-pool.json').kUSDC")
KWETH=$(node -p "require('./deployments/11155111-tokens-pool.json').kWETH")
cast send $KUSDC 'mint(address,uint256)' $(acct treasury) 50000000000 --rpc-url sepolia --account owner          # 50,000 kUSDC
cast send $KWETH 'mint(address,uint256)' $(acct treasury) 15000000000000000000 --rpc-url sepolia --account owner  # 15 kWETH
cast send $KUSDC 'mint(address,uint256)' $(acct alpha) 6000000000 --rpc-url sepolia --account owner              # 6,000 kUSDC
cast send $KUSDC 'mint(address,uint256)' $(acct gamma) 6000000000 --rpc-url sepolia --account owner              # 6,000 kUSDC

# gas: 0.05 Sepolia ETH each to the guardian (submits config meta-txs), relayer (submits proposes) and risk
for who in guardian relayer risk; do cast send $(acct $who) --value 0.05ether --rpc-url sepolia --account owner; done
```

alpha and gamma together hold 12,000 kUSDC, above the 10,000 kUSDC fleet cap, so demo step 4 (both firing at once are stopped by FleetCap) can actually hit the cap. Each balance stays under the 20,000 kUSDC position cap.

## Known limitations

- **Standing allowance.** Each trader account gives KavachRouter a standing ERC-20 allowance per token equal to that token's position cap, so `recall` can return swap proceeds as well as the original allocation. A bug in KavachRouter could therefore pull up to the position cap of each token from each trader account. The router has no other way to move these funds: swaps pay only the account itself (balance-delta checked), and `recall` pays only `Config.treasury`, guardian only. Changing the router address in Config does not move these allowances; a new router needs fresh approvals through Bloxchain (owner signs, guardian submits).
- **Two-person approve grant.** Owner + guardian together can set any allowance on kUSDC/kWETH from a trader account, as they can make any Bloxchain change through the instant meta-tx path. This is assumption 1: owner and guardian are not compromised together.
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
