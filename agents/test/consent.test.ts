import { test } from 'node:test';
import assert from 'node:assert/strict';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { recoverMessageAddress } from 'viem';
import { loadConfig } from '../src/config.js';
import { Signer } from '../src/signer.js';

const base = { KAVACH_NETWORK: 'sepolia', SEPOLIA_RPC: 'http://127.0.0.1:1', KAVACH_DEPLOYMENTS_DIR: 'contracts/deployments/local' };

test('signConsent refuses a bad date and a key that is not the on-chain signer', async () => {
  const cfg = loadConfig(base);
  await assert.rejects(new Signer(cfg, { ALPHA_PK: generatePrivateKey() }).signConsent('alpha', '2026-12-05'), /does not match the alpha address/);
  await assert.rejects(new Signer(cfg, {}).signConsent('alpha', 'tomorrow'), /YYYY-MM-DD/);
});

test('signConsent signs the fixed sentence for its own signer + governed account (local fork wallets sign over RPC, so use sepolia + throwaway)', async () => {
  const pk = generatePrivateKey(); // throwaway; address is patched into the config below
  const acct = privateKeyToAccount(pk);
  const cfg = loadConfig(base);
  cfg.addresses.signers.alpha = acct.address;
  const sig = await new Signer(cfg, { ALPHA_PK: pk }).signConsent('alpha', '2026-12-05');
  const msg = `I, ${acct.address}, operate ${cfg.addresses.accounts.alpha} on eip155:${cfg.chain.id} for alpha.kavach.eth. Issued 2026-12-05.`;
  assert.equal(await recoverMessageAddress({ message: msg, signature: sig }), acct.address);
});
