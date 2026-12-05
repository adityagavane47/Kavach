import type { Metadata } from 'next';
import Link from 'next/link';
import addresses from '@shared/addresses.json';
import { ASSUMPTIONS, BOUND, GITHUB_URL, NOT_COVERED, PARAMS } from '@/lib/bound';

export const metadata: Metadata = {
  title: 'Kavach docs',
  description:
    'Documentation for Kavach: the loss bound, trade execution flow, 24h rule-change time-lock, MCP integration, Sepolia contracts, ENSv2 records, security model, and known limitations.',
};

const MCP_ENDPOINT = 'https://kavach-ebon.vercel.app/api/mcp';

const etherscanAddr = (addr: string) => `https://sepolia.etherscan.io/address/${addr}`;
const ensAppUrl = (name: string) => `https://sepolia.app.ens.domains/${encodeURIComponent(name)}`;

const CLAUDE_CODE_CMD = `claude mcp add --transport http kavach-readonly ${MCP_ENDPOINT}`;

const CLAUDE_DESKTOP_HTTP = `{
  "mcpServers": {
    "kavach-readonly": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "${MCP_ENDPOINT}"]
    }
  }
}`;

const CLAUDE_DESKTOP_STDIO = `{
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
}`;

const MCP_TOOLS: { name: string; transport: string; keys: string; description: string }[] = [
  {
    name: 'get_bound',
    transport: 'stdio + HTTP',
    keys: 'none',
    description: 'Config.bound(), the formula and its inputs, the five assumptions, and block number.',
  },
  {
    name: 'get_limits',
    transport: 'stdio + HTTP',
    keys: 'none',
    description: 'Tiers T1/T2, s_max, TWAP window, hold period, position caps, pause state, and FleetCap spent/remaining.',
  },
  {
    name: 'get_fleet',
    transport: 'stdio + HTTP',
    keys: 'none',
    description: 'Agents with ENS name, kavach.status / role / model, address, and ERC-8004 id via ENS Universal Resolver.',
  },
  {
    name: 'get_activity(limit)',
    transport: 'stdio + HTTP',
    keys: 'none',
    description: 'Recent KavachRouter and Config events, decoded, newest first.',
  },
  {
    name: 'check_trade(agent, tokenIn, amountIn)',
    transport: 'stdio + HTTP',
    keys: 'none',
    description: 'Simulate only: tier, TWAP-floor minOut, fleet/position-cap checks, and exact would-reject reason.',
  },
  {
    name: 'propose_trade(tokenIn, amountIn, dry_run?)',
    transport: 'stdio only',
    keys: 'DELTA_PK, RELAYER_PK',
    description: 'Signs as delta (meta-tx), relayer submits; returns opId, tier, status, tx link.',
  },
];

const SECTIONS = [
  { id: 'what-kavach-is', label: 'What Kavach is' },
  { id: 'how-a-trade-flows', label: 'How a trade flows' },
  { id: 'rule-changes', label: 'Rule changes' },
  { id: 'connect-your-agent', label: 'Connect your agent' },
  { id: 'contracts-and-ens', label: 'Contracts & ENS' },
  { id: 'security-model', label: 'Security model' },
  { id: 'known-limitations', label: 'Known limitations' },
] as const;

const CONTRACT_ROWS: { label: string; address: string; note?: string }[] = [
  { label: 'KavachRouter', address: addresses.kavach.router, note: 'CREATE2 router: propose, approve, cancel, expire, recall' },
  { label: 'Config', address: addresses.kavach.config, note: '24h time-locked rules, allowlists, bound()' },
  { label: 'FleetCap', address: addresses.kavach.fleetCap, note: 'Shared sliding 24h notional cap across all traders' },
  { label: 'kUSDC', address: addresses.tokens.kUSDC.address, note: `${addresses.tokens.kUSDC.decimals} decimals (quote token)` },
  { label: 'kWETH', address: addresses.tokens.kWETH.address, note: `${addresses.tokens.kWETH.decimals} decimals` },
  { label: 'Uniswap v3 pool', address: addresses.pool.address, note: `kUSDC/kWETH, fee ${addresses.pool.fee / 10000}%` },
  { label: 'Uniswap SwapRouter02', address: addresses.uniswap.swapRouter02 },
  { label: 'Uniswap Factory', address: addresses.uniswap.factory },
  { label: 'Uniswap QuoterV2', address: addresses.uniswap.quoterV2 },
  { label: 'Bloxchain BasicFactory', address: addresses.bloxchain.basicFactory },
  { label: 'Bloxchain BasicAccount', address: addresses.bloxchain.basicAccount },
  { label: 'Bloxchain EngineBlox', address: addresses.bloxchain.engineBlox },
];

const ACCOUNT_ROWS: { label: string; address: string; role: string }[] = [
  { label: 'treasury.kavach.eth', address: addresses.accounts.treasury, role: 'Treasury Bloxchain account & Config owner' },
  { label: 'alpha.kavach.eth', address: addresses.accounts.alpha, role: 'Trader Bloxchain account' },
  { label: 'gamma.kavach.eth', address: addresses.accounts.gamma, role: 'Trader Bloxchain account' },
  { label: 'delta.kavach.eth', address: addresses.accounts.delta, role: 'Pre-provisioned replacement trader account' },
  { label: 'analyst signer', address: addresses.accounts.signers.analyst, role: 'Analyst signer EOA (advisory only; no trading seat)' },
  { label: 'guardian', address: addresses.accounts.guardian, role: 'Guardian EOA & Bloxchain broadcaster' },
  { label: 'owner', address: addresses.accounts.owner, role: 'Owner EOA (signs rule changes; guardian submits)' },
  { label: 'risk', address: addresses.accounts.risk, role: 'Risk co-signer (tier 2 approve & freeze)' },
  { label: 'relayer', address: addresses.accounts.relayer, role: 'Relayer (submits signed propose meta-txs only)' },
  { label: 'recovery', address: addresses.accounts.recovery, role: 'Bloxchain recovery role' },
];

const ENS_AGENTS: { label: string; name: string; resolver: string; erc8004Id?: string }[] = [
  { label: 'kavach (root)', name: addresses.ens.name, resolver: addresses.ens.resolvers.kavach },
  { label: 'treasury', name: `treasury.${addresses.ens.name}`, resolver: addresses.ens.resolvers.treasury },
  {
    label: 'alpha',
    name: `alpha.${addresses.ens.name}`,
    resolver: addresses.ens.resolvers.alpha,
    erc8004Id: addresses.ens.erc8004.agentIds.alpha,
  },
  {
    label: 'gamma',
    name: `gamma.${addresses.ens.name}`,
    resolver: addresses.ens.resolvers.gamma,
    erc8004Id: addresses.ens.erc8004.agentIds.gamma,
  },
  {
    label: 'risk',
    name: `risk.${addresses.ens.name}`,
    resolver: addresses.ens.resolvers.risk,
    erc8004Id: addresses.ens.erc8004.agentIds.risk,
  },
  {
    label: 'delta',
    name: `delta.${addresses.ens.name}`,
    resolver: addresses.ens.resolvers.delta,
    erc8004Id: addresses.ens.erc8004.agentIds.delta,
  },
  {
    label: 'analyst',
    name: `analyst.${addresses.ens.name}`,
    resolver: addresses.ens.resolvers.analyst,
    erc8004Id: addresses.ens.erc8004.agentIds.analyst,
  },
];

const ENS_RECORD_KEYS: { key: string; scope: string; writer: string }[] = [
  { key: 'addr', scope: 'Per name', writer: 'Owner' },
  { key: 'kavach.role', scope: 'Per agent', writer: 'Owner (trader / risk / treasury / analyst)' },
  { key: 'kavach.model', scope: 'Per agent', writer: 'Owner (e.g. claude-haiku-5-5)' },
  { key: 'kavach.limits', scope: 'Per agent', writer: 'Owner (JSON mirror of on-chain Config)' },
  { key: 'kavach.status', scope: 'Per agent', writer: 'Agent key only, EAC-scoped to its own resolver/name' },
  { key: 'kavach.signal', scope: 'analyst.kavach.eth', writer: 'Analyst signer only, EAC-scoped to analyst resolver' },
  { key: 'kavach.lossBound', scope: 'kavach.eth root', writer: 'Owner (published bound in base units)' },
  { key: addresses.ens.erc8004.recordKeys.context, scope: 'Per agent', writer: 'Owner (agent context summary)' },
  { key: addresses.ens.erc8004.recordKeys.endpointWeb, scope: 'Per agent', writer: 'Owner (web endpoint URL)' },
  {
    key: addresses.ens.erc8004.recordKeys.registration,
    scope: 'Per agent',
    writer: `Owner (ENSIP-25 registration flag; registry ${addresses.ens.erc8004.registry})`,
  },
];

const KNOWN_LIMITATIONS: {
  issue: string;
  impact: string;
  mitigation: string;
  fix: string;
}[] = [
  {
    issue:
      "Position cap uses the account's raw token balance, so tokens sent directly to an agent count toward its cap",
    impact: "Griefing: an outsider can block an agent's buys by donating tokens. No loss; the bound is unaffected",
    mitigation: 'Guardian can recall funds to the treasury',
    fix: 'Track positions inside the router (Kavach trades only)',
  },
  {
    issue: "A pending TWAP_WINDOW decrease isn't flagged critical on-chain",
    impact: 'Weakens the s_max assumption behind the bound while queued',
    mitigation: '24h time-lock, guardian can cancel; dashboard and MCP flag it amber',
    fix: 'Count it in criticalChangePending and emit the flag in BoundUpdated',
  },
  {
    issue:
      'Environmental rejections (fleet budget used up by other agents, position cap) count toward the 3-in-10-min auto-freeze',
    impact: 'An innocent agent could be frozen',
    mitigation: "Agents preflight every trade and don't send ones that would hit FLEET_CAP or the position cap",
    fix: 'Count only agent-fault rejections (bad pair, zero amount, slippage)',
  },
  {
    issue: 'FleetCap tracks up to 512 live entries; dust trades each take one',
    impact: 'A compromised trader key could fill the window with dust: a liveness problem, not a loss',
    mitigation: 'Guardian can freeze the agent',
    fix: 'Minimum trade size',
  },
  {
    issue: 'received is measured by balance difference',
    impact: 'Fee-on-transfer or rebasing tokens would undercount',
    mitigation: 'By design: the pair allowlist only holds standard tokens, and undercounting fails closed (the trade reverts)',
    fix: 'Keep the allowlist strict',
  },
  {
    issue: 'Thin test pool on Sepolia',
    impact: 'The TWAP is easier to move than on a real pool',
    mitigation: '30-min window, s_max floor, FleetCap',
    fix: 'Deep pools in production',
  },
  {
    issue: 'ENS records are controlled by the owner EOA directly, not by the time-lock or the two-person rule',
    impact:
      'A stolen owner key can rewrite ENS records instantly (e.g. point agent-endpoint[mcp] at a malicious server). Funds stay safe, since enforcement reads Config, but discovery is affected',
    mitigation: 'The dashboard checks ENS limits against Config and flags drift; MCP clients should pin the endpoint',
    fix: 'Move ENS resolver ownership to the treasury Bloxchain account (owner signs, guardian submits)',
  },
  {
    issue: 'Demo key custody: the owner and guardian keystores sit on one laptop',
    impact: "Assumption 1 (not compromised together) doesn't hold for this demo deployment",
    mitigation: 'Testnet only',
    fix: 'Guardian on separate hardware or a Safe multisig run by different people',
  },
  {
    issue: 'MEV can capture up to the slippage floor',
    impact:
      'On a public mempool, sandwich bots may take close to s_max (1%) on each trade. The bound still holds, but it becomes a typical cost, not a rare worst case',
    mitigation: 'None yet',
    fix: 'Private orderflow (e.g. a protected RPC) for the relayer; tighter s_max on deep pools',
  },
  {
    issue: 'Guardian is a single key',
    impact:
      "If it's lost: no tier-3 approvals, cancels or admin broadcasts. If it's inactive, a queued change executes after 24h",
    mitigation: 'Pause is instant',
    fix: 'Multisig guardian + backup guardian + alerts on RuleChangeQueued',
  },
  {
    issue: 'Single relayer',
    impact: "It can't move funds (it only submits signed messages), but it can censor or delay agents",
    mitigation: 'Agents surface failed submissions',
    fix: 'Several relayers holding the relayer role',
  },
  {
    issue: 'cloneBlox needs about 77M gas',
    impact: 'May not fit in a mainnet block',
    mitigation: 'Testnet only',
    fix: 'Lighter factory or proxy-based clones for mainnet',
  },
  {
    issue: 'MCP endpoint rate limit is per serverless instance',
    impact: 'Effective limit can exceed 30/min across Vercel instances',
    mitigation: 'Results cached 10s; endpoint is read-only',
    fix: 'Shared store (e.g. Redis/KV) for the counter',
  },
];

export default function DocsPage() {
  return (
    <div className="min-h-screen bg-fog text-ink">
      <header className="border-b border-steel px-6 py-6 sm:px-12 lg:pl-24 lg:pr-12">
        <div className="flex flex-wrap items-baseline justify-between gap-4">
          <div className="flex flex-wrap items-baseline gap-6">
            <Link href="/" className="font-expanded text-t21">
              Kavach
            </Link>
            <nav aria-label="Primary" className="flex items-center gap-5 text-t17">
              <Link href="/fleet" className="text-steel underline-offset-4 hover:text-ink hover:underline">
                Fleet
              </Link>
              <Link href="/docs" className="font-semibold underline underline-offset-4">
                Docs
              </Link>
            </nav>
          </div>
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer"
            className="text-t17 text-steel underline-offset-4 hover:text-ink hover:underline"
          >
            GitHub
          </a>
        </div>
        <div className="mt-8 max-w-4xl">
          <h1 className="font-expanded text-t33 sm:text-t42">Kavach documentation</h1>
          <p className="mt-3 text-steel">
            Bounded-loss control plane for AI agent fleets on Ethereum Sepolia (chain {addresses.chainId}).
          </p>
          <nav aria-label="On this page" className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-t17">
            {SECTIONS.map((s) => (
              <a key={s.id} href={`#${s.id}`} className="underline underline-offset-4">
                {s.label}
              </a>
            ))}
          </nav>
        </div>
      </header>

      <main className="max-w-4xl space-y-16 px-6 py-12 sm:px-12 lg:pl-24 lg:pr-12">
        {/* 1. What Kavach is */}
        <section id="what-kavach-is" className="scroll-mt-8">
          <h2 className="text-t33">What Kavach is</h2>
          <p className="mt-4">
            Kavach is an on-chain control plane that caps the maximum amount an AI agent fleet can lose while a rule
            change waits in a 24-hour time-lock — even if every agent key and the admin key are stolen.
          </p>
          <p className="mt-3">
            Exfiltration is 0 because swaps always return output to the agent&apos;s own governed account and agents have
            no transfer or arbitrary approve permissions. Execution loss (slippage plus pool fees) is capped by the
            published bound <span className="font-semibold">B</span>:
          </p>
          <p
            className="tnum mt-6 border-l-2 border-steel pl-4 text-t21 sm:text-t27"
            aria-label="B equals C fleet times ceiling of T over W times s max plus f pool"
          >
            B(T) = C<sub className="text-[14px]">fleet</sub> × ⌈T / W⌉ × (s<sub className="text-[14px]">max</sub> + f
            <sub className="text-[14px]">pool</sub>)
          </p>
          <dl className="tnum mt-6 border-t border-steel">
            <div className="grid grid-cols-1 border-b border-steel py-2 sm:grid-cols-[10rem_1fr]">
              <dt className="font-semibold">
                C<sub>fleet</sub>
              </dt>
              <dd>{PARAMS.cFleet.toLocaleString('en-US')} {PARAMS.token} shared notional cap per sliding window</dd>
            </div>
            <div className="grid grid-cols-1 border-b border-steel py-2 sm:grid-cols-[10rem_1fr]">
              <dt className="font-semibold">W</dt>
              <dd>{PARAMS.windowHours} hours (FleetCap sliding window)</dd>
            </div>
            <div className="grid grid-cols-1 border-b border-steel py-2 sm:grid-cols-[10rem_1fr]">
              <dt className="font-semibold">T</dt>
              <dd>{PARAMS.timelockHours} hours (Config rule-change time-lock)</dd>
            </div>
            <div className="grid grid-cols-1 border-b border-steel py-2 sm:grid-cols-[10rem_1fr]">
              <dt className="font-semibold">
                s<sub>max</sub>
              </dt>
              <dd>{(PARAMS.sMax * 100).toFixed(0)}% max slippage vs 30-minute Uniswap v3 TWAP</dd>
            </div>
            <div className="grid grid-cols-1 border-b border-steel py-2 sm:grid-cols-[10rem_1fr]">
              <dt className="font-semibold">
                f<sub>pool</sub>
              </dt>
              <dd>{(PARAMS.fPool * 100).toFixed(1)}% Uniswap v3 pool fee</dd>
            </div>
            <div className="grid grid-cols-1 border-b border-steel py-2 sm:grid-cols-[10rem_1fr]">
              <dt className="font-semibold">Published B</dt>
              <dd className="font-semibold">
                {BOUND.amount} {BOUND.token} per {BOUND.windowHours} hours (computed live by <code>Config.bound()</code>)
              </dd>
            </div>
          </dl>

          <p className="mt-4 border-l-2 border-steel pl-3 text-steel">
            <span className="font-semibold text-ink">Market exposure (not included in the bound):</span> The bound
            covers losses from trading through Kavach (slippage + fees). Price moves on held positions are separate,
            capped per agent by position caps (20,000 kUSDC / 5 kWETH).
          </p>

          <h3 className="mt-8 text-t21">Assumptions B depends on</h3>
          <ol className="mt-3 list-decimal space-y-2 pl-6">
            {ASSUMPTIONS.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ol>
          <h3 className="mt-6 text-t21">What B does not cover</h3>
          <ul className="mt-3 list-disc space-y-2 pl-6">
            {NOT_COVERED.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </section>

        {/* 2. How a trade flows */}
        <section id="how-a-trade-flows" className="scroll-mt-8 border-t border-steel pt-12">
          <h2 className="text-t33">How a trade flows</h2>
          <p className="mt-4">
            Every trade follows one fixed on-chain path:{' '}
            <span className="font-semibold">propose → tier → TWAP floor → FleetCap → execute</span>.
          </p>
          <ol className="mt-6 list-decimal space-y-4 pl-6">
            <li>
              <span className="font-semibold">Propose:</span> An active trader agent signs a Bloxchain meta-transaction for{' '}
              <code>KavachRouter.propose(Trade)</code>, and the relayer submits it. The agent&apos;s governed account can
              call no other contract and has no recipient parameter — swap output always returns to the agent&apos;s own
              account.
            </li>
            <li>
              <span className="font-semibold">Tier:</span> Trade notional (in <code>kUSDC</code>) is compared against{' '}
              <code>Config.t1()</code> and <code>Config.t2()</code>:
              <ul className="mt-2 list-disc space-y-1 pl-6 text-steel">
                <li>Tier 1 (&lt; T1): executes immediately inside <code>propose()</code>.</li>
                <li>Tier 2 (T1 to T2): held with a deadline; the deterministic <code>risk</code> agent (no LLM) or guardian co-signs.</li>
                <li>Tier 3 (&gt; T2): held with a deadline; only the human <code>guardian</code> can approve in MetaMask.</li>
              </ul>
            </li>
            <li>
              <span className="font-semibold">TWAP floor &amp; position cap:</span> <code>KavachRouter</code> checks that
              the token pair and fee tier are allowlisted in <code>Config</code>, computes the 30-minute Uniswap v3 TWAP
              quote via <code>pool.observe()</code>, and enforces{' '}
              <code>effectiveMinOut = max(agentMinOut, twapQuote × (1 − s_max))</code>. Post-trade balance must stay
              within <code>Config.positionCap(tokenOut)</code>.
            </li>
            <li>
              <span className="font-semibold">FleetCap:</span> Before swapping (both immediate Tier 1 and approved Tier
              2/3), <code>KavachRouter</code> calls <code>FleetCap.consume(notional)</code>, enforcing one shared cap{' '}
              <code>C_fleet</code> over an exact sliding 24-hour window across all traders.
            </li>
            <li>
              <span className="font-semibold">Execute (or auto-freeze):</span> Uniswap v3 <code>SwapRouter02</code> swaps
              with <code>recipient = agentAccount</code> and the router verifies the balance delta. Held trades re-check
              TWAP, position caps, and <code>FleetCap</code> on <code>approve(opId)</code> and expire if missed. Three
              counted rejections within 10 minutes automatically freeze the agent on-chain (<code>AgentFrozen</code>).
            </li>
          </ol>
        </section>

        {/* 3. Rule changes */}
        <section id="rule-changes" className="scroll-mt-8 border-t border-steel pt-12">
          <h2 className="text-t33">Rule changes</h2>
          <p className="mt-4">
            <code>Config</code> stores all fleet rules: <code>C_FLEET</code>, <code>THRESHOLDS</code>,{' '}
            <code>S_MAX_BPS</code>, <code>TWAP_WINDOW</code>, <code>HOLD_PERIOD</code>, <code>POSITION_CAP</code>,{' '}
            <code>PAIR</code>, <code>TRADER</code>, role addresses, and <code>UNPAUSE</code> / <code>UNFREEZE</code>.
          </p>
          <ul className="mt-4 list-disc space-y-2 pl-6">
            <li>
              <span className="font-semibold">24h time-lock:</span> Every rule change goes through{' '}
              <code>queueChange</code> → 24-hour <code>DELAY</code> → <code>executeChange</code> (with a 7-day grace
              window and max 32 pending changes). Unpausing and unfreezing are also time-locked.
            </li>
            <li>
              <span className="font-semibold">Owner signs, guardian submits:</span> <code>Config</code> is owned by the{' '}
              <code>treasury</code> Bloxchain governed account. Bloxchain rule-change operations enforce a two-person
              rule: the owner EOA signs the request, and only the guardian (broadcaster) can submit it. Neither agents
              nor the relayer can submit rule changes.
            </li>
            <li>
              <span className="font-semibold">Guardian cancels &amp; instant pause:</span> While a change sits in the
              24-hour queue, the dashboard classifies whether it changes <code>B</code> (red), weakens the TWAP assumption
              (amber), or leaves max loss unchanged (neutral). The guardian can cancel any queued change via{' '}
              <code>Config.cancelChange(id)</code> and can call <code>pause()</code> or <code>freeze(account)</code>{' '}
              immediately.
            </li>
          </ul>
        </section>

        {/* 4. Connect your agent */}
        <section id="connect-your-agent" className="scroll-mt-8 border-t border-steel pt-12">
          <h2 className="text-t33">Connect your agent</h2>
          <p className="mt-4">
            Kavach exposes a stateless, read-only Streamable HTTP MCP endpoint backed by the same{' '}
            <code>readcore.ts</code> implementation as the local stdio server. No private keys exist in the HTTP server.
          </p>
          <p className="mt-3">
            <span className="font-semibold">MCP endpoint:</span>{' '}
            <a href={MCP_ENDPOINT} target="_blank" rel="noreferrer" className="break-all underline underline-offset-4">
              {MCP_ENDPOINT}
            </a>
          </p>

          <h3 className="mt-6 text-t21">Claude Code</h3>
          <pre className="mt-2 overflow-x-auto rounded-ctl bg-ink p-4 text-[15px] text-fog">
            <code>{CLAUDE_CODE_CMD}</code>
          </pre>

          <h3 className="mt-6 text-t21">Claude Desktop (HTTP read-only)</h3>
          <pre className="mt-2 overflow-x-auto rounded-ctl bg-ink p-4 text-[15px] text-fog">
            <code>{CLAUDE_DESKTOP_HTTP}</code>
          </pre>

          <h3 className="mt-6 text-t21">Claude Desktop (local stdio with delta trading)</h3>
          <p className="mt-2 text-steel">
            Leave <code>DELTA_PK</code> and <code>RELAYER_PK</code> out for read-only stdio, and drop{' '}
            <code>KAVACH_MCP_DRY_RUN</code> only when ready to broadcast transactions.
          </p>
          <pre className="mt-2 overflow-x-auto rounded-ctl bg-ink p-4 text-[15px] text-fog">
            <code>{CLAUDE_DESKTOP_STDIO}</code>
          </pre>

          <h3 className="mt-8 text-t21">Available tools</h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[600px] border-collapse text-left text-t17">
              <thead>
                <tr className="border-b border-steel">
                  <th scope="col" className="py-2 pr-4 font-semibold">Tool</th>
                  <th scope="col" className="py-2 pr-4 font-semibold">Transport</th>
                  <th scope="col" className="py-2 pr-4 font-semibold">Keys</th>
                  <th scope="col" className="py-2 font-semibold">What it does</th>
                </tr>
              </thead>
              <tbody>
                {MCP_TOOLS.map((t) => (
                  <tr key={t.name} className="border-b border-steel align-top">
                    <td className="py-2.5 pr-4 font-semibold"><code>{t.name}</code></td>
                    <td className="py-2.5 pr-4 text-steel">{t.transport}</td>
                    <td className="py-2.5 pr-4 text-steel">{t.keys}</td>
                    <td className="py-2.5">{t.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 5. Contracts & ENS */}
        <section id="contracts-and-ens" className="scroll-mt-8 border-t border-steel pt-12">
          <h2 className="text-t33">Contracts &amp; ENS</h2>
          <p className="mt-4">
            All addresses below are read directly from <code>shared/addresses.json</code> on Ethereum Sepolia (chain ID{' '}
            {addresses.chainId}).
          </p>

          <h3 className="mt-6 text-t21">Contracts &amp; tokens</h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[600px] border-collapse text-left text-t17">
              <thead>
                <tr className="border-b border-steel">
                  <th scope="col" className="py-2 pr-4 font-semibold">Component</th>
                  <th scope="col" className="py-2 pr-4 font-semibold">Address</th>
                  <th scope="col" className="py-2 font-semibold">Notes</th>
                </tr>
              </thead>
              <tbody>
                {CONTRACT_ROWS.map((c) => (
                  <tr key={c.label} className="border-b border-steel align-top">
                    <td className="py-2.5 pr-4 font-semibold">{c.label}</td>
                    <td className="tnum py-2.5 pr-4">
                      <a
                        href={etherscanAddr(c.address)}
                        target="_blank"
                        rel="noreferrer"
                        className="underline underline-offset-4"
                      >
                        {c.address}
                      </a>
                    </td>
                    <td className="py-2.5 text-steel">{c.note ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="mt-8 text-t21">Governed accounts &amp; human/runtime roles</h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[600px] border-collapse text-left text-t17">
              <thead>
                <tr className="border-b border-steel">
                  <th scope="col" className="py-2 pr-4 font-semibold">Account / role</th>
                  <th scope="col" className="py-2 pr-4 font-semibold">Address</th>
                  <th scope="col" className="py-2 font-semibold">Permission scope</th>
                </tr>
              </thead>
              <tbody>
                {ACCOUNT_ROWS.map((a) => (
                  <tr key={a.label} className="border-b border-steel align-top">
                    <td className="py-2.5 pr-4 font-semibold">{a.label}</td>
                    <td className="tnum py-2.5 pr-4">
                      <a
                        href={etherscanAddr(a.address)}
                        target="_blank"
                        rel="noreferrer"
                        className="underline underline-offset-4"
                      >
                        {a.address}
                      </a>
                    </td>
                    <td className="py-2.5 text-steel">{a.role}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="mt-8 text-t21">ENSv2 names &amp; per-agent resolvers</h3>
          <p className="mt-2 text-steel">
            Universal Resolver:{' '}
            <a
              href={etherscanAddr(addresses.ens.universalResolver)}
              target="_blank"
              rel="noreferrer"
              className="tnum underline underline-offset-4"
            >
              {addresses.ens.universalResolver}
            </a>{' '}
            · UserRegistry:{' '}
            <a
              href={etherscanAddr(addresses.ens.userRegistry)}
              target="_blank"
              rel="noreferrer"
              className="tnum underline underline-offset-4"
            >
              {addresses.ens.userRegistry}
            </a>
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[600px] border-collapse text-left text-t17">
              <thead>
                <tr className="border-b border-steel">
                  <th scope="col" className="py-2 pr-4 font-semibold">ENS name</th>
                  <th scope="col" className="py-2 pr-4 font-semibold">Permissioned Resolver</th>
                  <th scope="col" className="py-2 font-semibold">ERC-8004 ID</th>
                </tr>
              </thead>
              <tbody>
                {ENS_AGENTS.map((e) => (
                  <tr key={e.name} className="border-b border-steel align-top">
                    <td className="py-2.5 pr-4 font-semibold">
                      <a href={ensAppUrl(e.name)} target="_blank" rel="noreferrer" className="underline underline-offset-4">
                        {e.name}
                      </a>
                    </td>
                    <td className="tnum py-2.5 pr-4">
                      <a
                        href={etherscanAddr(e.resolver)}
                        target="_blank"
                        rel="noreferrer"
                        className="underline underline-offset-4"
                      >
                        {e.resolver}
                      </a>
                    </td>
                    <td className="tnum py-2.5 text-steel">
                      {e.erc8004Id ? (
                        <a
                          href={`https://sepolia.etherscan.io/token/${addresses.ens.erc8004.registry}?a=${e.erc8004Id}`}
                          target="_blank"
                          rel="noreferrer"
                          className="underline underline-offset-4"
                        >
                          #{e.erc8004Id}
                        </a>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="mt-8 text-t21">ENS record keys</h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[600px] border-collapse text-left text-t17">
              <thead>
                <tr className="border-b border-steel">
                  <th scope="col" className="py-2 pr-4 font-semibold">Record key</th>
                  <th scope="col" className="py-2 pr-4 font-semibold">Scope</th>
                  <th scope="col" className="py-2 font-semibold">Who can write</th>
                </tr>
              </thead>
              <tbody>
                {ENS_RECORD_KEYS.map((r) => (
                  <tr key={r.key} className="border-b border-steel align-top">
                    <td className="py-2.5 pr-4 font-semibold"><code>{r.key}</code></td>
                    <td className="py-2.5 pr-4 text-steel">{r.scope}</td>
                    <td className="py-2.5">{r.writer}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 6. Security model */}
        <section id="security-model" className="scroll-mt-8 border-t border-steel pt-12">
          <h2 className="text-t33">Security model</h2>
          <div className="mt-6 grid grid-cols-1 gap-8 md:grid-cols-2">
            <div className="border-t border-steel pt-4">
              <h3 className="text-t21">Stolen agent key</h3>
              <p className="mt-3 font-semibold text-settled">What it can do</p>
              <ul className="mt-2 list-disc space-y-1.5 pl-6">
                <li>Sign <code>KavachRouter.propose(Trade)</code> meta-txs for its own governed account only.</li>
                <li>Write its own <code>kavach.status</code> ENS record on its own per-agent resolver.</li>
                <li>Consume up to the remaining 24h <code>FleetCap</code> notional under TWAP and position limits.</li>
              </ul>
              <p className="mt-4 font-semibold text-oxblood">What it cannot do</p>
              <ul className="mt-2 list-disc space-y-1.5 pl-6">
                <li>Transfer funds out (<code>NoPermission</code>) or call Uniswap directly (<code>TargetNotWhitelisted</code>).</li>
                <li>Set a recipient address or weaken the 30-minute TWAP <code>minOut</code> floor.</li>
                <li>Approve Tier 3 trades, modify <code>Config</code>, or touch another agent&apos;s account or ENS name.</li>
                <li>Keep retrying bad trades: 3 counted rejections in 10 minutes auto-freeze the account on-chain.</li>
              </ul>
            </div>

            <div className="border-t border-steel pt-4">
              <h3 className="text-t21">Stolen admin (owner) key</h3>
              <p className="mt-3 font-semibold text-settled">What it can do</p>
              <ul className="mt-2 list-disc space-y-1.5 pl-6">
                <li>Queue rule changes in <code>Config</code> (which must wait 24 hours before taking effect).</li>
                <li>Sign Bloxchain configuration requests (cannot execute until the guardian submits them).</li>
                <li>Update root <code>kavach.eth</code> ENS metadata records (does not move funds).</li>
              </ul>
              <p className="mt-4 font-semibold text-oxblood">What it cannot do</p>
              <ul className="mt-2 list-disc space-y-1.5 pl-6">
                <li>Drain treasury or agent accounts directly or bypass the 24h <code>Config</code> time-lock.</li>
                <li>Submit Bloxchain config changes alone without the guardian broadcaster.</li>
                <li>Stop the guardian from pausing the fleet, cancelling queued changes, or recalling funds to treasury.</li>
                <li>Exhaust gas on cancel: pending queue is capped at 32 items (<code>MAX_PENDING</code>).</li>
              </ul>
            </div>
          </div>
        </section>

        {/* 7. Known limitations */}
        <section id="known-limitations" className="scroll-mt-8 border-t border-steel pt-12 pb-8">
          <h2 className="text-t33">Known limitations</h2>
          <p className="mt-4">
            Kavach is unaudited hackathon code. An outside review of <code>contracts/src/</code> and our own review
            raised the points below; this is our assessment.
          </p>
          <div className="mt-6 overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left text-t17">
              <thead>
                <tr className="border-b border-steel">
                  <th scope="col" className="w-[26%] py-2 pr-4 font-semibold">Issue</th>
                  <th scope="col" className="w-[26%] py-2 pr-4 font-semibold">Impact</th>
                  <th scope="col" className="w-[24%] py-2 pr-4 font-semibold">Mitigation today</th>
                  <th scope="col" className="w-[24%] py-2 font-semibold">Planned fix</th>
                </tr>
              </thead>
              <tbody>
                {KNOWN_LIMITATIONS.map((row) => (
                  <tr key={row.issue} className="border-b border-steel align-top">
                    <td className="py-3 pr-4 font-semibold">{row.issue}</td>
                    <td className="py-3 pr-4">{row.impact}</td>
                    <td className="py-3 pr-4 text-steel">{row.mitigation}</td>
                    <td className="py-3 text-steel">{row.fix}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
