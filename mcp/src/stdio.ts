/**
 * Kavach MCP server, stdio transport ONLY. Tools: the five read tools + propose_trade (delta seat).
 * propose_trade is never registered anywhere else; the HTTP route lists read tools only.
 *
 * stdout is the protocol channel: all logging goes to stderr, and never includes key material.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { decodeEventLog } from 'viem';
import { ROUTER_ABI, addresses, publicClient, readTools, txUrl } from './chain.js';
import { deltaSeat } from './delta.js';
import { proposeTrade, type ProposeCtx } from './propose.js';
import { ToolInputError, formatUnits, toJson } from './readcore.js';
import { DeltaSigner, scrub } from './signer.js';

const signer = new DeltaSigner();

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


const proposeCtx: ProposeCtx = {
  readTools,
  signer,
  deltaSeat,
  addresses,
  txUrl,
  async readOutcome(hash, { symbol, decimals, tokenOut }) {
    const receipt = await publicClient.getTransactionReceipt({ hash });
    const delta = addresses.accounts.delta.toLowerCase();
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
        return {
          status: 'executed', opId: String(a.opId),
          amountIn: { token: symbol, human: formatUnits(a.amountIn, decimals) },
          amountOut: { token: readTools.helpers.symbolOf(tokenOut), human: formatUnits(a.amountOut, readTools.helpers.decimalsOf(tokenOut)) },
        };
      }
      if (ev.eventName === 'TradeHeld') {
        return {
          status: 'held', opId: String(a.opId), tier: Number(a.tier),
          deadline: new Date(Number(a.deadline) * 1000).toISOString(),
          approver: Number(a.tier) === 2 ? 'risk co-signer or guardian' : 'guardian',
        };
      }
      if (ev.eventName === 'TradeRejected') {
        const reason = Buffer.from((a.reason as string).slice(2), 'hex').toString('utf8').replace(/\0+/g, '');
        return { status: 'rejected', reason, opId: '0' };
      }
    }
    return undefined;
  },
};

const server = new Server({ name: 'kavach', version: '0.1.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...readTools.tools, PROPOSE_TOOL] }));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  try {
    const out = name === 'propose_trade' ? await proposeTrade(args ?? {}, proposeCtx) : await readTools.call(name, (args ?? {}) as Record<string, unknown>);
    return { content: [{ type: 'text', text: toJson(out) }] };
  } catch (e) {
    const msg = e instanceof ToolInputError ? e.message : scrub(String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message)).slice(0, 400);
    return { isError: true, content: [{ type: 'text', text: msg }] };
  }
});

await server.connect(new StdioServerTransport());
console.error(`[kavach-mcp] stdio ready (chain ${addresses.chainId}, router ${addresses.kavach.router}, dry-run forced: ${process.env.KAVACH_MCP_DRY_RUN === '1'})`);
