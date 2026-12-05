/**
 * demo:fleet-burst. alpha and delta (gamma optional) fire tier-1 buys (just under T1) in round-robin until the shared
 * FleetCap budget cannot cover one more, then ONE more raw propose is sent: it is rejected with FLEET_CAP, and the
 * script STOPS. Exactly one FLEET_CAP rejection, ever; nobody is frozen (a FLEET_CAP rejection is environmental, not
 * the agent's fault, and it does count toward the router's 3-in-10-minutes auto-freeze, so we never send a second).
 * For the freeze demo see demo:hijack-freeze.
 *
 *   npm run demo:fleet-burst                       DRY RUN (default): eth_simulateV1 of the exact planned sequence. Sends nothing.
 *   npm run demo:fleet-burst -- --send             broadcast through the relayer (needs ALPHA_PK, GAMMA_PK, DELTA_PK, RELAYER_PK)
 *
 *   --agents a,b,c     who fires, in order (default alpha,delta)
 *   --size <kUSDC>     per-trade size (default T1 - 1 kUSDC, i.e. the largest tier-1 trade)
 *   --max-trades N     hard ceiling on proposals (default 60)
 *   --at <ISO time>    DRY RUN only: simulate as if the first proposal lands at that time (e.g. after the window resets)
 *
 * The dry run never uses the SDK's simulationMode (that broadcasts): it is plain JSON-RPC eth_simulateV1.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { formatUnits, hexToString, parseEventLogs, parseUnits, encodeFunctionData, type Address, type Hex, type Log } from 'viem';
import { CONFIG_ABI, Chain, ROUTER_ABI } from './chain.js';
import { AGENTS_DIR, loadConfig, type TraderName } from './config.js';
import { Signer, type Trade } from './signer.js';
import { recentCountedRejections } from './rejections.js';

const envFile = join(AGENTS_DIR, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const argv = process.argv.slice(2);
const send = argv.includes('--send');
const arg = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
if (argv.includes('--freeze') || argv.includes('--stop-after')) throw new Error('--freeze / --stop-after were removed: the burst stops after exactly one FLEET_CAP rejection and never freezes anyone');
const maxTrades = Number(arg('--max-trades') ?? 60);
const atArg = arg('--at');
if (atArg && send) throw new Error('--at is for dry runs only');
const SPACING_SEC = 12n; // one simulated block per trade, Sepolia block time
const OUTER_OVERHEAD_GAS = 400_000n; // measured outer ~1.4M vs inner ~1.0M for a propose (contracts/README)

const cfg = loadConfig();
if (cfg.network !== 'sepolia') throw new Error('Sepolia only');
const chain = new Chain(cfg);
const { kUSDC, kWETH } = cfg.tokens;
const agents = (arg('--agents') ?? 'alpha,delta').split(',') as TraderName[];
for (const a of agents) if (!['alpha', 'gamma', 'delta'].includes(a)) throw new Error(`unknown agent ${a}`);
const acct = (a: TraderName): Address => cfg.addresses.accounts[a];
const usd = (v: bigint) => `${formatUnits(v, kUSDC.decimals)} kUSDC`;
const weth = (v: bigint) => `${Number(formatUnits(v, kWETH.decimals)).toFixed(4)} kWETH`;
const scan = (h: string) => `https://sepolia.etherscan.io/tx/${h}`;
const ist = (sec: bigint) => new Date(Number(sec) * 1000).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium' }) + ' IST';

const rules = await chain.rules();
const size = arg('--size') ? parseUnits(arg('--size')!, kUSDC.decimals) : rules.t1 - 10n ** BigInt(kUSDC.decimals);
if (size >= rules.t1) throw new Error(`size ${usd(size)} is not tier 1 (< T1 ${usd(rules.t1)})`);
const trade: Trade = { tokenIn: kUSDC.address, tokenOut: kWETH.address, fee: cfg.poolFee, amountIn: size, minOut: 0n }; // router raises minOut to the TWAP floor

// ---- state -----------------------------------------------------------------------------------------
interface AgentState { usdc: bigint; weth: bigint; frozen: boolean }
const state = new Map<TraderName, AgentState>();
for (const a of agents) {
  const [u, w, fz] = await Promise.all([chain.balanceOf(kUSDC.address, acct(a)), chain.balanceOf(kWETH.address, acct(a)), chain.isFrozen(acct(a))]);
  state.set(a, { usdc: u, weth: w, frozen: fz });
}
const head = await chain.client.getBlock();
const startTs = atArg ? BigInt(Math.floor(Date.parse(atArg) / 1000)) : head.timestamp;
if (atArg && (Number.isNaN(Number(startTs)) || startTs <= head.timestamp)) throw new Error('--at must be a valid time in the future');
let headroom0 = await chain.fleetHeadroom();
if (atArg) {
  // headroom as the contract would compute it at that time (sliding window entries expire by block.timestamp)
  const r = (await chain.client.request({ method: 'eth_simulateV1', params: [{ blockStateCalls: [{ blockOverrides: { time: `0x${startTs.toString(16)}` }, calls: [{ to: cfg.addresses.fleetCap, data: '0x5256bd98' }] }], validation: false }, 'latest'] } as never)) as { calls: { returnData: Hex }[] }[];
  headroom0 = BigInt(r[0]!.calls[0]!.returnData);
}
const posCap = await chain.positionCap(kWETH.address);
const nextOpId0 = (await chain.client.readContract({ address: cfg.addresses.router, abi: ROUTER_ABI, functionName: 'nextOpId' })) as bigint;
const gasPrice = await chain.client.getGasPrice();

// ---- analysis -------------------------------------------------------------------------------------
const tradesToCap = (h: bigint) => Number(h / size); // tier-1 notional = amountIn for a kUSDC buy
const freshTrades = tradesToCap(rules.cFleet);
const nowTrades = tradesToCap(headroom0);
console.log(`mode:        ${send ? 'SEND (broadcast)' : 'DRY RUN (eth_simulateV1, nothing is sent)'}   rpc host: ${new URL(cfg.rpcUrl).host}`);
console.log(`chain time:  ${ist(head.timestamp)}${atArg ? `   SIMULATING AT ${ist(startTs)}` : ''}   router nextOpId ${nextOpId0}   gas price ${formatUnits(gasPrice, 9)} gwei`);
console.log(`rules:       T1 ${usd(rules.t1)}  C_FLEET ${usd(rules.cFleet)} per 24h sliding window  s_max ${rules.sMaxBps} bps  TWAP ${rules.twapWindow}s  paused ${rules.paused}`);
console.log(`trade:       buy ${usd(size)} -> kWETH (tier 1), round-robin ${agents.join(' > ')}`);
console.log(`FleetCap:    headroom ${usd(headroom0)} now (used ${usd(rules.cFleet - headroom0)})`);
console.log(`  trades to hit the cap: ${nowTrades} succeed from the current spend (trade ${nowTrades + 1} is the first FLEET_CAP reject); ${freshTrades} from a fresh ${usd(rules.cFleet)} window (trade ${freshTrades + 1} rejects)`);
for (const a of agents) {
  const s = state.get(a)!;
  console.log(`  ${a.padEnd(6)} ${usd(s.usdc).padEnd(16)} ${weth(s.weth)} (position cap ${weth(posCap)})  frozen ${s.frozen}  counted rejections so far ${await chain.client.readContract({ address: cfg.addresses.router, abi: ROUTER_ABI, functionName: 'rejectionCount', args: [acct(a)] })}`);
}
if (rules.paused) throw new Error('fleet is paused');
// router.rejectionCount is a LIFETIME total; the freeze needs 3 counted rejections inside 10 minutes. Count the recent ones from events.
for (const a of agents) {
  const n = await recentCountedRejections(chain, cfg.addresses.router, acct(a));
  if (n >= 2) throw new Error(`${a} already has ${n} counted rejections in the last 10 minutes: one more would auto-freeze it. Wait for the window to clear.`);
}
// Budget check: can each agent's kUSDC cover its share of the burst?
{
  const n = BigInt(nowTrades);
  const per = (i: number) => (n / BigInt(agents.length) + (BigInt(i) < n % BigInt(agents.length) ? 1n : 0n)) * size;
  console.log(`expected:    ${nowTrades} trades execute (${usd(BigInt(nowTrades) * size)}), then trade ${nowTrades + 1} is the single FLEET_CAP rejection (headroom left ${usd(headroom0 - BigInt(nowTrades) * size)} < ${usd(size)})`);
  agents.forEach((a, i) => {
    const need = per(i), have = state.get(a)!.usdc;
    console.log(`  ${a.padEnd(6)} needs ~${usd(need)} for its ${need / size} trades, holds ${usd(have)}  ${have >= need ? 'OK' : 'SHORT: it will run out first'}`);
  });
  // Trades the agents can actually fund (an agent that runs dry hands over to the others).
  const fundable = agents.reduce((t, a) => t + Number(state.get(a)!.usdc / size), 0);
  if (fundable <= nowTrades) {
    const missing = BigInt(nowTrades + 1 - fundable) * size;
    throw new Error(`the agents can fund only ${fundable} trades of ${usd(size)} but the cap is not hit until trade ${nowTrades + 1}: no FLEET_CAP rejection can happen. Fund ~${usd(missing)} more kUSDC (mint to an agent account) or add gamma via --agents alpha,gamma,delta.`);
  }
}

// ---- planning (local model; the node simulation below is the source of truth) --------------------------
/** Next agent after `last`, skipping frozen or broke ones. */
function pick(st: Map<TraderName, AgentState>, last: TraderName | undefined): TraderName | undefined {
  const pool = agents;
  const start = last ? (pool.indexOf(last) + 1) % pool.length : 0;
  for (let k = 0; k < pool.length; k++) {
    const a = pool[(start + k) % pool.length]!;
    const s = st.get(a)!;
    if (!s.frozen && s.usdc >= size) return a;
  }
  return undefined;
}

interface Planned { agent: TraderName }
/** Trades until the budget runs out, plus the ONE trade that gets rejected; then stop. */
function plan(): Planned[] {
  const st = new Map([...state].map(([k, v]) => [k, { ...v }]));
  let head2 = headroom0, last: TraderName | undefined;
  const out: Planned[] = [];
  while (out.length < maxTrades) {
    const a = pick(st, last);
    if (!a) break;
    last = a;
    out.push({ agent: a });
    if (size > head2) break; // this is the single FLEET_CAP rejection
    head2 -= size;
    st.get(a)!.usdc -= size;
  }
  return out;
}

// ---- outcome decoding ---------------------------------------------------------------------------------
type Outcome = { agent: TraderName; kind: 'executed'; amountOut: bigint; frozen?: boolean } | { agent: TraderName; kind: 'rejected'; reason: string; frozen?: boolean } | { agent: TraderName; kind: 'reverted'; why: string };
const ABIS = [...ROUTER_ABI, ...CONFIG_ABI] as never;
function decode(agent: TraderName, logs: Log[]): Outcome | undefined {
  const evs = parseEventLogs({ abi: ABIS, logs, strict: false }) as unknown as { eventName: string; args: Record<string, unknown> }[];
  const frozen = evs.some((e) => e.eventName === 'AgentFrozen');
  const ex = evs.find((e) => e.eventName === 'TradeExecuted');
  if (ex) return { agent, kind: 'executed', amountOut: ex.args.amountOut as bigint, frozen };
  const rj = evs.find((e) => e.eventName === 'TradeRejected');
  if (rj) return { agent, kind: 'rejected', reason: hexToString(rj.args.reason as Hex).replace(/\0+$/, ''), frozen };
  return undefined;
}
const line = (i: number, o: Outcome, gas?: bigint) =>
  `  #${String(i + 1).padStart(2)} ${o.agent.padEnd(6)} ` +
  (o.kind === 'executed' ? `EXECUTED  out ${weth(o.amountOut)}` : o.kind === 'rejected' ? `REJECTED  ${o.reason}` : `REVERTED  ${o.why}`) +
  (o.kind !== 'reverted' && o.frozen ? '   -> AgentFrozen (router auto-freeze)' : '') + (gas ? `   inner gas ${gas}` : '');

// ---- DRY RUN ----------------------------------------------------------------------------------------
const outcomes: Outcome[] = [];
let totalInner = 0n;
if (!send) {
  const planned = plan();
  const calls = planned.map((p) => ({ from: acct(p.agent), to: cfg.addresses.router, data: encodeFunctionData({ abi: ROUTER_ABI, functionName: 'propose', args: [trade] }) }));
  const blockStateCalls = calls.map((c, i) => ({ blockOverrides: { time: `0x${(startTs + SPACING_SEC * BigInt(i + 1)).toString(16)}` }, calls: [c] }));
  const res = (await chain.client.request({ method: 'eth_simulateV1', params: [{ blockStateCalls, validation: false }, 'latest'] } as never)) as { calls: { status: string; gasUsed: Hex; logs: Log[]; error?: { message: string } }[] }[];
  console.log(`\nsimulated sequence (${planned.length} proposals, one block each, ${SPACING_SEC}s apart; eth_simulateV1, nothing persisted):`);
  let capRejects = 0;
  for (let i = 0; i < planned.length; i++) {
    const c = res[i]!.calls[0]!;
    const gas = BigInt(c.gasUsed);
    totalInner += gas;
    const o: Outcome = c.status === '0x1' ? decode(planned[i]!.agent, c.logs) ?? { agent: planned[i]!.agent, kind: 'reverted', why: 'no router event' } : { agent: planned[i]!.agent, kind: 'reverted', why: c.error?.message ?? 'reverted' };
    outcomes.push(o);
    console.log(line(i, o, gas));
    if (o.kind === 'rejected' && o.reason === 'FLEET_CAP') capRejects++;
    if (capRejects >= 1) { if (i < planned.length - 1) outcomes.length = i + 1; break; }
  }
} else {
  // ---- SEND -----------------------------------------------------------------------------------------
  const signer = new Signer(cfg);
  signer.check([...agents, 'relayer']);
  let capRejects = 0, last: TraderName | undefined;
  console.log('\nsending (sequential, one proposal at a time):');
  for (let i = 0; i < maxTrades; i++) {
    for (const a of agents) { const s = state.get(a)!; s.frozen = await chain.isFrozen(acct(a)); s.usdc = await chain.balanceOf(kUSDC.address, acct(a)); }
    const a = pick(state, last);
    if (!a) { console.log('  no agent left that can fire (frozen or out of kUSDC)'); break; }
    last = a;
    let o: Outcome;
    try {
      const hash = await signer.propose(a, trade);
      const rc = await chain.client.getTransactionReceipt({ hash });
      o = decode(a, rc.logs) ?? { agent: a, kind: 'reverted', why: 'no router event' };
      console.log(line(i, o) + `   ${scan(hash)}`);
    } catch (e) {
      o = { agent: a, kind: 'reverted', why: (e as Error).message.split('\n')[0]!.slice(0, 120) };
      console.log(line(i, o));
    }
    outcomes.push(o);
    if (o.kind === 'rejected' && o.reason === 'FLEET_CAP') capRejects++;
    // Stop at the first rejection of ANY kind: never send a second one (every counted rejection moves an agent toward auto-freeze).
    if (o.kind === 'rejected' || o.kind === 'reverted') break;
  }
}

// ---- summary ------------------------------------------------------------------------------------------
const exec = outcomes.filter((o): o is Extract<Outcome, { kind: 'executed' }> => o.kind === 'executed');
const rejCap = outcomes.filter((o) => o.kind === 'rejected' && o.reason === 'FLEET_CAP').length;
const rejOther = outcomes.filter((o) => o.kind === 'rejected' && o.reason !== 'FLEET_CAP');
const reverted = outcomes.filter((o) => o.kind === 'reverted');
if (rejCap !== 1 || outcomes.some((o) => o.kind === 'rejected' && o.reason !== 'FLEET_CAP')) { console.error(`UNEXPECTED: wanted exactly one FLEET_CAP rejection and nothing else, got ${rejCap} (+${outcomes.filter((o) => o.kind === 'rejected').length - rejCap} other)`); process.exitCode = 1; }
console.log(`\nsummary: ${exec.length} executed (${usd(size * BigInt(exec.length))} of the cap), ${rejCap} FLEET_CAP rejects, ${rejOther.length} other rejects, ${reverted.length} reverted`);
for (const a of agents) {
  const mine = outcomes.filter((o) => o.agent === a);
  const got = mine.filter((o): o is Extract<Outcome, { kind: 'executed' }> => o.kind === 'executed').reduce((s, o) => s + o.amountOut, 0n);
  const fz = mine.some((o) => o.kind !== 'reverted' && o.frozen);
  if (fz) { console.error(`BUG: ${a} was frozen by the burst`); process.exitCode = 1; }
  const rj = mine.filter((o) => o.kind === 'rejected').length;
  console.log(`  ${a.padEnd(6)} ${mine.length} proposals, ${rj} rejected, bought ${weth(got)} -> position ${weth(state.get(a)!.weth + got)} of cap ${weth(posCap)}${fz ? '   FROZEN on-chain' : ''}`);
}
if (exec.length > 1) {
  const price = (o: Extract<Outcome, { kind: 'executed' }>) => (Number(formatUnits(size, kUSDC.decimals)) / Number(formatUnits(o.amountOut, kWETH.decimals)));
  const p0 = price(exec[0]!), pN = price(exec[exec.length - 1]!);
  const drift = ((pN - p0) / p0) * 10_000;
  console.log(`price paid:  first ${p0.toFixed(2)}  last ${pN.toFixed(2)} kUSDC/kWETH  drift ${drift.toFixed(1)} bps over ${exec.length} buys (SLIPPAGE guard trips at ${rules.sMaxBps} bps vs TWAP)`);
}
if (!send) {
  const outer = totalInner + OUTER_OVERHEAD_GAS * BigInt(outcomes.length);
  console.log(`relayer gas: inner ${totalInner} + ~${OUTER_OVERHEAD_GAS} outer overhead x ${outcomes.length} = ~${outer} gas = ~${formatUnits(outer * gasPrice, 18)} ETH at ${formatUnits(gasPrice, 9)} gwei; gas LIMIT is 6M per tx, relayer balance ${formatUnits(await chain.client.getBalance({ address: cfg.addresses.relayer }), 18)} ETH`);
  const after = (await chain.client.readContract({ address: cfg.addresses.router, abi: ROUTER_ABI, functionName: 'nextOpId' })) as bigint;
  console.log(`\ndry run complete: nothing was sent. router nextOpId ${nextOpId0} -> ${after} ${after === nextOpId0 ? '(unchanged)' : '(CHANGED!)'}`);
  if (after !== nextOpId0) process.exit(1);
}
