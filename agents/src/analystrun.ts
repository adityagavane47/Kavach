/**
 * One analyst tick from the CLI. DRY-RUN BY DEFAULT: reads the chain, computes the signal, reads the current ENS record,
 * simulates setText with an eth_call, and prints. Sends nothing. Publishing needs the explicit --live flag.
 *   npm run analyst            # dry run
 *   npm run analyst:live       # publishes kavach.signal (one tx, only if changed)
 */
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Analyst } from './analyst.js';
import { Chain } from './chain.js';
import { AGENTS_DIR, loadConfig } from './config.js';
import { EventFeed } from './events.js';
import { Signer } from './signer.js';

const envFile = join(AGENTS_DIR, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const live = process.argv.includes('--live');
const cfg = loadConfig();
const chain = new Chain(cfg);
const signer = new Signer(cfg);
signer.check(['analyst']); // key present and matches accounts.signers.analyst; never printed
const feed = new EventFeed(cfg, chain, live ? join(AGENTS_DIR, 'events.jsonl') : join(tmpdir(), 'kavach-analyst-dryrun.events.jsonl'));
const analyst = new Analyst(cfg, chain, signer, feed, { mode: live ? 'live' : 'dry' });

const { signal, inputs } = await analyst.compute();
console.log(`mode: ${live ? 'LIVE (will publish)' : 'DRY-RUN (sends nothing)'}`);
console.log(`inputs: spotTick ${inputs.spotTick}, twapTick ${inputs.twapTick}, bucket ticks [${inputs.bucketTicks.join(', ')}], liquidity ${inputs.liquidity}, headroom ${inputs.headroom} raw kUSDC, t1 ${inputs.t1}`);
console.log('computed:', JSON.stringify(signal));
const out = await analyst.tick();
console.log(`current ENS record: ${out.current.status} (${out.current.note})`);
console.log(`result: ${out.action}`);
if (out.action === 'dry-run') console.log(`would write: ${out.text}\nsetText simulation (eth_call): ${out.simulation}`);
if (out.action === 'written') console.log(`tx: ${out.txHash}`);
