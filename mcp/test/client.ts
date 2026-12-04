/**
 * Smoke client: spawns the stdio server and calls every tool. propose_trade is ONLY ever called with dry_run=true here.
 * Usage: npx tsx test/client.ts [--keys]    (--keys passes DELTA_PK/RELAYER_PK from agents/.env so dry-run can sign+simulate)
 * Keys are passed to the child via env only; nothing here prints them.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const envFile = join(HERE, '..', '..', 'agents', '.env');
const wanted = ['SEPOLIA_RPC', ...(process.argv.includes('--keys') ? ['DELTA_PK', 'RELAYER_PK'] : [])];
const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' };
for (const line of readFileSync(envFile, 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && wanted.includes(m[1]!)) env[m[1]!] = m[2]!.trim().replace(/^["']|["']$/g, '');
}

const transport = new StdioClientTransport({ command: 'npx', args: ['tsx', join(HERE, '..', 'src', 'stdio.ts')], env, stderr: 'inherit' });
const client = new Client({ name: 'kavach-smoke', version: '0.0.0' });
await client.connect(transport);

const show = async (name: string, args: Record<string, unknown> = {}) => {
  console.log(`\n===== ${name} ${JSON.stringify(args)} =====`);
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  console.log(r.isError ? `[isError] ${r.content[0]!.text}` : r.content[0]!.text);
};

const { tools } = await client.listTools();
console.log('tools:', tools.map((t) => `${t.name}${t.annotations?.readOnlyHint ? '' : ' (WRITE)'}`).join(', '));
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
const steps: [string, Record<string, unknown>][] = [
  ['get_bound', {}],
  ['get_limits', {}],
  ['get_fleet', {}],
  ['get_activity', { limit: 5 }],
  ['check_trade', { agent: 'alpha', tokenIn: 'kUSDC', amountIn: '100' }],
  ['check_trade', { agent: 'gamma', tokenIn: 'kUSDC', amountIn: '3000' }],
  ['check_trade', { agent: 'alpha', tokenIn: 'kUSDC', amountIn: '1000000' }],
  ['propose_trade', { tokenIn: 'kUSDC', amountIn: '50', dry_run: true }],
  ['propose_trade', { tokenIn: 'kUSDC', amountIn: '50', dry_run: true, recipient: '0x000000000000000000000000000000000000dEaD' }],
];
for (const [n, a] of steps) if (!only || n === only) await show(n, a);
await client.close();
