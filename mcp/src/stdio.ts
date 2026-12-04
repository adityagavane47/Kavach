/**
 * Kavach MCP server, stdio transport ONLY. Tools: the five read tools + propose_trade (delta seat).
 * propose_trade is never registered anywhere else; the HTTP route lists read tools only.
 *
 * stdout is the protocol channel: all logging goes to stderr, and never includes key material.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { decodeEventLog, type Hex } from 'viem';
import { z } from 'zod';
import { ROUTER_ABI, addresses, publicClient, readTools, txUrl } from './chain.js';
import { deltaSeat } from './delta.js';
import { ToolInputError, formatUnits, parseDecimal, toJson } from './readcore.js';
import { DeltaSigner, scrub } from './signer.js';

const signer = new DeltaSigner();
const FORCE_DRY_RUN = process.env.KAVACH_MCP_DRY_RUN === '1';

/** Sanity ceilings on amountIn, identical to agents/src/config.ts. The contracts enforce the real caps. */
const MAX_IN = {
  kUSDC: BigInt(process.env.MAX_AMOUNT_IN_KUSDC ?? '100000') * 10n ** 6n,
  kWETH: BigInt(process.env.MAX_AMOUNT_IN_KWETH ?? '100') * 10n ** 18n,
};

const ProposeInput = z
  .object({
    tokenIn: z.string().min(1).max(64),
    amountIn: z.string().regex(/^\d+(\.\d+)?$/, 'amountIn must be a plain decimal number'),
    dry_run: z.boolean().optional(),
  })
  .strict(); // no recipient, no tokenOut, no minOut: unknown fields are errors

const PROPOSE_TOOL = {
  name: 'propose_trade',
  description:
    'Propose a swap as the DELTA trader seat (kUSDC <-> kWETH on the one Uniswap v3 pool). Signs a meta-tx as delta; the relayer submits it. minOut is always the TWAP floor, the recipient is always the delta account, and the router applies every on-chain check (caps, tiers, TWAP). Returns opId, tier and status (executed / held / rejected + reason) with a tx link. Set dry_run=true to simulate only: nothing is sent. WRITE TOOL: stdio only.',
  inputSchema: {
    type: 'object',
    properties: {
      tokenIn: { type: 'string', description: 'kUSDC, kWETH, or the token address. tokenOut is the other token.' },
      amountIn: { type: 'string', description: 'Human decimal amount of tokenIn, e.g. "250".' },
      dry_run: { type: 'boolean', description: 'Simulate only (default false). The env KAVACH_MCP_DRY_RUN=1 forces this on.' },
    },
    required: ['tokenIn', 'amountIn'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
};

async function proposeTrade(raw: unknown): Promise<Record<string, unknown>> {
  const parsed = ProposeInput.safeParse(raw);
  if (!parsed.success) throw new ToolInputError(parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
  const { amountIn: amountText, dry_run } = parsed.data;
  const dryRun = FORCE_DRY_RUN || dry_run === true;

  const tokenIn = readTools.helpers.resolveToken(parsed.data.tokenIn);
  const symbol = readTools.helpers.symbolOf(tokenIn) as 'kUSDC' | 'kWETH';
  const decimals = readTools.helpers.decimalsOf(tokenIn);
  let amountIn: bigint;
  try {
    amountIn = parseDecimal(amountText, decimals);
  } catch (e) {
    throw new ToolInputError((e as Error).message);
  }
  if (amountIn === 0n) throw new ToolInputError('amountIn must be greater than zero');
  if (amountIn > MAX_IN[symbol]) {
    throw new ToolInputError(`amountIn exceeds the sanity ceiling of ${formatUnits(MAX_IN[symbol], decimals)} ${symbol} for this tool`);
  }

  // 1. Is the seat live?
  const seat = await deltaSeat();
  if (!seat.active) return { ok: false, error: seat.reason, ...(seat.eta ? { activatesAt: new Date(seat.eta * 1000).toISOString() } : {}) };

  // 2. Preview through the router's own checks. A proposal the router would reject is NOT sent: rejections count
  //    toward the 3-strikes auto-freeze of delta's account.
  const preview = (await readTools.checkTrade({ agent: 'delta', tokenIn, amountIn: amountText })) as Record<string, any>;
  const summary = {
    tier: preview.tier ?? null,
    notional: preview.notional ?? null,
    minOut: preview.twap?.minOutFloor ?? null,
    expectedOut: preview.twap?.expectedOut ?? null,
  };
  if (preview.wouldReject || preview.wouldRevert || !preview.minOut) {
    return {
      ok: true,
      status: 'rejected',
      reason: preview.rejectReason ?? preview.twapError ?? 'TWAP unavailable',
      sent: false,
      note: 'Preflight rejection: the router would reject or revert this proposal, so nothing was signed or sent and no rejection was recorded against delta.',
      checks: preview.checks,
      ...summary,
    };
  }

  const tokenOut = (tokenIn === addresses.tokens.kUSDC.address ? addresses.tokens.kWETH.address : addresses.tokens.kUSDC.address) as Hex;
  const trade = {
    tokenIn: tokenIn as Hex,
    tokenOut,
    fee: addresses.pool.fee,
    amountIn,
    minOut: BigInt(preview.minOut as string), // the TWAP floor; the router enforces max(this, floor) anyway
  };

  // 3. Dry run: sign and strictly simulate the relayer submission, send nothing.
  if (dryRun) {
    if (!signer.hasKeys()) {
      return {
        ok: true, status: 'dry-run', sent: false, signatureSimulated: false,
        note: 'DELTA_PK / RELAYER_PK are not set, so only the on-chain check preview ran. Nothing was signed or sent.',
        wouldBe: preview.tier === 1 ? 'executed' : 'held', ...summary, checks: preview.checks,
      };
    }
    const sim = await signer.simulate(trade);
    return {
      ok: sim.ok, status: 'dry-run', sent: false, signatureSimulated: true,
      simulation: sim.ok ? 'meta-tx signed and strictly simulated: would be accepted' : `simulation failed: ${sim.error}`,
      wouldBe: preview.tier === 1 ? 'executed' : 'held', ...summary, checks: preview.checks,
    };
  }

  // 4. Live: sign as delta, relayer submits.
  const hash = await signer.propose(trade);
  const receipt = await publicClient.getTransactionReceipt({ hash });
  const delta = addresses.accounts.delta.toLowerCase();
  let result: Record<string, unknown> | undefined;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== addresses.kavach.router.toLowerCase()) continue;
    let ev;
    try {
      ev = decodeEventLog({ abi: ROUTER_ABI, data: log.data, topics: log.topics });
    } catch {
      continue;
    }
    const a = ev.args as Record<string, any>;
    if (String(a.account).toLowerCase() !== delta) continue;
    if (ev.eventName === 'TradeExecuted') {
      result = {
        status: 'executed', opId: String(a.opId),
        amountIn: { token: symbol, human: formatUnits(a.amountIn, decimals) },
        amountOut: { token: readTools.helpers.symbolOf(tokenOut), human: formatUnits(a.amountOut, readTools.helpers.decimalsOf(tokenOut)) },
      };
    } else if (ev.eventName === 'TradeHeld') {
      result = {
        status: 'held', opId: String(a.opId), tier: Number(a.tier),
        deadline: new Date(Number(a.deadline) * 1000).toISOString(),
        approver: Number(a.tier) === 2 ? 'risk co-signer or guardian' : 'guardian',
      };
    } else if (ev.eventName === 'TradeRejected') {
      const hex = a.reason as string;
      const reason = Buffer.from(hex.slice(2), 'hex').toString('utf8').replace(/\0+/g, '');
      result = { status: 'rejected', reason, opId: '0' };
    }
  }
  return {
    ok: true,
    sent: true,
    ...(result ?? { status: 'unknown', note: 'transaction mined but no router event for delta was found' }),
    tier: (result as any)?.tier ?? preview.tier ?? null,
    minOut: summary.minOut,
    tx: hash,
    txUrl: txUrl(hash),
  };
}

const server = new Server({ name: 'kavach', version: '0.1.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...readTools.tools, PROPOSE_TOOL] }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  try {
    const out = name === 'propose_trade' ? await proposeTrade(args ?? {}) : await readTools.call(name, (args ?? {}) as Record<string, unknown>);
    return { content: [{ type: 'text', text: toJson(out) }] };
  } catch (e) {
    const msg = e instanceof ToolInputError ? e.message : scrub(String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message)).slice(0, 400);
    return { isError: true, content: [{ type: 'text', text: msg }] };
  }
});

await server.connect(new StdioServerTransport());
console.error(`[kavach-mcp] stdio ready (chain ${addresses.chainId}, router ${addresses.kavach.router}, dry-run forced: ${FORCE_DRY_RUN})`);
