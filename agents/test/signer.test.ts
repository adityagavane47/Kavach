import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generatePrivateKey } from 'viem/accounts';
import { loadConfig } from '../src/config.js';
import { Signer } from '../src/signer.js';

const base = { KAVACH_NETWORK: 'sepolia', SEPOLIA_RPC: 'http://127.0.0.1:1', KAVACH_DEPLOYMENTS_DIR: 'contracts/deployments/local' };

test('missing SEPOLIA_RPC is an error', () => {
  assert.throws(() => loadConfig({ KAVACH_NETWORK: 'sepolia', KAVACH_DEPLOYMENTS_DIR: 'contracts/deployments/local' }), /SEPOLIA_RPC/);
});

test('missing or mismatched key fails without echoing the key', () => {
  const cfg = loadConfig(base);
  assert.throws(() => new Signer(cfg, {}).check(['alpha']), /ALPHA_PK is not set/);
  const pk = generatePrivateKey(); // random throwaway, not a real key
  try {
    new Signer(cfg, { ALPHA_PK: pk }).check(['alpha']);
    assert.fail('should not accept a key for the wrong address');
  } catch (e) {
    assert.match((e as Error).message, /does not match the alpha address/);
    assert.ok(!(e as Error).message.includes(pk.slice(2)));
  }
});

test('injectRaw is refused outside DEMO_MODE', async () => {
  const s = new Signer(loadConfig(base), {});
  await assert.rejects(s.injectRaw('gamma', { target: '0x0000000000000000000000000000000000000001', operationType: '0x00', executionSelector: '0x00000000', executionParams: '0x' }), /DEMO_MODE/);
});
