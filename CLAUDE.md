# CLAUDE.md — Kavach

You are helping build **Kavach** for ETHGlobal Agentic Markets (solo builder, Dec 3 10 PM → Dec 6 midnight IST).
Read this whole file before doing anything. If a request conflicts with this file, stop and ask.

## What Kavach is

A bounded-loss control plane for AI agent fleets. AI agents trade on Uniswap, but every action passes on-chain
checks, one spending cap covers the whole fleet, rule changes are time-locked, and a guardian can freeze everything.

The product is one number, shown live:

> Max fleet loss in the next 24h: B — even if every agent key and the admin key are stolen.

Everything we build exists to make that number true. If a change could let value leave the fleet, skip the
time-lock, or exceed the fleet cap, it is a bug — stop and flag it.

### The loss bound

```
B(T) = C_fleet * ceil(T / W) * (s_max + f_pool)
```

- Exfiltration = 0 (recipient is always the agent's own account)
- Execution loss ≤ fleet notional cap × (max slippage + pool fee) per window, over the time-lock T
- Market exposure is capped separately by per-token position caps (not part of B)
- Defaults (testnet, set in Config): C_fleet = 10,000 kUSDC per W = 24h, s_max = 1%, f_pool = 0.3%, T = 24h → B = 130 kUSDC

Assumptions B depends on (never break these):
1. Owner and guardian are not compromised together; the guardian can pause within T.
2. Rule changes happen ONLY through the time-locked path — never via meta-transaction / broadcaster.
3. No agent path can reach `delegatecall` or an upgrade.
4. TWAP cannot move more than s_max within one observation window.
5. Our contracts are correct (unaudited hackathon code — say so, never claim "audited").

## Target prize tracks (all on Ethereum Sepolia, chain id 11155111)

- **ENS** — agents are ENSv2 subnames of `kavach.eth`, scoped writes via Enhanced Access Control, hire/fire via names, live demo with no hard-coded values.
- **Uniswap** — every trade is a real Uniswap v3 swap; README must point to exact contracts/lines; FEEDBACK.md required.
- **Bloxchain** — governed accounts via latest public `@bloxchain/contracts` + `@bloxchain/sdk` and official deployment addresses; demo shows an allowed and a rejected action on-chain.

Do NOT add: x402, mainnet, other chains, extra sponsors. ERC-8004 is used ONLY as an identity link for ENS (ENSIP-25), not as a feature.

## Repo layout and ownership

```
kavach/
├── CLAUDE.md      this file (human-owned)
├── shared/        FROZEN interfaces: abis/, addresses.json, events.ts — change only when the human asks
├── contracts/     Foundry: KavachRouter, FleetCap, Config, test tokens, tests
├── agents/        Node.js + TypeScript runtime: signer, alpha, gamma, risk, fire/spawn
├── ens/           TypeScript scripts: register, records, roles, revoke
└── dashboard/     Next.js (built in Antigravity, not Claude Code)
```

Each session works ONLY in the folder it was assigned. Never edit another workstream's folder or `shared/`
unless explicitly told to. If you need an interface change, say so and stop.

## Architecture (one path for all value)

```
trader governed account (Bloxchain) → KavachRouter → Uniswap v3 pool (kUSDC/kWETH)
                                          │
                                          ├─ FleetCap.consume(notional)
                                          └─ reads Config (time-locked rules)
```

### Contracts

**Bloxchain governed accounts** (treasury, alpha, gamma)
- Trader accounts may call ONLY KavachRouter (GuardController target allowlist).
- Only outbound transfer allowed from a trader account: to the treasury account, by guardian/owner role (recall on fire).
- Rule changes use the delayed request → wait T → execute path only.

**KavachRouter** (deployed via CREATE2, fixed salt; wired once by the deployer with `initialize`)
```solidity
struct Trade { address tokenIn; address tokenOut; uint24 fee; uint256 amountIn; uint256 minOut; }
function propose(Trade calldata t) external returns (uint256 opId); // caller = trader account; 0 = rejected
function approve(uint256 opId) external;   // risk or guardian for tier 2, guardian only for tier 3
function cancel(uint256 opId) external;    // guardian
function expire(uint256 opId) external;    // anyone, after the hold deadline
function freeze(address account) external; // guardian or risk (forwards to Config)
function pause() external;                 // guardian (forwards to Config)
function recall(address account, address token) external; // guardian; sends ONLY to Config.treasury
function getOp(uint256 opId) external view returns (Op memory); // account, tokens, fee, tier, status, deadline, amounts
function rejectionCount(address account) external view returns (uint256);
event TradeExecuted(uint256 indexed opId, address indexed account, uint256 amountIn, uint256 amountOut);
event TradeHeld(uint256 indexed opId, address indexed account, uint8 tier, uint256 deadline);
event TradeRejected(address indexed account, bytes32 reason);
event TradeApproved(uint256 indexed opId, address by);
event TradeCancelled(uint256 indexed opId, address by);
event TradeExpired(uint256 indexed opId);
event FundsRecalled(address indexed account, address indexed token, uint256 amount, address treasury);
```
**Config events** (Config emits these, not the router: listeners must watch BOTH contracts):
```solidity
event AgentFrozen(address indexed account, address by);   // by = guardian, risk, or router (on-chain auto-freeze)
event AgentUnfrozen(address indexed account);
event AgentActivated(address indexed account, address by); // pre-provisioned agent slot activated (guardian)
event FleetPaused(address by);
event FleetUnpaused();
event BoundUpdated(uint256 bound);
event RuleChangeQueued(uint256 indexed id, bytes32 indexed key, bytes oldData, bytes newData, uint256 eta);
event RuleChangeCancelled(uint256 indexed id, bytes32 indexed key, address by);
event RuleChangeExecuted(uint256 indexed id, bytes32 indexed key, bytes newData);
```
`TradeHeld` carries no tokens/reason: agents fill those from `getOp(opId)`. Rejections do not revert; 3 counted
rejections within 10 minutes freeze the account on-chain (`AgentFrozen` with by = router).
Rules:
1. Recipient is ALWAYS `msg.sender`. There is no recipient parameter.
2. Effective minOut = max(agent minOut, TWAP quote × (1 − s_max)). Agents cannot weaken it.
3. Token pair + fee tier must be allowlisted.
4. Post-trade position in tokenOut ≤ per-token position cap.
5. Tiers by notional: < T1 executes now; T1–T2 held for risk; > T2 held for guardian. Held trades have a deadline and re-check TWAP + caps at execution; expired trades never execute.
6. Call FleetCap.consume(notional) before swapping.
7. Checks are pure internal functions (no storage reads inside the check logic) so they can be ported to a Zodiac Roles Custom condition later.

**FleetCap** — one cap per window shared by all trader accounts; only KavachRouter can call `consume`; reverts if used + amount > cap; state updated in the same tx.

**Config** — caps, T1/T2, allowlists, s_max, position caps. Owned by the treasury governed account. Changes only via Config's OWN time-lock (queue → 24h → execute), independent of Bloxchain's; guardian can cancel queued changes. Pause = instant (guardian). Unpause/unfreeze = time-locked.

**Test tokens** — `kUSDC` (6 decimals) and `kWETH` (18 decimals), owner-mintable ERC-20s. One Uniswap v3 pool; raise observation cardinality so `observe()` returns a TWAP.

### Agents (agents/)

| Agent | Role | Model | Signs? |
|---|---|---|---|
| alpha | trader | claude-haiku-5-5 (Anthropic API) | yes |
| gamma | trader (hijacked in demo) | free OpenRouter model; fallback claude-haiku-5-5 | yes |
| risk | co-signer for tier 2, auto-freeze | NO LLM — plain rules | yes |
| analyst (optional) | structured trade tips | claude-sonnet-5-5 or haiku | ENS only: signer key, no Bloxchain account, no trading or Config role |
| advisor (optional) | plain-English explanations | claude-haiku-5-5 | no key |

- One process; each agent is a module. Only `signer.ts` touches private keys.
- LLM output must validate against `{ tokenIn, tokenOut, amountIn, minOut, reason }` with value limits, else drop it.
- Analyst tips are structured data only; free text never reaches a trader prompt.
- risk counts rejected attempts per agent; 3 rejections in 10 minutes → call `freeze`.
- Demo mode flag: fixed price series, temperature 0, `injectAttack(name)` for the four scripted attacks.

### ENS (ens/)
- `kavach.eth` + subnames `treasury`, `alpha`, `gamma`, `risk` (+ `analyst`, `advisor`, spawned `delta`).
- Records: `addr`, `description`, `kavach.role`, `kavach.limits` (JSON, mirrors Config), `kavach.status`, `kavach.model`; on root: `kavach.lossBound`, `kavach.router`.
- Agent keys may write ONLY their own `kavach.status`. Everything else: owner only. Exception: analyst has a signer key with ENS write access to only its own kavach.status and kavach.signal; no Bloxchain account, no trading or Config role.
- Fire = set status `fired` + revoke the agent's roles. Spawn = new key, new account, new subname, scoped role.

## Security rules (non-negotiable)

- NEVER print, log, commit or put private keys in prompts, comments, test fixtures, or frontend code. Read them from `process.env` (agents/.env) or the Foundry keystore (`--account owner`).
- NEVER add `delegatecall`, `selfdestruct`, proxies or upgrade paths reachable by agent roles.
- NEVER add a recipient parameter to any swap path.
- NEVER let any path change Config/caps/allowlists without the time-lock.
- NEVER let meta-transactions or the broadcaster carry rule-change operations.
- NEVER trust agent-supplied prices or minOut for safety checks — use the TWAP.
- No `tx.origin` auth. Use checks-effects-interactions; reentrancy guard on router entry points.
- Prefer reverting with custom errors (`error NotAllowlisted(); error CapExceeded(); ...`).

## Conventions

- Solidity ^0.8.24, Foundry. Format with `forge fmt`. NatSpec on every external function.
- Every check gets a unit test; add a Foundry invariant test: over any window, fleet loss ≤ B and the attacker balance stays 0 under fuzzed agent/owner/attacker actions.
- TypeScript strict mode, viem for chain calls, zod for validating LLM output.
- Addresses come from `shared/addresses.json`, never hard-coded in code.
- Small commits with clear messages. Do not commit `.env` or keystore files.

## Commands

```bash
# contracts
cd contracts && forge build && forge test -vvv
forge test --match-contract Invariant -vvv
forge script script/Deploy.s.sol --rpc-url $SEPOLIA_RPC --account owner --broadcast --verify

# agents
cd agents && npm run dev          # normal
cd agents && DEMO_MODE=1 npm run dev
```

## Wallet roles (addresses live in shared/addresses.json)

- Owner — deploys, owns kavach.eth, requests rule changes (MetaMask + Foundry keystore `owner`)
- Guardian — approves tier-3 trades, pauses, cancels queued changes, recalls funds (MetaMask + Foundry keystore `guardian`).
  Also the Bloxchain BROADCASTER of every governed account. Two-person rule: owner signs, guardian submits any
  Bloxchain config change. Never in agents/.env.
- Recovery — Bloxchain recovery role (MetaMask)
- Attacker — demo receive-only address; its balance must always stay 0
- alpha, gamma, risk, relayer — agent signers (agents/.env; relayer key is `RELAYER_PK`)
- Relayer — custom Bloxchain RELAYER role whose only permission is submitting signed `KavachRouter.propose`
  meta-txs. No agent role ever gets a native-ETH transfer permission.

## Verify before relying on (hour-1 checks)

1. Bloxchain: exact API for deploying an account, GuardController target allowlist, and whether meta-tx approval can execute rule changes (if yes, keep those roles off the broadcaster).
2. ENSv2 Sepolia: .eth registration flow, how subnames are issued, the Enhanced Access Control role for per-record writes.
3. Uniswap v3 Sepolia: factory, position manager and swap router addresses; TWAP via `observe()`.

If docs disagree with this file, trust the docs, tell the human, and update this file only when asked.

## Definition of done (demo must pass)

1. Small swap executes; medium held → risk co-signs; large held → guardian approves.
2. 100× "decimals bug" trade is held, not executed.
3. Injected gamma: transfer to Attacker reverts; direct Uniswap call with Attacker as recipient reverts.
4. alpha + gamma firing together are stopped by FleetCap; gamma auto-freezes.
5. Owner requests a cap increase → it sits in the time-lock → guardian pauses/cancels → B unchanged.
6. gamma fired: funds recalled, ENS roles revoked, delta spawned.
7. Invariant test passes.
