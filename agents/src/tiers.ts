/**
 * Tier evidence on real Sepolia, with ALPHA:
 *   tier 2: propose 1,000 kUSDC -> kWETH  -> TradeHeld (tier 2) -> RISK co-signs (risk.ts rules + signer.riskApprove)
 *                                         -> TradeApproved -> TradeExecuted
 *   tier 3: propose 2,500 kUSDC -> kWETH  -> TradeHeld (tier 3). NEVER approved here: the guardian approves from the dashboard.
 *
 *   npm run tiers                  dry run (default): preflight + simulations, nothing is sent
 *   npm run tiers -- --send        broadcast (needs ALPHA_PK, RELAYER_PK, RISK_PK in agents/.env); never prints a key
 *   flags: --stage tier2|tier3 (default both)
 * Both trades use minOut = TWAP floor, which risk.ts requires before it co-signs. --send aborts unless every preflight
 * check passes (caps, FleetCap headroom, pool quote >= floor, not frozen/paused).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatUnits, parseAbi, parseEventLogs, parseUnits, type Address } from 'viem';
import { Chain, ROUTER_ABI } from './chain.js';
import { AGENTS_DIR, REPO_DIR, loadConfig } from './config.js';
import { Risk } from './risk.js';
import { Signer, type Trade } from './signer.js';

const envFile = join(AGENTS_DIR, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const argv = process.argv.slice(2);
const send = argv.includes('--send');
const arg = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
// --resume-op <opId> --propose-tx <hash>: tier-2 propose already landed (e.g. a stale RPC read aborted the run); do NOT propose it again
const resumeOp = arg('--resume-op') ? BigInt(arg('--resume-op')!) : undefined;
const resumeTx = arg('--propose-tx') as `0x${string}` | undefined;
const si = argv.indexOf('--stage');
const stage = si >= 0 ? argv[si + 1] : 'both';
if (!['both', 'tier2', 'tier3'].includes(stage ?? '')) throw new Error('--stage must be tier2 or tier3');

const cfg = loadConfig();
if (cfg.network !== 'sepolia') throw new Error('Sepolia only');
const chain = new Chain(cfg);
const signer = new Signer(cfg);
const { kUSDC, kWETH } = cfg.tokens;
const acct = cfg.addresses.accounts.alpha;
const f = (t: typeof kUSDC, v: bigint) => `${formatUnits(v, t.decimals)} ${t.symbol}`;
const scan = (h: string) => `https://sepolia.etherscan.io/tx/${h}`;
const ist = (sec: bigint) => new Date(Number(sec) * 1000).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium' }) + ' IST';
const abort = (m: string): never => { console.log(`ABORT: ${m}`); process.exit(1); };
const quoter = JSON.parse(readFileSync(join(REPO_DIR, 'shared', 'addresses.json'), 'utf8')).uniswap.quoterV2 as Address;
const QUOTER_ABI = parseAbi(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160,uint32,uint256)']);
const risk = new Risk(cfg, chain, signer, undefined as never); // evaluate() never touches the feed

const rules = await chain.rules();
const [capWeth, capUsdc, frozen, isTrader, wethBal, usdcBal, nonce, relayerEth, riskEth] = await Promise.all([
  chain.positionCap(kWETH.address), chain.positionCap(kUSDC.address), chain.isFrozen(acct), chain.isTrader(acct),
  chain.balanceOf(kWETH.address, acct), chain.balanceOf(kUSDC.address, acct), signer.signerNonce('alpha'),
  chain.client.getBalance({ address: cfg.addresses.relayer }), chain.client.getBalance({ address: cfg.addresses.risk }),
]);
const headroom = await chain.fleetHeadroom();
console.log(`mode:        ${send ? 'SEND (broadcast)' : 'DRY RUN (simulate only)'}   rpc host: ${new URL(cfg.rpcUrl).host}`);
console.log(`alpha:       account ${acct}  meta-tx nonce ${nonce}  isTrader ${isTrader}  frozen ${frozen}  paused ${rules.paused}`);
console.log(`tiers:       T1 ${f(kUSDC, rules.t1)}  T2 ${f(kUSDC, rules.t2)}  hold ${rules.holdPeriod}s  s_max ${rules.sMaxBps} bps`);
console.log(`balances:    ${f(kUSDC, usdcBal)}, ${f(kWETH, wethBal)}   position caps: ${f(kUSDC, capUsdc)}, ${f(kWETH, capWeth)}`);
console.log(`FleetCap:    headroom ${f(kUSDC, headroom)} of ${f(kUSDC, rules.cFleet)}   gas: relayer ${formatUnits(relayerEth, 18)} ETH, risk ${formatUnits(riskEth, 18)} ETH`);
if (frozen || !isTrader || rules.paused) abort('alpha is frozen / not a trader / fleet paused');

const tierOf = (n: bigint) => (n < rules.t1 ? 1 : n <= rules.t2 ? 2 : 3);
let projectedWeth = wethBal, projectedHeadroom = headroom;
async function plan(label: string, usdc: string, wantTier: number): Promise<Trade> {
  const amountIn = parseUnits(usdc, kUSDC.decimals);
  const twapOut = await chain.twapQuote(amountIn, kUSDC.address, kWETH.address);
  const floor = (twapOut * (10_000n - rules.sMaxBps)) / 10_000n;
  const trade: Trade = { tokenIn: kUSDC.address, tokenOut: kWETH.address, fee: cfg.poolFee, amountIn, minOut: floor };
  const q = await chain.client.simulateContract({ address: quoter, abi: QUOTER_ABI, functionName: 'quoteExactInputSingle',
    args: [{ tokenIn: kUSDC.address, tokenOut: kWETH.address, amountIn, fee: cfg.poolFee, sqrtPriceLimitX96: 0n }] } as never)
    .then((r) => (r as { result: [bigint] }).result[0], () => undefined);
  const sim = await chain.client.simulateContract({ account: acct, address: cfg.addresses.router, abi: ROUTER_ABI, functionName: 'propose', args: [trade] } as never)
    .then((r) => (r as { result: bigint }).result, () => undefined);
  const tier = tierOf(amountIn);
  console.log(`\n== ${label}: ${f(kUSDC, amountIn)} -> ${kWETH.symbol}  (expected tier ${tier}${tier === wantTier ? '' : `  !! wanted ${wantTier}`})`);
  console.log(`TWAP quote ${f(kWETH, twapOut)}  floor/minOut ${f(kWETH, floor)}  Uniswap quote ${q === undefined ? 'unavailable' : f(kWETH, q)}`);
  console.log(`propose simulation: opId ${sim === undefined ? 'REVERTED' : sim === 0n ? '0 (REJECTED)' : sim}${sim && sim !== 0n ? ` -> TradeHeld tier ${tier}` : ''}`);
  const problems: string[] = [];
  if (tier !== wantTier) problems.push(`tier is ${tier}`);
  if (sim === undefined || sim === 0n) problems.push('propose would be rejected/revert');
  if (amountIn > usdcBal) problems.push('alpha holds too little kUSDC');
  if (amountIn > projectedHeadroom) problems.push(`FleetCap headroom ${f(kUSDC, projectedHeadroom)} < trade`);
  if (projectedWeth + twapOut > capWeth) problems.push(`position cap: ${f(kWETH, projectedWeth + twapOut)} > ${f(kWETH, capWeth)}`);
  if (q === undefined || q < floor) problems.push(`pool quote ${q === undefined ? 'unavailable' : f(kWETH, q)} is below the floor (SlippageExceeded at execution)`);
  console.log(`position after: ${f(kWETH, projectedWeth + twapOut)} / cap ${f(kWETH, capWeth)}   headroom after: ${f(kUSDC, projectedHeadroom - amountIn)}`);
  console.log(problems.length ? `WOULD FAIL:  ${problems.join('; ')}` : 'preflight:   ok');
  if (problems.length && send) abort(problems.join('; '));
  projectedWeth += twapOut; projectedHeadroom -= amountIn;
  return trade;
}

const t2 = stage !== 'tier3' ? await plan('tier 2', '1000', 2) : undefined;
const t3 = stage !== 'tier2' ? await plan('tier 3', '2500', 3) : undefined;
if (!send) {
  console.log('\nplan on --send:');
  if (t2) console.log('  1. alpha signs propose(1,000 kUSDC) via relayer -> TradeHeld tier 2 -> risk.evaluate() -> risk EOA router.approve(opId) -> TradeApproved + TradeExecuted');
  if (t3) console.log('  2. alpha signs propose(2,500 kUSDC) via relayer -> TradeHeld tier 3. Left held; guardian approves from the dashboard within the hold window (' + rules.holdPeriod + 's).');
  console.log('dry run complete: nothing was sent.');
  process.exit(0);
}

signer.check(['relayer', 'alpha', ...(t2 ? (['risk'] as const) : [])]);
const rows: string[] = [];
/** RPC nodes behind the load balancer can lag a block: wait until the op is visible as Held (status 1). */
async function waitHeld(opId: bigint, ms = 60_000) {
  const t0 = Date.now();
  for (;;) {
    const op = await chain.getOp(opId);
    if (op.status === 1) return op;
    if (Date.now() - t0 > ms) return abort(`op ${opId} not visible as Held after ${ms}ms (status ${op.status})`);
    await new Promise((r) => setTimeout(r, 1500));
  }
}
async function proposeAndGet(trade: Trade, tier: number) {
  const hash = await signer.propose('alpha', trade);
  const rc = await chain.client.getTransactionReceipt({ hash });
  const ev = parseEventLogs({ abi: ROUTER_ABI, logs: rc.logs, strict: false });
  const held = ev.find((l) => l.eventName === 'TradeHeld');
  if (!held) return abort(`no TradeHeld in ${hash}: ${ev.map((l) => l.eventName).join(',') || 'no router events'}`);
  const a = held.args as { opId: bigint; tier: number; deadline: bigint };
  console.log(`propose tx:  ${hash}\nTradeHeld:   opId ${a.opId}, tier ${a.tier}, deadline ${a.deadline}\netherscan:   ${scan(hash)}`);
  if (Number(a.tier) !== tier) abort(`expected tier ${tier}, got ${a.tier}`);
  return { hash, opId: a.opId, deadline: a.deadline };
}

if (t2) {
  let h: { hash: `0x${string}`; opId: bigint; deadline: bigint };
  if (resumeOp !== undefined) {
    if (!resumeTx) abort('--resume-op needs --propose-tx');
    const op = await waitHeld(resumeOp);
    if (op.account.toLowerCase() !== acct.toLowerCase() || op.tier !== 2 || op.amountIn !== t2.amountIn) abort(`op ${resumeOp} is not alpha's 1,000 kUSDC tier-2 hold`);
    console.log(`\n>> tier 2: resuming op ${resumeOp} (propose tx ${resumeTx}, deadline ${op.deadline}); NOT proposing again`);
    h = { hash: resumeTx!, opId: resumeOp, deadline: op.deadline };
  } else {
    console.log('\n>> tier 2: propose');
    h = await proposeAndGet(t2, 2);
    await waitHeld(h.opId);
  }
  const v = await risk.evaluate(h.opId);
  console.log(`risk.evaluate(${h.opId}): ${v.approve ? 'approve' : `NOT approving: ${v.why}`}`);
  if (!v.approve) abort(`risk declined: ${v.why}. The hold expires at ${h.deadline}; nothing else was sent`);
  const ax = await signer.riskApprove(h.opId);
  const rc = await chain.client.getTransactionReceipt({ hash: ax });
  const names = parseEventLogs({ abi: ROUTER_ABI, logs: rc.logs, strict: false }).map((l) => l.eventName);
  const exec = parseEventLogs({ abi: ROUTER_ABI, logs: rc.logs, strict: false }).find((l) => l.eventName === 'TradeExecuted');
  const ea = exec?.args as { amountIn: bigint; amountOut: bigint } | undefined;
  console.log(`approve tx:  ${ax}\nevents:      ${names.join(', ')}\n${ea ? `executed:    ${f(kUSDC, ea.amountIn)} -> ${f(kWETH, ea.amountOut)}` : 'NO TradeExecuted'}\netherscan:   ${scan(ax)}`);
  if (!names.includes('TradeApproved') || !ea) abort('approve tx lacks TradeApproved/TradeExecuted');
  rows.push(`| Tier 2: 1,000 kUSDC -> kWETH | opId ${h.opId} | [propose](${scan(h.hash)}) → \`TradeHeld\` (tier 2) | [risk approve](${scan(ax)}) → \`TradeApproved\`, \`TradeExecuted\` (${f(kUSDC, ea!.amountIn)} → ${f(kWETH, ea!.amountOut)}) |`);
}
if (t3) {
  console.log('\n>> tier 3: propose (NOT approved here)');
  const h = await proposeAndGet(t3, 3);
  console.log(`left HELD for the guardian: approve opId ${h.opId} from the dashboard before deadline ${h.deadline} (${new Date(Number(h.deadline) * 1000).toISOString()} = ${ist(h.deadline)})`);
  rows.push(`| Tier 3: 2,500 kUSDC -> kWETH | opId ${h.opId} | [propose](${scan(h.hash)}) → \`TradeHeld\` (tier 3) | held for guardian (deadline ${ist(h.deadline)}) |`);
}
console.log('\n--- paste into README ---\n### Tier evidence (Sepolia, `alpha`)\n\n| Trade | Op | Proposed | Outcome |\n|---|---|---|---|');
rows.forEach((r) => console.log(r));
