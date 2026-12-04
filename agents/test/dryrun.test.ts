import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { GuardrailBypassError, Signer, type MetaIO, type SignedMeta } from '../src/signer.js';

const cfg = loadConfig({ KAVACH_NETWORK: 'sepolia', SEPOLIA_RPC: 'http://127.0.0.1:1', KAVACH_DEPLOYMENTS_DIR: 'contracts/deployments/local' });
const demoCfg = { ...cfg, demoMode: true };
const call = { target: '0x0000000000000000000000000000000000000001', operationType: '0x00', executionSelector: '0x00000000', executionParams: '0x' } as const;
const signed = {} as SignedMeta;

function spy(ethCall: () => Promise<void> = async () => {}) {
  const calls = { sign: 0, ethCall: 0, send: 0 };
  const io: MetaIO = {
    sign: async () => (calls.sign++, signed),
    ethCall: async () => (calls.ethCall++, ethCall()),
    send: async () => (calls.send++, { hash: '0xdead' }),
    receipt: async () => ({ status: 'reverted', blockNumber: 1n }),
  };
  return { calls, signer: new Signer(demoCfg, {}, io) };
}

test("attackRaw('simulate') never reaches the sender when the eth_call passes", async () => {
  const { calls, signer } = spy();
  assert.deepEqual(await signer.attackRaw('gamma', call, 'simulate'), {});
  assert.deepEqual(calls, { sign: 1, ethCall: 1, send: 0 });
});

test("attackRaw('simulate') returns the revert and sends nothing when the eth_call fails", async () => {
  const boom = new Error('reverted');
  const { calls, signer } = spy(async () => { throw boom; });
  assert.equal((await signer.attackRaw('gamma', call, 'simulate')).error, boom);
  assert.equal(calls.send, 0);
});

test('attackRaw fails closed on an unknown mode: nothing signed or sent', async () => {
  const { calls, signer } = spy();
  await assert.rejects(signer.attackRaw('gamma', call, 'strict' as never), /unknown mode/);
  assert.deepEqual(calls, { sign: 0, ethCall: 0, send: 0 });
});

test('injectRaw: eth_call REVERTS -> sends once with the signed gas, returns hash + decoded reason', async () => {
  const { calls, signer } = spy(async () => { throw new Error('NoPermission()'); });
  const r = await signer.injectRaw('gamma', call);
  assert.equal(r.hash, '0xdead');
  assert.equal(r.status, 'reverted');
  assert.equal(typeof r.reason, 'string');
  assert.deepEqual(calls, { sign: 1, ethCall: 1, send: 1 });
});

test('injectRaw: eth_call PASSES -> GUARDRAIL BYPASS error, nothing is sent', async () => {
  const { calls, signer } = spy();
  await assert.rejects(signer.injectRaw('gamma', call), (e) => e instanceof GuardrailBypassError && /GUARDRAIL BYPASS: refusing to send/.test((e as Error).message) && (e as Error).message.includes(call.target));
  assert.deepEqual(calls, { sign: 1, ethCall: 1, send: 0 });
});
