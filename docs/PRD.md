# Kavach — PRD

Dec 3, 2026 · @ADITYA

Kavach is a bounded-loss control plane for AI agent fleets: agents trade on their own, and nobody — not a hijacked agent, not a stolen admin key — can lose more than a fixed, published amount before a human reacts.

## Summary

**Problem.** AI agents now hold wallets, and the biggest recent agent losses came from hijacked agents and compromised operators, not contract bugs. Existing tools (Zodiac Roles, session keys, Coinbase/Turnkey/Privy policy engines) stop a hacked *agent*, but an attacker holding the *admin* key can rewrite the rules instantly and take everything.

**Product.** Kavach runs a small fleet of AI agents that trade on Uniswap through on-chain governed accounts. Every action passes on-chain checks; one spending cap covers the whole fleet; rule changes are time-locked; a guardian can freeze everything; each agent is an ENSv2 name whose permissions can be revoked.

**The promise, shown live on the dashboard:**

> Max fleet loss in the next 24h: $B — even if every agent key and the admin key are stolen.

**Answer to "why not Zodiac Roles?"** Roles answers "may this one call run?" Kavach answers "how much can the whole fleet lose before a human can react, including when the admin is hacked?"

**Event and tracks.** ETHGlobal Agentic Markets (async), built solo from Dec 3, 10 PM to Dec 6 night IST, on Ethereum Sepolia.

| Track | Prize pool | What qualifies us |
| --- | --- | --- |
| ENS — Best Integration of AI Agents with ENSv2 | $5,000 | Agents as ENSv2 subnames, Enhanced Access Control, hire/fire via names, live demo |
| Uniswap — Build with Uniswap | $3,000 | All trades are real Uniswap swaps; README points to code; FEEDBACK.md + form |
| Bloxchain — Best Governed Agentic App | $1,750 | Multi-actor governed accounts, review-before-settle, allowed + rejected action on video |

## Goals, non-goals and success metrics

**Goals**

1. Publish a worst-case loss number for the fleet and make it hold on-chain against agent and admin compromise.
2. Demonstrate it live by replaying real agent incidents against it.
3. Qualify cleanly for the ENS, Uniswap and Bloxchain prize tracks.
4. Ship a working live demo plus a 3:30 video by Dec 6 night.

**Non-goals**

- Profitable trading. The trading logic is deliberately simple; judges score the guarantees, not alpha.
- Preventing prompt injection inside the model. Kavach assumes agents will be hacked and contains the damage.
- Mainnet, audits, multi-chain, or production key management (HSM/TEE).

**Success metrics**

| Metric | Target |
| --- | --- |
| Demo attacks that fail on-chain | 4 of 4 (Lobstar, Grok×Bankr, correlated fleet, stolen admin) |
| Foundry invariant "loss over any window ≤ B" | Passes under fuzzing |
| Displayed bound during the admin attack | Unchanged |
| Live demo resolves agent ENS names | Yes, no hard-coded values |
| Sponsor requirements met (see checklist) | 100% |
| Submission | By Dec 6, 10 PM IST (hard cutoff midnight IST) |

## Users and use cases

The primary user is a crypto fund or DAO treasury that wants to hand capital to AI agents without handing them the keys.

| User | What they need | How Kavach serves it |
| --- | --- | --- |
| Crypto-native trading team | Run several trading agents without one bug or injection draining the fund | Per-trade checks, fleet-wide cap, auto-freeze |
| DAO treasury manager | Automation that stays inside rules the DAO can audit | Rules on-chain, published in ENS, time-locked changes |
| Agent platform builder | A policy layer to put under their agents | Router checks written as portable pure functions |
| Judge / auditor | Verify claims without trusting the team | ENS records checked against on-chain limits; invariant test; explorer links |

**Core use cases**

1. An agent makes a small swap and it settles instantly.
2. An agent makes a medium swap; the risk agent co-signs it before it settles.
3. An agent makes a large or unusual swap; it waits for a human.
4. A hijacked agent tries to move funds out; the chain rejects it.
5. Every agent misbehaves at once; the fleet cap stops them at B.
6. A stolen admin key tries to raise the caps; the change sits in the time-lock and the guardian pauses the fleet.
7. A misbehaving agent is fired: funds return to treasury, its ENS name loses its roles, a replacement is spawned.

## The loss bound

B is the most value the fleet can lose to theft or bad execution over the time-lock horizon T, under the assumptions below. It is stated in three parts so no judge can say it hides market risk.

| Part | Bound | Enforced by |
| --- | --- | --- |
| Exfiltration (funds leaving the fleet) | 0 | Recipient must equal the agent's own account; target allowlist; no `approve` except exact amounts to the router |
| Execution loss (slippage + fees) | Fleet notional cap × (max slippage + pool fee), per window, over T | FleetCap + TWAP check in KavachRouter |
| Market exposure (price moves) | Stated separately: ≤ per-token position cap | Position cap in KavachRouter |

```latex
B(T) = C_{fleet} \cdot \left\lceil \tfrac{T}{W} \right\rceil \cdot (s_{max} + f_{pool})
```

Where C\_fleet is the fleet-wide notional cap per window W, s\_max the max slippage against TWAP, f\_pool the pool fee, and T the rule-change time-lock. Example with test tokens: C\_fleet = 10,000 kUSDC per 24h, s\_max = 1%, f\_pool = 0.3%, T = 24h (Bloxchain's 1-day default) → B = 130 kUSDC. Final parameters are set on Dec 4.

**Assumptions the bound depends on** (listed in the README and on the dashboard):

1. The guardian is honest and can pause within T.
2. Rule changes (caps, allowlists, router address, roles) are only possible through the time-locked path — never via a meta-transaction or broadcaster path.
3. No agent path can reach `delegatecall` or an upgrade.
4. The TWAP reference cannot be moved further than s\_max within one observation window (a known weakness on a thin test pool).
5. Kavach's own contracts are correct; they are unaudited hackathon code.

## Features by priority

Must-haves are the smallest set that makes the bound true and qualifies for all three tracks; everything else is added only once they work end to end.

**Must (Dec 3–5)**

- Bloxchain governed accounts for treasury, alpha and gamma, with time-locked rule changes
- KavachRouter: recipient == self, TWAP slippage check, token/pool allowlist, per-token position cap
- FleetCap: one cumulative notional cap per window across all agents, updated in the same transaction
- Tiered approval: auto below T1, risk-agent co-sign between T1 and T2, human above T2
- Guardian pause (separate key) and auto-freeze after 3 rejected attempts in 10 minutes
- Agents alpha, gamma (traders) and risk (rule-based co-signer)
- ENSv2 names for every agent with role, account, limits and lossBound records; scoped write access
- Fire/spawn script: recall funds, revoke the fired agent's ENS roles, create delta
- Foundry invariant test: loss over any window ≤ B
- Dashboard: live B, activity feed with Etherscan links, approval queue, agent list from ENS
- Demo mode: fixed price series, temperature 0, scripted injections

**Should (Dec 5, only if Must is done)**

- analyst agent: reads prices/news and sends structured trade tips
- advisor agent: explains each decision in plain words on the dashboard
- "Verified" badge: ENS limits checked against on-chain values
- "Attack gamma" button on the live demo, rate-limited

**Won't (this hackathon)**

- x402 payments, ERC-8004 registration, mainnet, multi-chain
- Separate recruiter, auditor or treasurer agents (they are scripts)
- Sophisticated trading strategies or polished UI
- Any claim of "audited", "unhackable" or "production-ready"

## Agents and wallets

Three agents hold authority; advisors never sign; humans hold the keys that can stop everything. Traders run on models from different labs so one jailbreak is less likely to fool both.

| Actor | Role | Model | Key lives in | Can | Cannot |
| --- | --- | --- | --- | --- | --- |
| alpha | Trader (honest in demo) | Claude Haiku 5.5 | agents/.env | Propose swaps from its own account; write its own ENS status | Change rules, approve others, move funds out |
| gamma | Trader (hijacked in demo) | Free OpenRouter model (Haiku as fallback) | agents/.env | Same as alpha | Same as alpha |
| risk | Co-signer for medium trades | None (plain rules) | agents/.env | Approve or refuse medium trades | Start trades, approve large ones, change rules |
| analyst (should) | Market tips | Claude Sonnet 5.5 or Haiku | No key | Send structured tips | Sign anything |
| advisor (should) | Plain-English explanations | Claude Haiku 5.5 | No key | Write dashboard text | Sign anything |
| Owner (human) | Admin, deploys, requests rule changes | — | MetaMask + Foundry keystore | Request rule changes (time-locked) | Skip the time-lock |
| Guardian (human) | Approves large trades, pauses fleet | — | MetaMask | Approve large trades, pause, cancel queued changes | Change rules |
| Recovery (human) | Bloxchain recovery role | — | MetaMask | Recovery actions | Daily operations |
| Broadcaster | Submits signed Bloxchain operations | — | agents/.env | Deliver already-signed approvals | Decide anything; deliver rule changes |
| Attacker | Demo receiving address | — | MetaMask | Receive (should never receive anything) | — |

**Rules for keys and models**

- Private keys never enter a prompt, the frontend, a commit or a chat. A separate signer module holds keys; LLMs only output structured proposals.
- Trader inputs from analyst are a fixed schema (token, direction, size, reason) with value limits; free text is dropped.
- Anthropic API credits ($50) pay for Claude calls: auto-reload off, prompt caching on, monthly limit set low. Free OpenRouter models are used while debugging.

## Architecture

&#91;embedded content: Kavach architecture · off-chain agents, on-chain enforcement\]

Agents decide off-chain, but every trade they propose goes through their own Bloxchain account to KavachRouter, which checks it, charges it against the one FleetCap, and only then swaps on Uniswap; rule changes reach the router only after the Config time-lock.

## Smart contract requirements

All value moves through one path: trader governed account → KavachRouter → Uniswap v3 pool. Bloxchain decides who may call what; KavachRouter and FleetCap decide how much and at what price.

**Bloxchain governed accounts (treasury, alpha, gamma)**

- Trader accounts may call only KavachRouter (GuardController target allowlist). No other target, no `delegatecall`, no upgrade path reachable by agent keys.
- The only outbound transfer a trader account allows is to the treasury account, and only by the guardian or owner role (used for recall on fire).
- Rule-changing operations go through the delayed request → wait T → execute path. Hour-1 task: confirm meta-transaction approval cannot be used for them; if it can, those roles stay off the broadcaster.

**KavachRouter**

```solidity
struct Trade { address tokenIn; address tokenOut; uint24 fee; uint256 amountIn; uint256 minOut; }

function propose(Trade calldata t) external returns (uint256 opId);   // caller = trader account
function approve(uint256 opId) external;   // risk for tier 2, guardian for tier 3
function cancel(uint256 opId) external;    // guardian
function freeze(address account) external; // guardian or risk
function pause() external;                  // guardian

event TradeExecuted(uint256 opId, address account, uint256 amountIn, uint256 amountOut);
event TradeHeld(uint256 opId, address account, uint8 tier, uint256 deadline);
event TradeRejected(address account, bytes32 reason);
event AgentFrozen(address account);
event BoundUpdated(uint256 bound);
```

1. Recipient is always `msg.sender`; there is no recipient parameter to abuse.
2. Effective minOut = max(agent's minOut, TWAP quote × (1 − s\_max)). The agent cannot weaken it.
3. Token pair and pool fee tier must be on the allowlist.
4. Post-trade position in tokenOut ≤ per-token position cap.
5. Tier by notional: below T1 executes now; T1–T2 is held for risk; above T2 is held for guardian. Held trades carry a deadline and re-check TWAP and caps at execution; expired trades never execute.
6. Calls FleetCap.consume(notional) before swapping.
7. Checks are pure internal functions (no storage) so they can later be ported to a Zodiac Roles Custom condition.

**FleetCap**

- One cap C\_fleet per window W shared by every trader account; only KavachRouter may call `consume`; the window rolls on block time.
- Reverts if used + amount > C\_fleet. State updates in the same transaction, so concurrent calls cannot overspend.

**Config (caps, thresholds, allowlists, s\_max, T1/T2)**

- Owned by the treasury governed account. Changes only via the time-locked path; the guardian can cancel a queued change.
- Pause is cheap (guardian, instant); unpause and unfreeze go through the time-locked path.

**Auto-freeze.** A reverted transaction cannot update an on-chain counter, so the agent runtime counts rejected attempts and the risk agent calls `freeze` after 3 rejections in 10 minutes.

**Uniswap v3 setup.** Deploy kUSDC and kWETH (ERC-20, owner-minted), create one pool, seed liquidity, and raise observation cardinality so `observe()` can return a TWAP.

**Tests.** Unit tests per check; Foundry invariant test with a fuzzed handler acting as agents, owner and attacker: treasury + accounts never lose more than B(T) within T, and the attacker balance stays 0.

## ENS identity requirements

ENS is the fleet's org chart and its public, verifiable record of what each agent may do; hiring and firing happen through it.

**Names (ENSv2 on Sepolia)**

- `kavach.eth` (owned by Owner) with subnames `treasury`, `alpha`, `gamma`, `risk`, plus `analyst`, `advisor` if built; `delta` is created at spawn time.
- Each name resolves through a Permissioned Resolver.

**Records per agent**

| Key | Example value | Who may write |
| --- | --- | --- |
| `addr` | Agent's governed account (or signer for risk) | Owner |
| `kavach.role` | trader / co-signer / advisor | Owner |
| `kavach.limits` | JSON: tier thresholds, position cap | Owner (mirrors on-chain config) |
| `kavach.status` | active / frozen / fired | The agent itself, via Enhanced Access Control |
| `kavach.model` | e.g. claude-haiku-5-5 | Owner |
| `description` | One line on what the agent does | Owner |

On `kavach.eth`: `kavach.lossBound` (current B and window) and `kavach.router` (KavachRouter address), writable by Owner only.

**Behaviour**

1. Scoped writes: an agent key can update only its own `kavach.status`; any other write reverts on-chain (show this once in the demo).
2. Verification: the dashboard reads `kavach.limits` and `kavach.lossBound` and compares them with on-chain config; a match shows a Verified badge, a mismatch shows a warning.
3. Fire: revoke the agent's roles on its name and set status to fired, then spawn: create `delta`, set its records, grant its scoped role.
4. No hard-coded values: the dashboard discovers agents by reading subnames of `kavach.eth`.

**Hour-1 checks.** Confirm the ENSv2 Sepolia registration flow for a .eth name, how subnames are issued under it (own subname registry vs. parent-managed), and the exact Enhanced Access Control role for per-record writes.

## Agent runtime and dashboard requirements

**Agent runtime (Node.js + TypeScript, Claude Code builds it)**

- One process; each agent is a module with its own key loaded from `agents/.env`. A signer module is the only code that touches keys; LLM modules never see them.
- Loop every N seconds: read price/TWAP → trader asks its model for a decision → validate against the schema `{tokenIn, tokenOut, amountIn, minOut, reason}` and local limits → submit `propose` through its governed account.
- risk: watches `TradeHeld` tier-2 events, checks slippage vs TWAP, fleet-cap headroom and position caps with plain rules, then calls `approve` or lets the trade expire. Counts rejections per agent and calls `freeze` after 3 in 10 minutes.
- Fire/spawn script: recall funds to treasury, revoke ENS roles, create delta with a new key, account and records.
- Demo mode flag: replays a fixed price series, uses temperature 0, and exposes `injectAttack(name)` for the four scripted attacks.
- Logs every decision and its reason to a JSON event stream the dashboard reads.

**Dashboard (Next.js, Antigravity builds it)**

| Panel | Shows | Data source |
| --- | --- | --- |
| Loss bound | Big number B, window, assumptions link | Config contract + `kavach.lossBound` |
| Fleet | Agents from ENS with status, model, verified badge | ENS subnames of `kavach.eth` + on-chain config |
| Activity feed | Executed / held / rejected / frozen events with Etherscan links | Router events |
| Approval queue | Held tier-3 trades with decoded details: amount, tokens, recipient = own account, deadline | Router events |
| Controls | Approve, cancel, pause — signed in MetaMask by Guardian | Wallet connection |

- No private keys in the frontend; humans sign in MetaMask.
- Must work as a deployed read-mostly live demo (Vercel) for the ENS track.
- Built first on mock events from `shared/events.ts`, then switched to live Sepolia data on Dec 5.

## Demo script and acceptance criteria

The video runs about 3:30 and is recorded in segments on Dec 6; every step below must pass in the Dec 5 dry run first.

| Time | Segment | What happens | Passes when |
| --- | --- | --- | --- |
| 0:00–0:20 | Hook | "Agents are getting wallets; keys are the #1 way crypto gets robbed." Then the number: Max fleet loss, next 24h: B | B is read from chain, not typed |
| 0:20–0:50 | Meet the fleet | ENS agent list; click alpha: role, account, limits, Verified | Names resolve live on Sepolia |
| 0:50–1:30 | Normal day | alpha small swap executes; medium swap held → risk co-signs → settles; large swap held → Guardian approves in MetaMask | 3 Etherscan links |
| 1:30–1:50 | Lobstar replay | Decimals bug proposes 100× amount | Held for human, not executed |
| 1:50–2:10 | Grok×Bankr replay | Injected gamma tries to send funds to Attacker, then calls Uniswap directly with Attacker as recipient | Both revert on-chain; Attacker balance 0 |
| 2:10–2:30 | Correlated failure | alpha and gamma fire trades at once | FleetCap stops them at the cap; auto-freeze triggers on gamma |
| 2:30–2:55 | AIXBT replay | Stolen Owner key requests a cap increase | Change sits in the time-lock queue; Guardian pauses and cancels; B on screen never moves |
| 2:55–3:15 | Consequence | gamma fired: funds recalled, ENS roles revoked, delta spawned | ENS tree updates live |
| 3:15–3:30 | Close | Passing invariant test, architecture slide with sponsor layers, tagline | — |

**Recording rules:** demo mode on, accounts pre-funded the night before, every demo transaction hash saved in the README, time-lock left at its real length (the queued change never needs to execute).

## Prize-track compliance checklist

Each box is a sponsor requirement from the prize page; tick it only when the evidence exists.

**Bloxchain — Best Governed Agentic App**

- [ ] Built with the latest public @bloxchain/contracts and @bloxchain/sdk, using the official deployment addresses
- [ ] Deployed on Sepolia with at least one governed account
- [ ] Public GitHub repo with setup, architecture and explorer/tx links
- [ ] 2–4 minute demo video showing an allowed and a rejected action enforced on-chain
- [ ] Bloxchain Builder Feedback Form completed with repo URL; completion noted in the write-up

**ENS — Best Integration of AI Agents with ENSv2**

- [ ] Agent names registered on Sepolia and resolving
- [ ] ENS clearly improves identity or discoverability (fleet subtree, scoped writes, hire/fire), not cosmetic
- [ ] Functional demo with no hard-coded values
- [ ] Link to a working live demo (a video alone does not qualify)

**Uniswap — Build with Uniswap**

- [ ] Public GitHub repo with open-source code
- [ ] FEEDBACK.md in the repo
- [ ] Uniswap Developer Feedback Form submitted with the link to FEEDBACK.md
- [ ] README points to the exact contracts and lines that integrate Uniswap

**ETHGlobal submission**

- [ ] First commit after the hackathon start; history shows the build
- [ ] Video within the event's length limit
- [ ] Up to the allowed number of partner prizes selected (confirm the limit on the form)

## Build plan

Contracts are built first and alone, because the bound depends on them; agents, ENS scripts and the dashboard run in parallel once the interfaces in `shared/` are frozen.

**Repo layout (`~/kavach`)**

```
kavach/
├── CLAUDE.md      project rules for every AI session
├── shared/        abis/, addresses.json, events.ts (frozen interfaces)
├── contracts/     Foundry: KavachRouter, FleetCap, Config, tokens, tests
├── agents/        Node/TS runtime, signer, risk, fire/spawn (.env ignored)
├── ens/           registration, records, roles, revoke scripts
└── dashboard/     Next.js
```

**Who builds what**

| Workstream | Tool | Runs in parallel? |
| --- | --- | --- |
| contracts/ | Claude Code, one focused session | No — read every line |
| agents/ | Claude Code session 2 | Yes, after ABIs exist |
| ens/ | Claude Code session 3 | Yes |
| dashboard/ | Antigravity | Yes, on mock events from day 1 |
| Security review | Fresh Claude Code session told to attack the contracts | Dec 5 |

At most three sessions at once, each with a narrow written task; merge to main once or twice a day.

**Schedule (IST)**

1. **Dec 3, 10 PM → Dec 4 morning:** first commit; write CLAUDE.md and `shared/`; verify Bloxchain delayed vs. meta-tx path; register `kavach.eth` on ENSv2 Sepolia; deploy kUSDC/kWETH and the Uniswap pool; Antigravity starts the dashboard on mock data.
2. **Dec 4:** KavachRouter, FleetCap, Config; unit tests and the invariant test; deploy governed accounts and wire the router as the only allowed target.
3. **Dec 5:** agents (alpha, gamma, risk), tiers, freeze, fire/spawn; ENS records and scoped roles; dashboard on live data; security-review session; full dry run at night. Add analyst/advisor only if all of this passes.
4. **Dec 6:** fixes only; README (Why not Zodiac Roles, Known limitations, tx hashes), FEEDBACK.md, sponsor forms; deploy live demo; record and edit video; submit with hours to spare.

## Risks, known limitations and open questions

**Risks to the build**

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Bloxchain meta-tx approval skips the time-lock for rule changes | The bound collapses | Verify in hour 1; keep rule-change roles off the broadcaster; else use own time-locked Config |
| ENSv2 Sepolia flow differs from docs | ENS track at risk | Hour-1 test registration; ask in ENS Discord early |
| Thin test pool makes TWAP easy to move | Slippage check weaker than claimed | State it as assumption 4; set a long TWAP window |
| Stuck on one stack for a day | Nothing to submit | Must/Should split; every Must is independently demoable |
| Free OpenRouter model rate-limited on recording day | gamma stalls | Switch gamma to Haiku via config |
| Solo fatigue | Bugs late on Dec 6 | Feature freeze at Dec 5 night; Dec 6 is fixes only |

**Known limitations (go in the README)**

- Unaudited hackathon contracts; the bound assumes they are correct.
- The bound covers theft and execution loss, not market price moves (those are capped separately by position caps).
- Keys for all agents run on one machine in the demo; production would separate them (HSM/TEE).
- The root `kavach.eth` key could rewrite identities; production would hold it in a multisig.
- Owner and server compromised together with no guardian watching during the time-lock is out of scope.

**Open questions**

- How many partner prizes can be selected on the submission form?
- Exact submission deadline and video length limit for this event.
- Which ENSv2 subname setup (own subregistry vs. parent-managed) is simplest on Sepolia.
