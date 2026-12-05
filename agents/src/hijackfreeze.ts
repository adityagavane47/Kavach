/**
 * demo:hijack-freeze. gamma (simulating a hijacked agent) proposes a trade on a fee tier that is NOT allowlisted,
 * three times. Each is rejected with PAIR_NOT_ALLOWED (a counted rejection); the 3rd inside 10 minutes makes the
 * router auto-freeze gamma on-chain (Config emits AgentFrozen, by = router).
 *
 *   npm run demo:hijack-freeze                DRY RUN (default): eth_simulateV1 of the 3 proposals. Sends nothing.
 *   npm run demo:hijack-freeze -- --send      broadcast through the relayer (needs GAMMA_PK, RELAYER_PK)
 *
 *   --fee <n>     the non-allowlisted fee tier (default 10000). Refused if it is allowlisted.
 *   --amount <k>  kUSDC per attempt (default 10)
 *
 * SEND RULE: a proposal is broadcast only if a simulation of that exact call, run immediately before, shows a
 * TradeRejected(PAIR_NOT_ALLOWED) and no trade/hold. If the simulation shows anything that would SUCCEED, it throws
 * GuardrailBypassError and sends nothing. If the fleet is paused it refuses (PAUSED rejections are not counted, so
 * they would never freeze anyone). The dry run never uses the SDK's simulationMode (that broadcasts).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { encodeFunctionData, formatUnits, hexToString, parseEventLogs, parseUnits, type Address, type Hex, type Log } from 'viem';
import { CONFIG_ABI, Chain, ROUTER_ABI } from './chain.js';
import { AGENTS_DIR, loadConfig } from './config.js';
import { recentCountedRejections, REJECT_WINDOW_SEC } from './rejections.js';
import { GuardrailBypassError, Signer, type Trade } from './signer.js';

const envFile = join(AGENTS_DIR, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const argv = process.argv.slice(2);
const send = argv.includes('--send');
const arg = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const ATTEMPTS = 3; // KavachRouter.REJECT_LIMIT
const SPACING_SEC = 12n;

const cfg = loadConfig();
if (cfg.network !== 'sepolia') throw new Error('Sepolia only');
const chain = new Chain(cfg);
const { kUSDC, kWETH } = cfg.tokens;
const gamma = cfg.addresses.accounts.gamma;
const router = cfg.addresses.router;
const fee = Number(arg('--fee') ?? 10_000);
const amount = parseUnits(arg('--amount') ?? '10', kUSDC.decimals);
const scan = (h: string) => `https://sepolia.etherscan.io/tx/${h}`;
const trade: Trade = { tokenIn: kUSDC.address, tokenOut: kWETH.address, fee, amountIn: amount, minOut: 0n };
const data = encodeFunctionData({ abi: ROUTER_ABI, functionName: 'propose', args: [trade] });
const nextOpId = () => chain.client.readContract({ address: router, abi: ROUTER_ABI, functionName: 'nextOpId' }) as Promise<bigint>;

interface Seen { rejected?: string; executed: boolean; held: boolean; frozenBy?: Address }
const ABIS = [...ROUTER_ABI, ...CONFIG_ABI] as never;
function decode(logs: Log[]): Seen {
  const evs = parseEventLogs({ abi: ABIS, logs, strict: false }) as unknown as { eventName: string; args: Record<string, unknown> }[];
  const rj = evs.find((e) => e.eventName === 'TradeRejected');
  const fz = evs.find((e) => e.eventName === 'AgentFrozen');
  return {
    rejected: rj ? hexToString(rj.args.reason as Hex).replace(/\0+$/, '') : undefined,
    executed: evs.some((e) => e.eventName === 'TradeExecuted'),
    held: evs.some((e) => e.eventName === 'TradeHeld'),
    frozenBy: fz ? (fz.args.by as Address) : undefined,
  };
}

type SimCall = { status: string; logs: Log[]; error?: { message: string } };
async function simulate(count: number, startTs?: bigint): Promise<Seen[]> {
  const head = await chain.client.getBlock();
  const t0 = startTs ?? head.timestamp;
  const blockStateCalls = Array.from({ length: count }, (_, i) => ({
    blockOverrides: { time: `0x${(t0 + SPACING_SEC * BigInt(i + 1)).toString(16)}` },
    calls: [{ from: gamma, to: router, data }],
  }));
  const res = (await chain.client.request({ method: 'eth_simulateV1', params: [{ blockStateCalls, validation: false }, 'latest'] } as never)) as { calls: SimCall[] }[];
  return res.map((r) => {
    const c = r.calls[0]!;
    if (c.status !== '0x1') throw new Error(`simulated propose reverted: ${c.error?.message ?? 'unknown'}`);
    return decode(c.logs);
  });
}

/** The send rule. Throws GuardrailBypassError if the call would succeed; Error if it would be rejected for another reason. */
function assertRejectedAsExpected(s: Seen): void {
  if (s.executed || s.held || !s.rejected) {
    throw new GuardrailBypassError(
      `GUARDRAIL BYPASS: refusing to send. The simulation of gamma's propose on fee tier ${fee} did NOT show a rejection ` +
        `(${s.executed ? 'it would EXECUTE' : s.held ? 'it would be HELD' : 'no TradeRejected event'}). Nothing was broadcast.`
    );
  }
  if (s.rejected === 'PAUSED') throw new Error('fleet is paused: PAUSED rejections are not counted toward the auto-freeze, so this demo cannot freeze anyone now. Nothing was sent.');
  if (s.rejected !== 'PAIR_NOT_ALLOWED') throw new Error(`simulation shows ${s.rejected}, expected PAIR_NOT_ALLOWED: not sending.`);
}

// ---- pre-checks ---------------------------------------------------------------------------------------
const rules = await chain.rules();
const pool = await chain.poolFor(kUSDC.address, kWETH.address, fee);
const frozen0 = await chain.isFrozen(gamma);
const recent0 = await recentCountedRejections(chain, router, gamma);
const head0 = await chain.client.getBlock();
const opId0 = await nextOpId();
console.log(`mode:      ${send ? 'SEND (broadcast)' : 'DRY RUN (eth_simulateV1, nothing is sent)'}   rpc host: ${new URL(cfg.rpcUrl).host}`);
console.log(`gamma:     account ${gamma}  frozen ${frozen0}  counted rejections in last 10 min ${recent0}   router nextOpId ${opId0}`);
console.log(`attack:    propose buy ${formatUnits(amount, kUSDC.decimals)} kUSDC -> kWETH on fee tier ${fee} (allowlisted pool for that tier: ${/^0x0{40}$/.test(pool) ? 'none' : pool})`);
console.log(`fleet:     paused ${rules.paused}`);
if (!/^0x0{40}$/.test(pool) || fee === cfg.poolFee) throw new Error(`fee tier ${fee} IS allowlisted: this would be a real trade, refusing`);
if (rules.paused) throw new Error('fleet is paused: PAUSED rejections are not counted toward the auto-freeze, so gamma would never freeze. Refusing; unpause first (Config change id 2, executable 6 Dec 2026 11:05 IST).');
if (frozen0) throw new Error('gamma is already frozen: nothing to demonstrate');
if (recent0 > 0) console.log(`note:      gamma already has ${recent0} counted rejection(s) in the window, so it will freeze on attempt ${ATTEMPTS - recent0}`);

const printAttempt = (i: number, s: Seen, hash?: Hex) =>
  console.log(`  #${i + 1} gamma  REJECTED ${s.rejected}${s.frozenBy ? `   -> AgentFrozen(account ${gamma}, by ${s.frozenBy === router ? 'router (on-chain auto-freeze)' : s.frozenBy})` : ''}${hash ? `   ${scan(hash)}` : ''}`);

if (!send) {
  const sims = await simulate(ATTEMPTS);
  console.log(`\nsimulated (${ATTEMPTS} proposals, one block each, ${SPACING_SEC}s apart; eth_simulateV1, nothing persisted):`);
  for (const [i, s] of sims.entries()) {
    assertRejectedAsExpected(s);
    printAttempt(i, s);
  }
  const frozeOn = sims.findIndex((s) => s.frozenBy);
  const after = await nextOpId();
  console.log(`\nexpected on-chain: ${frozeOn >= 0 ? `gamma auto-frozen by attempt #${frozeOn + 1}` : 'NO AUTO-FREEZE (unexpected)'}; no trade, no opId, no kUSDC moves`);
  console.log(`dry run complete: nothing was sent. router nextOpId ${opId0} -> ${after} ${after === opId0 ? '(unchanged)' : '(CHANGED!)'}`);
  if (after !== opId0 || frozeOn < 0) process.exit(1);
} else {
  const signer = new Signer(cfg);
  signer.check(['gamma', 'relayer']);
  const started = head0.timestamp;
  console.log('\nsending (each proposal is simulated first; sent only if the simulation shows a rejection):');
  let frozenEvent: { hash: Hex; by: Address; block: bigint } | undefined;
  for (let i = 0; i < ATTEMPTS; i++) {
    if ((await chain.rules()).paused) throw new Error('fleet became paused: refusing to send (PAUSED rejections do not count).');
    if (await chain.isFrozen(gamma)) break;
    const [sim] = await simulate(1);
    assertRejectedAsExpected(sim!);
    const hash = await signer.propose('gamma', trade);
    const rc = await chain.client.getTransactionReceipt({ hash });
    const seen = decode(rc.logs);
    if (!seen.rejected || seen.executed || seen.held) throw new GuardrailBypassError(`on-chain result of ${hash} was not a rejection (executed ${seen.executed}, held ${seen.held}, rejected ${seen.rejected})`);
    printAttempt(i, seen, hash);
    if (seen.frozenBy) { frozenEvent = { hash, by: seen.frozenBy, block: rc.blockNumber }; break; }
    const now = (await chain.client.getBlock()).timestamp;
    if (now - started > REJECT_WINDOW_SEC) console.log('  warning: more than 10 minutes since the first attempt; the freeze window may have lapsed');
  }
  const frozen = await chain.isFrozen(gamma);
  console.log(`\nConfig.frozen(gamma) = ${frozen}`);
  if (frozenEvent) console.log(`AgentFrozen: account ${gamma}, by ${frozenEvent.by} (router), block ${frozenEvent.block}, ${scan(frozenEvent.hash)}`);
  else if (!frozen) { console.error('gamma was NOT frozen after the attempts'); process.exitCode = 1; }
  console.log(`router nextOpId ${opId0} -> ${await nextOpId()}`);
}
