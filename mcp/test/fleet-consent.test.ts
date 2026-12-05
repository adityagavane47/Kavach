// Live-chain smoke (read-only): get_fleet must expose accounts/consent/paymentPreference per agent and must NOT trust records.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readTools } from '../src/chain.js';

test('get_fleet returns accounts, live-recomputed consent and payment preference for every agent', { timeout: 60_000 }, async () => {
  const r: any = await readTools.call('get_fleet', {});
  const out = r.structuredContent ?? r;
  assert.ok(out.agents.length >= 4);
  for (const a of out.agents) {
    assert.ok('accounts' in a && 'consent' in a && 'paymentPreference' in a, `${a.agent} missing fields`);
    assert.match(a.consent.recomputed, /^live/);
    assert.equal(typeof a.consent.verified, 'boolean');
  }
  const traders = out.agents.filter((a: any) => ['alpha', 'gamma', 'delta'].includes(a.agent));
  for (const t of traders) assert.ok(t.consent.owner, `${t.agent} owner-consent section present`);
});
