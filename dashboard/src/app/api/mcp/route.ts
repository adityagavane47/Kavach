/**
 * Kavach MCP over HTTP: READ-ONLY. Stateless Streamable-HTTP (JSON responses, no sessions, no SSE).
 *
 * Why hand-rolled instead of mcp-handler / the MCP SDK: those packages would have to be added to
 * dashboard/package.json, and this route is the only file allowed to change in dashboard/. The protocol surface
 * here is four methods (initialize, ping, tools/list, tools/call), so it is small enough to own.
 *
 * The tool logic is mcp/src/readcore.ts, a zero-import module shared byte-for-byte with the stdio server, so the
 * two transports cannot drift. Only read tools exist here: propose_trade is stdio-only and is not even listed.
 * No key is read anywhere in this file.
 */
import { decodeEventLog, recoverMessageAddress, type Abi, type Hex } from 'viem';
import { normalize } from 'viem/ens';
import addresses from '@shared/addresses.json';
import {
  CORE_DEPLOY_BLOCK,
  configAbi,
  fleetCapAbi,
  logsClient,
  publicClient,
  routerAbi,
} from '@/lib/chain';
import {
  ToolInputError,
  createReadTools,
  toJson,
  type CoreDeps,
  type ReadTools,
  type SharedAddresses,
} from '../../../../../mcp/src/readcore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY_BYTES = 16 * 1024;
const CACHE_TTL_MS = 10_000;

let tools: ReadTools | undefined;
const getTools = (): ReadTools => {
  tools ??= createReadTools({
    client: publicClient as unknown as CoreDeps['client'],
    logsClient: logsClient as unknown as CoreDeps['logsClient'],
    addresses: addresses as unknown as SharedAddresses,
    abis: { router: routerAbi, config: configAbi, fleetCap: fleetCapAbi },
    decodeEventLog: (a) => decodeEventLog({ abi: a.abi as Abi, data: a.data, topics: a.topics as [Hex, ...Hex[]] }) as never,
    normalize,
    recoverMessageAddress,
    coreDeployBlock: CORE_DEPLOY_BLOCK,
  });
  return tools;
};

// Public endpoint in front of an RPC quota: share identical reads for a few seconds.
const cache = new Map<string, { at: number; p: Promise<string> }>();
function cached(key: string, run: () => Promise<string>): Promise<string> {
  const now = Date.now();
  for (const [k, v] of cache) if (now - v.at > CACHE_TTL_MS) cache.delete(k);
  const hit = cache.get(key);
  if (hit) return hit.p;
  const p = run();
  cache.set(key, { at: now, p });
  p.catch(() => cache.delete(key));
  return p;
}

// Per-IP sliding window (in-memory; per serverless instance, which is fine as a courtesy limit on Vercel).
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;
const hits = new Map<string, number[]>();
/** Returns 0 if allowed, else seconds until the oldest hit leaves the window. */
function rateLimit(ip: string): number {
  const now = Date.now();
  for (const [k, ts] of hits) if (ts[ts.length - 1] <= now - RATE_WINDOW_MS) hits.delete(k);
  const recent = (hits.get(ip) ?? []).filter((t) => t > now - RATE_WINDOW_MS);
  if (recent.length >= RATE_LIMIT) {
    hits.set(ip, recent);
    return Math.max(1, Math.ceil((recent[0] + RATE_WINDOW_MS - now) / 1000));
  }
  recent.push(now);
  hits.set(ip, recent);
  return 0;
}
const clientIp = (req: Request): string => req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, accept, mcp-protocol-version, mcp-session-id',
  'access-control-max-age': '86400',
};

type Id = string | number | null;
interface RpcRequest {
  jsonrpc?: string;
  id?: Id;
  method?: string;
  params?: Record<string, unknown>;
}

const ok = (id: Id, result: unknown) => ({ jsonrpc: '2.0', id, result });
const fail = (id: Id, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(msg: RpcRequest): Promise<unknown | undefined> {
  const isNotification = msg.id === undefined;
  const id: Id = msg.id ?? null;
  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return isNotification ? undefined : fail(id, -32600, 'Invalid Request');

  switch (msg.method) {
    case 'initialize': {
      const asked = String(msg.params?.protocolVersion ?? '');
      return ok(id, {
        protocolVersion: SUPPORTED_PROTOCOLS.includes(asked) ? asked : SUPPORTED_PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'kavach-readonly', version: '0.1.0' },
        instructions:
          'Read-only view of the Kavach fleet on Ethereum Sepolia: the loss bound, limits, agents, activity, and a simulate-only trade check. This endpoint cannot sign or send anything.',
      });
    }
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return ok(id, { tools: getTools().tools });
    case 'tools/call': {
      const name = String(msg.params?.name ?? '');
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      if (!getTools().tools.some((t) => t.name === name)) {
        return ok(id, {
          isError: true,
          content: [{ type: 'text', text: `unknown tool "${name.slice(0, 40)}": this HTTP endpoint serves read tools only (write tools exist on stdio only)` }],
        });
      }
      try {
        const text = await cached(`${name}:${JSON.stringify(args)}`, async () => toJson(await getTools().call(name, args)));
        return ok(id, { content: [{ type: 'text', text }] });
      } catch (e) {
        const m = e instanceof ToolInputError ? e.message : String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message).slice(0, 300);
        return ok(id, { isError: true, content: [{ type: 'text', text: m }] });
      }
    }
    default:
      return isNotification ? undefined : fail(id, -32601, `Method not found: ${msg.method.slice(0, 60)}`);
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS } });

export async function POST(req: Request): Promise<Response> {
  const retryAfter = rateLimit(clientIp(req));
  if (retryAfter > 0) {
    return new Response(JSON.stringify(fail(null, -32029, 'rate limited')), {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': String(retryAfter), ...CORS },
    });
  }
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return json(fail(null, -32600, 'Request too large'), 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(fail(null, -32700, 'Parse error'), 400);
  }
  const batch = Array.isArray(body);
  const msgs = (batch ? body : [body]) as RpcRequest[];
  if (msgs.length === 0 || msgs.length > 10) return json(fail(null, -32600, 'Invalid batch'), 400);

  const out = (await Promise.all(msgs.map((m) => handle(m ?? {})))).filter((r) => r !== undefined);
  // Notifications / responses only: acknowledge with 202 and no body (Streamable HTTP).
  if (out.length === 0) return new Response(null, { status: 202, headers: CORS });
  return json(batch ? out : out[0]);
}

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: CORS });
}

/** Stateless server: no standalone SSE stream and no sessions to terminate. */
const notAllowed = () =>
  new Response('This MCP endpoint is stateless: use POST.', { status: 405, headers: { allow: 'POST, OPTIONS', ...CORS } });
export const GET = notAllowed;
export const DELETE = notAllowed;
