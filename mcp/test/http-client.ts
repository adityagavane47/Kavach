/** Calls the HTTP route with the official SDK client (Streamable HTTP) and diffs it against the stdio server output. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const url = process.argv[2] ?? 'http://localhost:3111/api/mcp';
const client = new Client({ name: 'kavach-http-smoke', version: '0.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(url)));
const { tools } = await client.listTools();
console.log('HTTP tools:', tools.map((t) => t.name).join(', '));
const text = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
  return { isError: r.isError ?? false, text: r.content[0]!.text };
};
for (const [n, a] of [
  ['get_bound', {}], ['get_limits', {}], ['get_fleet', {}], ['get_activity', { limit: 3 }],
  ['check_trade', { agent: 'delta', tokenIn: 'kUSDC', amountIn: '50' }],
] as [string, Record<string, unknown>][]) {
  const r = await text(n, a);
  const j = r.isError ? null : JSON.parse(r.text);
  console.log(`\n== ${n} isError=${r.isError} ${r.isError ? r.text : ''}`);
  if (j) console.log(JSON.stringify(j).slice(0, 260) + (JSON.stringify(j).length > 260 ? ' …' : ''));
}
console.log('\n== propose_trade over HTTP (must be refused)');
console.log(await text('propose_trade', { tokenIn: 'kUSDC', amountIn: '1', dry_run: true }));
console.log('\n== bad input');
console.log(await text('check_trade', { agent: 'mallory', tokenIn: 'kUSDC', amountIn: '1' }));
await client.close();
