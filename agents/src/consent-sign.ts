/**
 * Signs the ENS "operated account" consent sentence with each agent's own key (via signer.ts, the only module that touches keys).
 * Prints ONLY JSON {date, signatures}: no keys, no env, no messages. Run it yourself and redirect to ens/consent/agents.json:
 *   npm run -s consent:sign -- 2026-12-05 > ../ens/consent/agents.json
 * Needs ALPHA_PK, GAMMA_PK, DELTA_PK, RISK_PK, ANALYST_PK in agents/.env (each is checked against its on-chain address).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { AGENTS_DIR, loadConfig } from './config.js';
import { Signer } from './signer.js';

const envFile = join(AGENTS_DIR, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const date = process.argv[2] ?? '';
if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { console.error('usage: npm run -s consent:sign -- YYYY-MM-DD > ../ens/consent/agents.json'); process.exit(2); }
const ROLES = ['alpha', 'gamma', 'delta', 'risk', 'analyst'] as const;
try {
  const signer = new Signer(loadConfig());
  signer.check([...ROLES]);
  const signatures: Record<string, string> = {};
  for (const r of ROLES) signatures[r] = await signer.signConsent(r, date);
  process.stdout.write(`${JSON.stringify({ date, signatures }, null, 2)}\n`);
} catch (e) {
  console.error(`consent:sign failed: ${(e as Error).message.split('\n')[0]}`); // messages never contain key material
  process.exit(1);
}
