# Kavach MCP server

Lets an MCP client (Claude Desktop, Claude Code, Inspector) look at the Kavach fleet on Ethereum Sepolia and, over
stdio only, propose one guarded trade as the **delta** seat.

> Kavach contracts are unaudited hackathon code.

## Tools

| Tool | Transport | Keys | What it does |
|---|---|---|---|
| `get_bound` | stdio + HTTP | none | `Config.bound()`, the formula and its inputs, the five assumptions, block number |
| `get_limits` | stdio + HTTP | none | tiers T1/T2, s_max, TWAP window, hold period, caps, FleetCap spent / remaining |
| `get_fleet` | stdio + HTTP | none | agents with ENS name, `kavach.status` / `role` / `model`, address, ERC-8004 id (ENS Universal Resolver) |
| `get_activity(limit)` | stdio + HTTP | none | recent KavachRouter **and** Config events, decoded, newest first |
| `check_trade(agent, tokenIn, amountIn)` | stdio + HTTP | none | simulate only: tier, TWAP-floor `minOut`, fleet/position-cap checks, exact would-reject reason |
| `propose_trade(tokenIn, amountIn, dry_run?)` | **stdio only** | `DELTA_PK`, `RELAYER_PK` | signs as delta (meta-tx), relayer submits; returns opId, tier, status, tx link |

### Guardrails

The tool surface is the guardrail. There is no transfer, no approve, no recipient, no `tokenOut`, no `minOut` input
(unknown fields are rejected). The recipient is always the delta account, `minOut` is always the TWAP floor, and
the router still applies every on-chain check. The signer (`src/signer.ts`) mirrors `agents/src/signer.ts` and can
sign exactly one thing: `KavachRouter.propose(Trade)`.

- If the delta seat is not a trader yet, `propose_trade` returns `delta seat not active (time-lock pending until <time>)`.
- Before signing, `propose_trade` runs the same checks as `check_trade`. A proposal the router would reject is
  **not sent** (`status: "rejected"`, `sent: false`), because every counted rejection moves the account toward the
  3-strikes auto-freeze.
- `dry_run: true` signs and strictly simulates the relayer submission and sends nothing. `KAVACH_MCP_DRY_RUN=1` forces
  this for every call.
- Sanity ceilings on `amountIn` match the agents (100,000 kUSDC / 100 kWETH; the contracts enforce the real caps).
- Keys are read from `process.env` only, checked against `shared/addresses.json`, never logged, and scrubbed from errors.

## Run

```bash
cd mcp && npm install
npm run mcp:stdio          # speaks MCP on stdin/stdout; logs go to stderr
npm test                   # tick-math / tier / bound unit tests
npx tsx test/client.ts     # smoke client: spawns the server, calls every tool (propose_trade only with dry_run)
```

Environment (all optional for the read tools):

| Variable | Purpose |
|---|---|
| `SEPOLIA_RPC` | read RPC (falls back to a public Sepolia endpoint) |
| `SEPOLIA_LOGS_RPC` | RPC for `eth_getLogs` (default: public endpoint; free-tier Alchemy caps log ranges) |
| `DELTA_PK` | delta signer key, only for `propose_trade` |
| `RELAYER_PK` | relayer key that submits the meta-tx, only for `propose_trade` |
| `KAVACH_MCP_DRY_RUN=1` | force `propose_trade` to simulate only |
| `KAVACH_CORE_DEPLOY_BLOCK` | where `get_activity` stops scanning (default 12267375) |

## Claude Desktop

### stdio (all tools)

`~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "kavach": {
      "command": "npx",
      "args": ["tsx", "/ABSOLUTE/PATH/TO/kavach/mcp/src/stdio.ts"],
      "env": {
        "SEPOLIA_RPC": "https://YOUR-SEPOLIA-RPC",
        "DELTA_PK": "0x...",
        "RELAYER_PK": "0x...",
        "KAVACH_MCP_DRY_RUN": "1"
      }
    }
  }
}
```

Leave `DELTA_PK` / `RELAYER_PK` out for a read-only session, and drop `KAVACH_MCP_DRY_RUN` only when you want
`propose_trade` to send real transactions. Keep this file private: it holds keys.

### HTTP (read tools only)

The dashboard serves `/api/mcp` (stateless Streamable HTTP, JSON responses, read tools only, no keys in that process).
Claude Desktop reaches remote servers through the Connectors UI, or through `mcp-remote` in the config file:

```json
{
  "mcpServers": {
    "kavach-readonly": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://YOUR-DASHBOARD.vercel.app/api/mcp"]
    }
  }
}
```

Locally: `cd dashboard && npm run dev`, then use `http://localhost:3000/api/mcp`.
Claude Code: `claude mcp add --transport http kavach-readonly https://YOUR-DASHBOARD.vercel.app/api/mcp`.

## Layout

- `src/readcore.ts` has **zero imports**. It holds the tool definitions, the TickMath/quote port, tiering, and the five
  read tools, with all chain access injected. The stdio server and `dashboard/src/app/api/mcp/route.ts` both use this
  one file, so the two transports cannot drift and the dashboard does not need this package's dependencies.
- `src/stdio.ts` is the stdio server (read tools + `propose_trade`). `src/signer.ts` is the only file that touches keys.
- `src/delta.ts` reports whether the delta seat is live or waiting on a time-lock.
