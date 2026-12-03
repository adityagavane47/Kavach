/** Entry point: one process, each agent a module. `npm run dev` (live) or `DEMO_MODE=1 npm run dev`. */
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Chain } from './chain.js';
import { AGENTS_DIR, loadConfig, type TraderName } from './config.js';
import { ATTACKS, Demo, demoLlm, priceAt, type AttackName } from './demo.js';
import { EventFeed } from './events.js';
import { providerFor, type LlmProvider } from './llm.js';
import { Risk } from './risk.js';
import { Signer } from './signer.js';
import { Trader } from './traders.js';

// agents/.env is read here (and only here) by the runtime itself. Nothing is printed.
const envFile = join(AGENTS_DIR, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const cfg = loadConfig();
const chain = new Chain(cfg);
const signer = new Signer(cfg);
const feed = new EventFeed(cfg, chain);

const active: TraderName[] = (process.env.TRADERS ?? 'alpha,gamma').split(',').map((s) => s.trim()) as TraderName[];
signer.check(['relayer', 'risk', ...active]);

const risk = new Risk(cfg, chain, signer, feed);
risk.attach();

const traders = active.map((name) => {
  const llm: LlmProvider = cfg.demoMode ? demoLlm() : providerFor(name, process.env, (e) => feed.thought(name, `LLM fallback: ${e.message.slice(0, 100)}`));
  return new Trader(name, cfg, chain, signer, llm, feed, cfg.demoMode ? { marketPrice: priceAt } : {});
});

await feed.start();
const tradeEveryMs = Number(process.env.TRADE_EVERY_MS ?? 30_000);
for (const t of traders) t.start(tradeEveryMs);
const sweep = setInterval(() => void risk.sweepExpired().catch(() => undefined), 30_000);

if (cfg.demoMode) {
  const demo = new Demo(cfg, chain, signer, feed);
  // Local control: POST http://127.0.0.1:8787/attack/<name>
  createServer((req, res) => {
    const m = /^\/attack\/(\w+)$/.exec(req.url ?? '');
    if (req.method !== 'POST' || !m || !ATTACKS.includes(m[1] as AttackName)) {
      res.writeHead(404).end(`POST /attack/{${ATTACKS.join('|')}}\n`);
      return;
    }
    demo.injectAttack(m[1] as AttackName).then(
      (r) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(r)),
      (e: Error) => res.writeHead(500).end(e.message)
    );
  }).listen(Number(process.env.DEMO_PORT ?? 8787), '127.0.0.1');
}

console.log(`kavach agents up: ${cfg.network}${cfg.demoMode ? ' (DEMO_MODE)' : ''}, traders ${active.join(', ')}, events -> ${cfg.eventsFile}`);
const shutdown = () => {
  clearInterval(sweep);
  feed.stop();
  for (const t of traders) t.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
