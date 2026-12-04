/**
 * Smoke test against real Sepolia: alpha proposes one 50 kUSDC -> kWETH trade through the relayer.
 *   npm run smoke            dry run: preflight reads only, no keys used, nothing sent
 *   npm run smoke -- --send  broadcast (needs ALPHA_PK and RELAYER_PK in agents/.env)
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { formatUnits, parseEventLogs, parseUnits } from 'viem';
import { Chain, ROUTER_ABI } from './chain.js';
import { AGENTS_DIR, loadConfig } from './config.js';
import { Signer } from './signer.js';

const envFile = join(AGENTS_DIR, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const send = process.argv.includes('--send');
const cfg = loadConfig();
const chain = new Chain(cfg);
const { kUSDC, kWETH } = cfg.tokens;
const acct = cfg.addresses.accounts.alpha;
const f = (t: typeof kUSDC, v: bigint) => `${formatUnits(v, t.decimals)} ${t.symbol}`;

const balances = async () => ({
  usdc: await chain.balanceOf(kUSDC.address, acct),
  weth: await chain.balanceOf(kWETH.address, acct),
});

const amountIn = parseUnits('50', kUSDC.decimals);
const rules = await chain.rules();
const quote = await chain.twapQuote(amountIn, kUSDC.address, kWETH.address);
const minOut = (quote * (10_000n - rules.sMaxBps)) / 10_000n;
const [frozen, trader, headroom, before, nonce] = await Promise.all([
  chain.isFrozen(acct),
  chain.isTrader(acct),
  chain.fleetHeadroom(),
  balances(),
  new Signer(cfg).signerNonce('alpha'),
]);

console.log(`mode:        ${send ? 'SEND (broadcast)' : 'DRY RUN'}  rpc host: ${new URL(cfg.rpcUrl).host}`);
console.log(`account:     alpha ${acct}  signer nonce ${nonce}`);
console.log(`trade:       ${f(kUSDC, amountIn)} -> ${kWETH.symbol}, fee ${cfg.poolFee}, TWAP quote ${f(kWETH, quote)}, minOut ${f(kWETH, minOut)}`);
console.log(`rules:       t1 ${f(kUSDC, rules.t1)}, t2 ${f(kUSDC, rules.t2)}, paused ${rules.paused}, tier ${amountIn < rules.t1 ? 1 : amountIn <= rules.t2 ? 2 : 3}`);
console.log(`preflight:   frozen ${frozen}, isTrader ${trader}, fleet headroom ${f(kUSDC, headroom)}`);
console.log(`balances:    ${f(kUSDC, before.usdc)}, ${f(kWETH, before.weth)}`);

const problems: string[] = [];
if (rules.paused) problems.push('fleet is paused');
if (frozen) problems.push('alpha account is frozen');
if (!trader) problems.push('alpha account is not a registered trader');
if (before.usdc < amountIn) problems.push('alpha holds less than 50 kUSDC');
if (headroom < amountIn) problems.push('fleet cap headroom below 50 kUSDC');
if (problems.length) console.log(`WOULD FAIL:  ${problems.join('; ')}`);

if (!send) {
  console.log(problems.length ? 'dry run: fix the above, then re-run' : 'dry run ok: re-run with --send to broadcast');
  process.exit(problems.length ? 1 : 0);
}
if (problems.length) process.exit(1);

const signer = new Signer(cfg);
signer.check(['relayer', 'alpha']);
const hash = await signer.propose('alpha', { tokenIn: kUSDC.address, tokenOut: kWETH.address, fee: cfg.poolFee, amountIn, minOut });
console.log(`tx hash:     ${hash}`);
console.log(`etherscan:   https://sepolia.etherscan.io/tx/${hash}`);

const receipt = await chain.client.getTransactionReceipt({ hash });
const logs = parseEventLogs({ abi: ROUTER_ABI, logs: receipt.logs, strict: false });
for (const l of logs) {
  const a = l.args as Record<string, unknown>;
  if (l.eventName === 'TradeExecuted') console.log(`TradeExecuted: opId ${a.opId}, in ${f(kUSDC, a.amountIn as bigint)}, out ${f(kWETH, a.amountOut as bigint)}`);
  else if (l.eventName === 'TradeHeld') console.log(`TradeHeld: opId ${a.opId}, tier ${a.tier}, deadline ${a.deadline}`);
  else if (l.eventName === 'TradeRejected') console.log(`TradeRejected: reason ${a.reason}`);
}
if (!logs.some((l) => ['TradeExecuted', 'TradeHeld', 'TradeRejected'].includes(l.eventName ?? ''))) console.log('no router trade event in this receipt');

const after = await balances();
console.log(`new balances: ${f(kUSDC, after.usdc)}, ${f(kWETH, after.weth)}  (delta ${f(kUSDC, after.usdc - before.usdc)}, ${f(kWETH, after.weth - before.weth)})`);
