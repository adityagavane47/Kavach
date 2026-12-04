# Builder feedback

Kavach is a bounded-loss control plane for AI agent fleets on Ethereum Sepolia. It uses Bloxchain governed accounts for the agents and treasury, Uniswap v3 for execution and TWAP pricing, and ENSv2 for agent identity. This is what we ran into while building it, written to be useful to the teams rather than as a complaint list.

---

## Bloxchain Protocol (`@bloxchain/contracts` 2.0.0, `@bloxchain/sdk` 2.0.2)

### What worked well
- **GuardController whitelist + RuntimeRBAC enforced least privilege.** Our trader roles can reach exactly one function, `KavachRouter.propose`. When we sent a real attack from a trader key (`kUSDC.transfer` to an outside address), it reverted on-chain with `NoPermission`, and the attacker got nothing. Tx: [0xa9a33415…](https://sepolia.etherscan.io/tx/0xa9a334154c38ec1e1748e28169bb4b3e1fefde2a10d5fd0b13db40ca79543da2)
- **The meta-tx flow separates signing from submitting.** This let us use two-person patterns: agents sign and a relayer submits, and for admin changes the owner signs and the guardian submits.
- **The SDK's `assertInnerSuccess` / `InnerTransactionFailedError` caught a failure we would otherwise have missed** (see below). It's a good helper.

### Friction and suggestions
1. **`simulationMode: 'strict'` sends a real transaction.** We called `requestAndApproveExecution(..., { simulationMode: 'strict' })` expecting a simulation. It runs an `eth_call` pre-flight and then broadcasts when that passes. A "dry run" of ours sent a real 50 kUSDC trade on Sepolia: [0x8366ad2c…](https://sepolia.etherscan.io/tx/0x8366ad2ccb003006493ed99da6a57e6959f91ff6e1836396d5d9aa19387601ed).
   - **Suggestion:** a separate `simulateExecution()` that can never send, or rename the option (e.g. `preflight: 'strict'`), plus a bold note in the docs.
2. **The outer transaction succeeds even when the inner call fails.** Our `queueChange` meta-tx mined with status 1, but the inner execution was recorded as `FAILED` with revert data `0x`. Without the SDK's inner-status assertion we'd have believed the rule change was queued. Tx: [0xfe7095c2…](https://sepolia.etherscan.io/tx/0xfe7095c2301cbd94abfedb033afb53d82b963b60552a8a52912f874e44069b4c)
   - **Suggestion:** make the inner-status check the default in the SDK's send helpers, and say in the docs that the outer receipt status is not enough.
3. **The inner gas limit fails silently when too low.** The cause of #2 was an inner gas limit of 300k for a call that needs about 830k. The only symptom was empty revert data.
   - **Suggestion:** have the SDK estimate inner gas by default (simulate as the account, add a margin), and show "inner call ran out of gas" when the revert data is empty and gas used ≈ limit.
4. **`BasicFactory.cloneBlox` needs about 77M gas.** We had to set a 100M gas limit by hand; default estimation in our tooling didn't get there.
   - **Suggestion:** document the expected gas per factory call, or offer a lighter clone path.
5. **Meta-tx approvals skip the time-lock.** That's reasonable, but it wasn't obvious and it changes the security model. We had to make the guardian the only broadcaster to keep a two-person rule on admin changes.
   - **Suggestion:** one paragraph in the docs on "time-lock vs meta-tx approval: what each guarantees".
6. **Nonce reads against lagging public RPCs.** Reading `getSignerNonce` right after a send on a public Sepolia RPC often gave a stale nonce, then `InvalidNonce`. We poll with backoff.
   - **Suggestion:** an SDK helper that waits for the nonce to advance, or a documented pattern.

---

## Uniswap v3 (Sepolia, SwapRouter02)

### What worked well
- **`observe()`-based TWAP** gave us an on-chain price that agents can't influence, so the router forces `minOut ≥ TWAP × (1 − s_max)`. A malicious low `minOut` gets raised to the floor instead of enabling a sandwich.
- **Fee-tier allowlisting worked cleanly:** a swap on a non-allowlisted fee tier is rejected before touching the pool. Tx: [0x8b5aa854…](https://sepolia.etherscan.io/tx/0x8b5aa8547b790603d86c1052feb1fd22dcc4e811168f69bf86fb38f0f622490d)

### Friction and suggestions
1. **Test pools are too thin for meaningful TWAP or slippage tests.** We had to deploy our own test tokens and deepen the pool before a 1% slippage bound meant anything.
   - **Suggestion:** a documented, deep Sepolia test pool, or a script for spinning one up with liquidity and observation history.
2. **A TWAP on a new pool needs setup.** A 30-minute `observe()` window needs observation cardinality raised and time to fill. It's easy to miss, and the failure mode (`OLD`) isn't self-explanatory to newcomers.
   - **Suggestion:** a short "TWAP on a fresh pool" recipe in the docs.
3. **The `recipient` field is the main exfiltration risk for agent builders.** SwapRouter02 takes `recipient` in the swap params, so an agent holding a key can swap funds out to anyone. We wrap it so `recipient = msg.sender` always.
   - **Suggestion:** an "agents and swaps" safety note in the docs, plus maybe a reference wrapper.
4. **The tick math had to be ported by hand.** To compute the same floor off-chain (for the MCP `check_trade` preview), we ported TickMath to TypeScript.
   - **Suggestion:** a small, dependency-light TS helper for `sqrtPriceX96`/tick → price that matches on-chain rounding.
5. **Finding the canonical Sepolia addresses** (SwapRouter02, factory, quoter) took longer than it should have.
   - **Suggestion:** one table per testnet on a single docs page.

---

## ENS (ENSv2 on Sepolia)

- **Enhanced Access Control did what we needed:** each agent's signer can write only its own `kavach.status`, and every other write reverts with `EACUnauthorizedAccountRoles`. We verified this on-chain across all agents.
- **Roles aren't scoped per name within one resolver,** so we deployed one `PermissionedResolver` per agent. It works, but a per-name role scope would save a deployment per agent.
- **ENSIP-25 / ENSIP-26 fit naturally:** `agent-context`, `agent-endpoint[web]`, `agent-endpoint[mcp]` and `agent-registration[…]` linked to ERC-8004 IDs, all resolvable through the Universal Resolver.

---

*Kavach contracts are unaudited hackathon code. All transactions above are on Ethereum Sepolia.*
