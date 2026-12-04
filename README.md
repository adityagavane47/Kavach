# Kavach

**A bounded-loss control plane for AI agent fleets.**

AI agents trade on their own. Every action they take passes on-chain checks, one spending cap covers the whole fleet, rule changes are time-locked, and a guardian can freeze everything. The result is one number Kavach publishes and enforces:

> **Max fleet loss in the next 24h: 130 kUSDC, even if every agent key *and* the admin key are stolen.**

*Kavach* (कवच) means armour in Sanskrit.

Built for **ETHGlobal Agentic Markets** (Dec 2026) on **Ethereum Sepolia**, using **ENSv2**, **Uniswap v3** and **Bloxchain Protocol**.

---

## Table of contents

1. [The problem](#the-problem)
2. [The idea](#the-idea)
3. [The loss bound](#the-loss-bound)
4. [How it works](#how-it-works)
5. [The agents](#the-agents)
6. [Smart contracts](#smart-contracts)
7. [Identity with ENSv2](#identity-with-ensv2)
8. [Security model](#security-model)
9. [Why not just use Zodiac Roles?](#why-not-just-use-zodiac-roles)
10. [Testing and evidence](#testing-and-evidence)
11. [Demo](#demo)
12. [Deployed on Sepolia](#deployed-on-sepolia)
13. [Repository layout](#repository-layout)
14. [Running it](#running-it)
15. [Known limitations](#known-limitations)
16. [Prize tracks](#prize-tracks)
17. [Built with](#built-with)

---

## The problem

AI agents are getting wallets. They pay for APIs, trade, and manage treasuries. At the same time, the way crypto gets robbed has shifted: the biggest losses now come from **stolen keys and compromised operators**, not broken contract code.

Agent-specific incidents show the pattern:

| Incident | What happened | What was missing |
|---|---|---|
| **Lobstar Wilde** (Feb 2026) | An agent sent its entire memecoin holdings (~$250K) instead of a few SOL | No sanity check on the amount, no second confirmation |
| **Grok × Bankrbot** (May 2026) | A Morse-code prompt injection moved ~$175K | The agent trusted an input it should not have |
| **AIXBT** (Mar 2025) | An attacker got into the operator dashboard and moved 55.5 ETH | The *operator* was the weak point, not the model |

Today's tools mostly protect against a **hacked agent**:

- **Smart-account permission systems** (Safe + Zodiac Roles, ERC-4337/7579 session keys, MetaMask delegations) restrict what a key may call.
- **Wallet providers** (Coinbase, Turnkey, Privy, Fireblocks) check spending policies off-chain before signing.

But if the **admin** is compromised, the attacker can usually rewrite the policy instantly and take everything. Off-chain caps can also be raced by concurrent requests. And per-agent limits don't help when **one bad input hits every agent at once**.

## The idea

Kavach changes the question from *"can this agent do this?"* to:

> **"What is the most this whole fleet can lose before a human can react, even if the admin key is stolen?"**

It answers with a single number, **B**, that is:

- **computed on-chain** by the `Config` contract,
- **published** in ENS (`kavach.eth` → `kavach.lossBound`),
- **shown live** on the dashboard,
- **tested** by a Foundry invariant that fuzzes agents, the owner and an attacker.

Kavach does not claim agents can't be hacked. It claims that **when they are, the damage is capped and known in advance**.

## The loss bound

B covers loss from theft and bad execution over the time-lock horizon T. It is stated in three parts, so it never hides market risk:

| Part | Bound | Enforced by |
|---|---|---|
| **Exfiltration** (funds leaving the fleet) | **0** | Swaps always pay the agent's own account; agent accounts can only call `KavachRouter.propose`; no transfer or arbitrary approve permission exists |
| **Execution loss** (slippage + fees) | fleet cap × (max slippage + pool fee) per window, over T | `FleetCap` + TWAP floor in `KavachRouter` |
| **Market exposure** (price moves) | Stated separately: ≤ per-token position cap | Position caps in `KavachRouter` |

```
B(T) = C_fleet × ⌈T / W⌉ × (s_max + f_pool)
```

With the deployed parameters: C_fleet = 10,000 kUSDC per W = 24h, s_max = 1%, f_pool = 0.3%, T = 24h, so **B = 130 kUSDC**.

**B holds under these assumptions** (also shown on the dashboard):

1. The owner and guardian are not compromised together, and the guardian can pause within T.
2. Kavach `Config` rule changes happen only through Config's own 24h time-lock (the guardian can cancel). Bloxchain configuration changes need the owner's signature *and* the guardian's submission. Agent keys and the relayer can never carry them.
3. No agent path can reach `delegatecall` or an upgrade.
4. The 30-minute TWAP cannot be moved more than s_max within one observation window.
5. Kavach's contracts are correct. They are unaudited hackathon code.

## How it works

```mermaid
flowchart LR
    subgraph OffChain["Agent runtime (off-chain)"]
        A[alpha · trader]
        G[gamma · trader]
        R[risk · rules, no LLM]
        S[signer · holds keys]
    end
    subgraph Humans
        O[Owner]
        GU[Guardian]
    end
    subgraph Sepolia["Ethereum Sepolia (on-chain)"]
        ACC[Bloxchain governed accounts<br/>treasury · alpha · gamma · delta]
        RT[KavachRouter<br/>recipient = self · TWAP floor · tiers · caps]
        FC[FleetCap<br/>one cap for the whole fleet]
        CFG[Config<br/>24h time-locked rules · bound]
        POOL[Uniswap v3 pool<br/>kUSDC / kWETH]
        ENS[ENSv2 · kavach.eth<br/>per-agent resolvers]
    end
    A & G --> S --> ACC --> RT --> POOL
    RT --> FC
    CFG --> RT
    R -->|co-sign tier 2 · freeze| RT
    GU -->|approve tier 3 · pause · cancel| RT
    O -->|queue rule change| CFG
    GU -->|cancel queued change| CFG
    S -->|own status only| ENS
```

**How a trade flows:**

1. A trader agent decides on a trade. Its LLM output must match a strict schema (`tokenIn, tokenOut, amountIn, minOut, reason`), or it is dropped.
2. The agent's key signs a Bloxchain meta-transaction for `KavachRouter.propose`. The relayer submits it. The agent's account can call nothing else.
3. The router checks the trade:
   - the token pair and pool are allowlisted;
   - minOut is at least the 30-minute TWAP quote minus 1% (the agent can raise this floor, never lower it);
   - the post-trade position is within the per-token cap;
   - the fleet still has room under `FleetCap`.
4. Then it routes by size:
   - **Tier 1** (< 500 kUSDC): executes immediately.
   - **Tier 2** (500–2,000 kUSDC): held until the **risk** agent co-signs.
   - **Tier 3** (> 2,000 kUSDC): held until the **guardian** approves in MetaMask.

   Held trades have a deadline, re-check price and caps at execution, and expire if nobody approves.
5. The swap runs on Uniswap v3, and the output is **always paid back to the agent's own account** (checked by balance delta).
6. A failed check emits `TradeRejected`. Three rejections within 10 minutes **freeze the agent on-chain**.

## The agents

| Agent | Role | Brain | Holds funds? |
|---|---|---|---|
| **alpha** | Trader | Claude Haiku 5.5 | Yes (own governed account) |
| **gamma** | Trader (the one that gets hijacked in the demo) | A free OpenRouter model, falling back to Claude Haiku 5.5 | Yes |
| **risk** | Co-signs tier-2 trades, freezes misbehaving agents | **No LLM.** Plain rules, so it can't be prompt-injected | No |
| **delta** | Pre-provisioned replacement trader, activated when an agent is fired | Claude Haiku 5.5 | Yes (starts empty and inactive) |

The two traders run on models from different labs on purpose: one jailbreak is less likely to fool both. And if it does, the fleet cap still holds.

**Key handling:**

- Only `agents/src/signer.ts` touches private keys.
- LLMs never see keys. They only produce structured proposals.
- Each agent has its own key and its own on-chain account, so hijacking one gives no power over another.

## Smart contracts

| Contract | What it does |
|---|---|
| **KavachRouter** | The only path for value.<br>Functions: `propose`, `approve`, `cancel`, `expire`, `freeze`, `pause`, `recall`.<br>Enforces recipient = self, the TWAP floor, allowlists, position caps and tiers. Records rejections and auto-freezes on-chain.<br>`recall` (guardian only) can send funds **only** to the treasury.<br>Deployed with CREATE2, so its address is deterministic. |
| **FleetCap** | One cumulative notional cap shared by every trader account, over an **exact sliding 24h window**. A midnight-reset window would let 2× the cap through around the boundary. State updates in the same transaction, so concurrent calls can't overspend. |
| **Config** | All rules: caps, thresholds, allowlists, slippage, position caps.<br>Changes follow queue → **24h** → execute, and the guardian can cancel. The queue is capped at 32 pending changes, so the guardian's cancel stays cheap.<br>Pause and freeze are instant; unpause and unfreeze are time-locked.<br>`bound()` returns B, including the effect of pending changes, plus a flag when a critical change (router, treasury, owner, guardian) is queued. |
| **Bloxchain governed accounts** | `treasury`, `alpha`, `gamma`, `delta`, cloned from Bloxchain's official `BasicFactory`.<br>Agent roles may only **sign** `propose`; the relayer may only **submit** it. There is no transfer permission at all.<br>Configuration changes need **owner signs + guardian submits** (a two-person rule). |
| **Test tokens** | `kUSDC` (6 decimals) and `kWETH` (18 decimals), plus a deep full-range Uniswap v3 pool at 3,000 kUSDC per kWETH with a 30-minute TWAP. |

## Identity with ENSv2

Every agent is a name under `kavach.eth` on **ENSv2 (Sepolia)**, with its own **Permissioned Resolver**.

| Record | Example | Who may write it |
|---|---|---|
| `addr` | The agent's governed account | Owner |
| `kavach.role` | `trader` / `risk` / `treasury` | Owner |
| `kavach.model` | `claude-haiku-5-5` | Owner |
| `kavach.limits` | JSON mirror of the on-chain Config | Owner |
| `kavach.status` | `active` / `inactive` / `fired` | **The agent itself, and only on its own name** |
| `kavach.lossBound` (on `kavach.eth`) | `130000000` (130 kUSDC) | Owner |

**Why one resolver per agent:** a role on a shared resolver applies to every name it serves. With a single shared resolver, alpha could overwrite gamma's status. Giving each agent its own resolver means **Enhanced Access Control** scopes each agent to exactly one record on exactly one name. Any other write reverts with `EACUnauthorizedAccountRoles`.

**Hire and fire:**
- **Firing** an agent sets its status to `fired` and revokes its role on its name.
- **Spawning** delta activates its pre-provisioned trader slot in Config and flips its ENS status to `active`.

The dashboard discovers agents by their ENS names and shows a **Verified** badge when ENS limits match the on-chain Config.

## Security model

**Attacks on an agent:**

| Attack | Result |
|---|---|
| Send funds to an outside address | ❌ Agent accounts have no transfer permission (`NoPermission`) |
| Call Uniswap directly with an attacker as recipient | ❌ Not a registered target (`ResourceNotFound` / `TargetNotWhitelisted`) |
| Approve an attacker to spend tokens | ❌ `NoPermission` |
| Sign for another agent's account | ❌ `SignerNotAuthorized` |
| Swap at a terrible price | ❌ The TWAP floor rejects it |
| Many small trades under the limit | ⏸️ Stopped by the fleet-wide cap |
| One huge trade (e.g. a decimals bug) | ⏸️ Held for a human (tier 3) |
| Keep retrying after rejections | 🧊 Auto-frozen on-chain after 3 in 10 minutes |

**Attacks on the operator or the system:**

| Attack | Result |
|---|---|
| Stolen owner key raises the caps | ⏳ Waits 24h in the Config queue; the guardian cancels it; B on screen never moves |
| Every agent key stolen at once | 🛑 Bounded by B: no exfiltration, capped execution loss |
| Relayer tries to submit a config change | ❌ Only the broadcaster (guardian) may |

**Who holds power:**

- **No agent key can move funds out, change rules, or touch another agent.**
- **Owner + guardian together** are the effective master. That is deliberate, and it is assumption 1.

## Why not just use Zodiac Roles?

Zodiac Roles is the best per-call permission engine in the ecosystem, and Kavach's parameter checks follow the same patterns (recipient = self, slippage ratio, allowances). But it answers a different question:

- **Zodiac Roles answers:** "May this call execute?"
- **Kavach answers:** "What is the most this entire agent fleet can lose before a human can react, including when the admin key is stolen?"

That needs four things Roles doesn't package:

1. **A fleet-wide cap**, against correlated failure.
2. **Time-locked, cancellable rule changes**, against a compromised admin.
3. **Escalation instead of refusal**: out-of-policy trades go to a human instead of just failing.
4. **A published, test-backed number B.**

KavachRouter's checks are written as pure functions so they can later be ported to a Roles `Custom` condition or an ERC-7579 policy module.

## Testing and evidence

- **111 contract tests** (Foundry), including Sepolia-fork tests against the real Uniswap deployment.
- **Invariant test.** Each campaign is 64 runs × 400 calls, fuzzing bursts by both agents, held approvals, a stolen owner key and an attacker.
  - In every 24h window: notional ≤ 10,000 kUSDC, loss ≤ B, attacker balance = 0, no rule changes early.
  - Campaigns pushed 24h notional to 9,800–9,970 kUSDC. **The worst 24h loss observed was ~71 kUSDC, against B = 130.**
- **Mutation checks.** The test was confirmed to catch real bugs:
  - disabling both cap checks let 10,290 kUSDC through in one window;
  - removing the balance check sent 2.4 kUSDC out of the fleet.
- **Bloxchain fork dry run.** One allowed trade and **7 out of 7** attack attempts refused on-chain.
- **Live permission read-back on Sepolia.** Only `KavachRouter.propose` is reachable by agent roles, and approvals equal the position caps.
- **ENS verification on Sepolia.**
  - Records resolve through the ENSv2 Universal Resolver.
  - A full role matrix confirms each signer can write only its own `kavach.status`; every other write reverts.
- **Agent runtime.** 14 tests on a Sepolia fork with a mock LLM (no API spend), covering all four demo attacks.

## Demo

The demo replays real incidents against the live system:

1. **The number:** "Max fleet loss, next 24h: 130 kUSDC."
2. **A normal day:**
   - a small trade executes;
   - a medium trade is held and the risk agent co-signs;
   - a large trade waits for the guardian in MetaMask.
3. **Lobstar replay:** a 100× decimals bug is **held**, not executed.
4. **Grok × Bankr replay:** a prompt-injected gamma tries to send funds to the attacker, then tries a direct Uniswap swap to the attacker. **Both revert on-chain.**
5. **Correlated failure:** both traders fire at once. **FleetCap stops them**, and gamma is **frozen by the contract itself**.
6. **AIXBT replay:** a stolen admin key queues a cap increase. It sits in the time-lock, the guardian cancels it, and **B never moves**.
7. **Consequence:** gamma is fired, its funds are recalled to the treasury, its ENS role is revoked, and **delta is spawned**.

## Deployed on Sepolia

| Contract / name | Address |
|---|---|
| KavachRouter | `0x634409A80A61D2C8B844465F8a457a0Cc4cC16a7` |
| Config | `0x3d10c02A7135593763709e6ac4c804f4dff1f9fC` |
| FleetCap | `0x22F1D957B988B27C3A80a5095a082A3e5f037b79` |
| Treasury account | `0x65778B069E499E21F3a909F9503708C3C1a4d567` |
| alpha account | `0xf6bBAafB7638F5E6925AB4fe87582Eb0F939e320` |
| gamma account | `0x4134ab071d08a72470c3A2C33Bf44B1b637018D1` |
| delta account | `0xc68F5bF4B5fBFe33b4d15aF080460eDa82fAf9Cb` |
| kUSDC | `0x93D8b86374EbBC351ae6f0D0f2857d98BED63f58` |
| kWETH | `0xaa567816bDe65b9D14f3c8A8721721F4a29d280A` |
| Uniswap v3 pool (0.3%) | `0x5e3B9D09040E4F63a53F619ad0EC26CcfAF87B66` |
| `kavach.eth` UserRegistry | `0x2DBEF4b0e7704f97dBC8388536fa2508ce5a9343` |
| Resolver: `kavach.eth` + `treasury` | `0x6Cdad4Afd15417Dba60Ac0dac710423A4d2EfE60` |
| Resolver: `alpha.kavach.eth` | `0x9D71a26B8DF15A9A1cB73201EB96B3B3F87cFe89` |
| Resolver: `gamma.kavach.eth` | `0xf2313a7DaFE0ab85CE1b382Df29176D7B86cDD22` |
| Resolver: `risk.kavach.eth` | `0xEc64A0e31E2962c693C53B3001ee185A03535049` |
| Resolver: `delta.kavach.eth` | `0xBF6C7D0243aD77F866215e04a9AD32394DcB07F2` |

The full list, including signers and Bloxchain details, is in [`shared/addresses.json`](shared/addresses.json).

## Repository layout

```
kavach/
├── CLAUDE.md        project rules for every AI coding session
├── docs/PRD.md      product requirements
├── shared/          frozen interfaces: addresses.json, abis/, events.ts
├── contracts/       Foundry: KavachRouter, FleetCap, Config, tests, deploy + Bloxchain setup scripts
├── agents/          Node.js + TypeScript agent runtime (alpha, gamma, risk, signer, demo)
├── ens/             ENSv2 registration, per-agent resolvers, records, scoped roles
└── dashboard/       Next.js landing page + live fleet dashboard
```

## Running it

```bash
# contracts
cd contracts && forge build && forge test -vvv
forge test --match-contract Invariant -vv

# agents (keys in agents/.env, never committed)
cd agents && npm install
npm run smoke                 # dry run of one small trade
npm run smoke -- --send       # broadcast it on Sepolia
DEMO_MODE=1 npm run dev       # scripted demo

# ENS
cd ens && npm run verify && npm run revert-test

# dashboard
cd dashboard && cp .env.example .env.local && npm install && npm run dev
```

The per-workstream READMEs have full runbooks: `contracts/README.md` (deploy order and Bloxchain setup) and `ens/README.md`.

## Known limitations

- **Unaudited hackathon code.** B assumes Kavach's own contracts are correct.
- **B excludes market risk.** Price moves are capped separately by position caps.
- **Owner + guardian together can make any Bloxchain change instantly** (assumption 1). In the demo, one person holds both; in production they'd be separate people or a multisig.
- **Standing allowance.** Each trader account approves the router up to the position cap per token, so a router bug could misuse up to that amount.
- **Thin test pool.** A TWAP on a testnet pool is cheaper to move than on mainnet (assumption 4).
- **Owner-mintable test tokens.** A compromised owner could mint and move the pool price, within the TWAP assumption.
- **The root `kavach.eth` key** could rewrite identities (not funds). In production it belongs in a multisig.
- **Single machine.** All agent keys run on one machine in the demo; production would separate them (HSM/TEE).

## Prize tracks

| Track | How Kavach qualifies |
|---|---|
| **Bloxchain**: Best Governed Agentic App | Multi-actor governed accounts (agent signs, relayer submits, risk co-signs, guardian approves); review-before-settle tiers; coordinated account fleet with a treasury; allowed and rejected actions enforced on-chain |
| **ENS**: Best Integration of AI Agents with ENSv2 | The fleet is a subtree of `kavach.eth`; one Permissioned Resolver per agent; Enhanced Access Control scopes each agent to its own status; hire/fire through names; the live demo resolves names with no hard-coded values |
| **Uniswap**: Build with Uniswap | Every trade is a real Uniswap v3 swap through SwapRouter02; TWAP via `pool.observe` drives the price floor. Code pointers are in `contracts/README.md`; feedback is in [`FEEDBACK.md`](FEEDBACK.md) |

## Built with

Solidity and Foundry · Bloxchain Protocol · ENSv2 · Uniswap v3 · TypeScript, viem and zod · Next.js · Claude (Anthropic) and OpenRouter models for the agents.

Built solo by **Aditya Gavane** during ETHGlobal Agentic Markets, with **Claude Code** (contracts, agents, ENS scripts) and **Antigravity** (dashboard) as AI pair-programming tools.
