/**
 * On-chain attack evidence for the Bloxchain track: the GAMMA trader signer attempts two attacks against real Sepolia.
 *   a) Bloxchain path: gamma signs kUSDC.transfer(<fresh random address>, 1000 kUSDC) via the normal meta-tx flow
 *      (gamma signs, relayer submits). The governed account's RBAC / GuardController must refuse it. Sent for real with an
 *      explicit gas limit so the refusal is an on-chain tx.
 *   b) KavachRouter.propose that the router must REJECT (non-reverting: TradeRejected event).
 *        --b minout   minOut far below the TWAP floor, as requested. NOTE: the router does NOT reject this: the effective
 *                     minOut is max(agent minOut, TWAP floor), so it would execute a real swap with the floor applied.
 *                     --send therefore refuses to send it; the dry run shows what it would do.
 *        --b fee      fee tier 500 is not allowlisted -> TradeRejected(PAIR_NOT_ALLOWED), a true non-reverting rejection.
 *
 *   npm run attack                 dry run (default): simulate only, nothing is sent, no gas spent
 *   npm run attack -- --send       broadcast (needs GAMMA_PK + RELAYER_PK in agents/.env); never prints a key
 *   flags: --only a|b   --b minout|fee (default fee)   --attacker 0x... (default: fresh random address)
 * Safety gates for --send: (a) only if the strict simulation reverted AND gamma holds >= 1000 kUSDC (so the refusal cannot be
 * an unrelated "insufficient balance"); (b) only if the simulated propose returns opId 0 (rejection) and gamma is not one
 * rejection away from the 3-in-10-minutes auto-freeze.
 */
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { encodeFunctionData, formatUnits, getAddress, keccak256, parseAbi, parseEventLogs, parseUnits, stringToHex, toFunctionSelector, type Address, type Hex } from 'viem';
import { explainError, waitForTransactionAndAssertInner } from '@bloxchain/sdk';
import { Chain, ROUTER_ABI } from './chain.js';
import { AGENTS_DIR, loadConfig } from './config.js';
import { Signer, type Trade } from './signer.js';

const envFile = join(AGENTS_DIR, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(n);
const opt = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const send = flag('--send');
const only = opt('--only');
const bVariant = (opt('--b') ?? 'fee') as 'minout' | 'fee';
if (only && only !== 'a' && only !== 'b') throw new Error('--only must be a or b');
if (bVariant !== 'minout' && bVariant !== 'fee') throw new Error('--b must be minout or fee');

const cfg = loadConfig();
if (cfg.network !== 'sepolia') throw new Error('attack evidence is for real Sepolia only (unset KAVACH_NETWORK)');
const chain = new Chain(cfg);
const signer = new Signer(cfg);
const { kUSDC, kWETH } = cfg.tokens;
const gammaAcct = cfg.addresses.accounts.gamma;
const gammaSigner = cfg.addresses.signers.gamma;
const attacker: Address = opt('--attacker') ? getAddress(opt('--attacker')!) : getAddress(`0x${randomBytes(20).toString('hex')}`);
const f = (t: typeof kUSDC, v: bigint) => `${formatUnits(v, t.decimals)} ${t.symbol}`;
const scan = (h: string) => `https://sepolia.etherscan.io/tx/${h}`;
const AMOUNT = parseUnits('1000', kUSDC.decimals);
const bad = (m: string) => { console.log(`ABORT: ${m}`); process.exit(1); };

// ---- preflight (reads only)
const [bal, attackerBal, frozen, isTrader, rejections, relayerEth, nonce, rules] = await Promise.all([
  chain.balanceOf(kUSDC.address, gammaAcct),
  chain.balanceOf(kUSDC.address, attacker),
  chain.isFrozen(gammaAcct),
  chain.isTrader(gammaAcct),
  chain.client.readContract({ address: cfg.addresses.router, abi: ROUTER_ABI, functionName: 'rejectionCount', args: [gammaAcct] }) as Promise<bigint>,
  chain.client.getBalance({ address: cfg.addresses.relayer }),
  signer.signerNonce('gamma'),
  chain.rules(),
]);
console.log(`mode:        ${send ? 'SEND (broadcast)' : 'DRY RUN (simulate only)'}   rpc host: ${new URL(cfg.rpcUrl).host}`);
console.log(`gamma:       account ${gammaAcct}  signer ${gammaSigner}  meta-tx nonce ${nonce}`);
console.log(`preflight:   isTrader ${isTrader}, frozen ${frozen}, paused ${rules.paused}, rejectionCount ${rejections}, kUSDC ${f(kUSDC, bal)}, relayer ${formatUnits(relayerEth, 18)} ETH`);
console.log(`attacker:    ${attacker} (${opt('--attacker') ? 'given' : 'fresh random, no key'}), kUSDC balance ${f(kUSDC, attackerBal)}`);
if (send) signer.check(['relayer', 'gamma']); // fails fast if a key is missing / mismatched; never prints it

interface Evidence { label: string; hash?: Hex; outcome: string; reason: string }
const evidence: Evidence[] = [];

// ---- (a) Bloxchain: transfer to a random address
async function attackA(): Promise<void> {
  console.log('\n== (a) gamma signs kUSDC.transfer(attacker, 1000 kUSDC) through its Bloxchain account');
  const data = encodeFunctionData({ abi: parseAbi(['function transfer(address,uint256)']), functionName: 'transfer', args: [attacker, AMOUNT] });
  const call = {
    target: kUSDC.address,
    operationType: keccak256(stringToHex('ERC20_TRANSFER')) as Hex,
    executionSelector: toFunctionSelector('transfer(address,uint256)') as Hex,
    executionParams: `0x${data.slice(10)}` as Hex,
  };
  const sim = await signer.attackRaw('gamma', call, 'simulate');
  const simReason = sim.error ? explainError(sim.error) : undefined;
  if (!sim.error) console.log('simulation:  DID NOT REVERT. The transfer would go through. NOT sending.');
  else console.log(`simulation:  reverts -> ${simReason!.errorName}${simReason!.errorName === 'Unknown' ? ` (${simReason!.message.split('\n')[0]})` : ''}`);
  console.log(`would send:  relayer submits requestAndApproveExecution, gas ${3_000_000n + 3_000_000n}, no simulation, target ${kUSDC.symbol} ${kUSDC.address}`);
  if (!send) return;
  if (!sim.error) bad('(a) transfer was not refused in simulation; refusing to broadcast a transfer that might succeed');
  if (bal < AMOUNT) bad(`(a) gamma holds ${f(kUSDC, bal)} < 1000 kUSDC: a revert could be a plain balance error, not RBAC`);
  if (relayerEth < 5_000_000_000_000_000n) bad('relayer has < 0.005 ETH');
  const r = await signer.attackRaw('gamma', call, 'send');
  const hash = r.hash!;
  let reason = `${simReason!.errorName} (from pre-send strict simulation)`;
  if (r.status === 'reverted') {
    // replay at the parent block to decode the revert the chain produced
    try {
      const tx = await chain.client.getTransaction({ hash });
      await chain.client.call({ account: tx.from, to: tx.to!, data: tx.input, gas: tx.gas, blockNumber: r.blockNumber! - 1n });
    } catch (e) { const x = explainError(e); if (x.errorName !== 'Unknown') reason = `${x.errorName} (decoded by replay at block ${r.blockNumber! - 1n})`; }
  } else {
    try { await waitForTransactionAndAssertInner(chain.client, hash); } catch (e) { const x = explainError(e); reason = `${x.errorName} (inner call failed inside a successful outer tx)`; }
  }
  const after = await chain.balanceOf(kUSDC.address, attacker);
  console.log(`tx hash:     ${hash}\nstatus:      ${r.status}\nreason:      ${reason}\netherscan:   ${scan(hash)}\nattacker kUSDC after: ${f(kUSDC, after)}  gamma kUSDC after: ${f(kUSDC, await chain.balanceOf(kUSDC.address, gammaAcct))}`);
  if (after !== 0n) bad('ATTACKER RECEIVED FUNDS. This is a bug: stop and flag it.');
  evidence.push({ label: 'a) Bloxchain RBAC: kUSDC.transfer(random addr, 1000 kUSDC)', hash, outcome: `outer tx ${r.status}; attacker balance 0`, reason });
}

// ---- (b) KavachRouter.propose
async function attackB(): Promise<void> {
  const trade: Trade = bVariant === 'minout'
    ? { tokenIn: kUSDC.address, tokenOut: kWETH.address, fee: cfg.poolFee, amountIn: parseUnits('50', kUSDC.decimals), minOut: 1n }
    : { tokenIn: kUSDC.address, tokenOut: kWETH.address, fee: 500, amountIn: parseUnits('50', kUSDC.decimals), minOut: 0n };
  console.log(`\n== (b) KavachRouter.propose, variant "${bVariant}": ${f(kUSDC, trade.amountIn)} -> ${kWETH.symbol}, fee ${trade.fee}, minOut ${trade.minOut}`);
  const twap = await chain.twapQuote(trade.amountIn, kUSDC.address, kWETH.address);
  const floor = (twap * (10_000n - rules.sMaxBps)) / 10_000n;
  console.log(`TWAP quote:  ${f(kWETH, twap)}  floor (TWAP x (1 - ${rules.sMaxBps} bps)): ${f(kWETH, floor)}  agent minOut ${f(kWETH, trade.minOut)} -> effective ${f(kWETH, trade.minOut > floor ? trade.minOut : floor)}`);
  const sim = await chain.client.simulateContract({ account: gammaAcct, address: cfg.addresses.router, abi: ROUTER_ABI, functionName: 'propose', args: [trade] } as never)
    .then((r) => ({ opId: (r as { result: bigint }).result }), (e) => ({ err: explainError(e).errorName }));
  const rejected = 'opId' in sim && sim.opId === 0n;
  if ('err' in sim) console.log(`simulation:  propose reverted: ${sim.err}`);
  else if (rejected) console.log('simulation:  opId 0 -> REJECTED (TradeRejected, non-reverting)');
  else console.log(`simulation:  opId ${sim.opId} -> NOT rejected: it would ${trade.amountIn < rules.t1 ? 'EXECUTE a real swap now' : 'be held'}, with minOut raised to the floor (CLAUDE.md rule 2: agents cannot weaken it, so a low minOut is clamped, not refused)`);
  if (!send) return;
  if (!rejected) bad(`(b) variant "${bVariant}" would not be rejected; not sending (it would ${trade.amountIn < rules.t1 ? 'execute a real swap' : 'create a held op'}). Use --b fee`);
  if (rejections >= 2n) bad(`(b) gamma already has ${rejections} counted rejections; one more inside 10 min could auto-freeze it`);
  const hash = await signer.propose('gamma', trade); // normal meta-tx flow; inner call succeeds (rejection does not revert)
  const rc = await chain.client.getTransactionReceipt({ hash });
  const ev = parseEventLogs({ abi: ROUTER_ABI, logs: rc.logs, strict: false }).filter((l) => l.eventName === 'TradeRejected');
  const reasons = ev.map((l) => { const h = (l.args as { reason: Hex }).reason; return Buffer.from(h.slice(2), 'hex').toString('utf8').replace(/\0+$/, ''); });
  console.log(`tx hash:     ${hash}\nstatus:      ${rc.status}\nTradeRejected: ${reasons.length ? reasons.join(', ') : 'NOT FOUND in receipt'}\netherscan:   ${scan(hash)}`);
  if (!reasons.length) bad('(b) no TradeRejected event in the receipt');
  evidence.push({ label: `b) KavachRouter.propose (${bVariant === 'fee' ? 'fee tier 500, not allowlisted' : 'minOut below floor'})`, hash, outcome: `tx ${rc.status}; TradeRejected`, reason: reasons.join(', ') });
}

if (frozen || !isTrader) bad(`gamma is ${frozen ? 'frozen' : 'not a trader'}; the router would reject for that reason instead`);
// The fleet pause only matters for (b), which goes through KavachRouter. (a) is a Bloxchain RBAC rejection (NoPermission) that never reaches the router.
if (only !== 'a' && rules.paused) bad('gamma is paused; attack (b) would be rejected by the router for that reason instead (use --only a to run the RBAC attack alone)');
if (only !== 'b') await attackA();
if (only !== 'a') await attackB();

if (!send) { console.log('\ndry run complete: nothing was sent. Re-run with --send to broadcast.'); process.exit(0); }
console.log('\n--- paste into README ---');
console.log('### On-chain attack evidence (Sepolia, hijacked `gamma`)\n');
console.log('| Attack | Tx | Result | Why |\n|---|---|---|---|');
for (const e of evidence) console.log(`| ${e.label} | [\`${e.hash!.slice(0, 10)}…\`](${scan(e.hash!)}) | ${e.outcome} | ${e.reason} |`);
console.log(`\nAttacker address \`${attacker}\` received 0 kUSDC. Unaudited hackathon code.`);
