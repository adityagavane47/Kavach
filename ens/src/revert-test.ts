// Simulation-only (eth_call) proof of Enhanced Access Control scoping. Sends NOTHING; no keys.
// Each agent signer: may write ITS OWN kavach.status; everything else reverts with EACUnauthorizedAccountRoles.
import { BaseError, ContractFunctionRevertedError, type Address } from 'viem';
import {
  AGENTS, STATUS_KEY, SIGNAL_KEY, WRITABLE, VERSION, addrOf, client, dns, fqdn, predictProxy, resolverAbi, resolverSalt, signerOf, short, type Label,
} from './lib.js';
import { CONSENT_KEYS } from './consent.js';
import { CONTEXT_KEY, WEB_ENDPOINT_KEY, agentIds, registrationKey } from './agent-meta.js';

let bad = 0;
async function attempt(signer: Address, resolver: Address, fn: 'setText' | 'setAddress', args: readonly unknown[]): Promise<string> {
  try {
    await client.simulateContract({ account: signer, address: resolver, abi: resolverAbi, functionName: fn, args } as never);
    return 'SUCCESS';
  } catch (e) {
    if (e instanceof BaseError) {
      const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
      if (r instanceof ContractFunctionRevertedError) return `revert ${r.data?.errorName ?? r.reason ?? 'unknown'}`;
    }
    return `error ${(e as Error).message.split('\n')[0]}`;
  }
}
const expect = (label: string, got: string, want: 'SUCCESS' | 'revert EACUnauthorizedAccountRoles') => {
  const ok = got === want; if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}\n       -> ${got}${ok ? '' : `   (expected ${want})`}`);
};

const rRoot = await predictProxy(resolverSalt(VERSION.root!));
const resolverOf = {} as Record<Label, Address>;
for (const l of AGENTS) {
  resolverOf[l] = await predictProxy(resolverSalt(VERSION[l]!));
  if (((await client.getCode({ address: resolverOf[l] })) ?? '0x') === '0x') { console.error(`resolver for ${l} not deployed yet; run after apply`); process.exit(2); }
}
for (const a of AGENTS) {
  const s = signerOf(a), mine = resolverOf[a], name = fqdn(a), REV = 'revert EACUnauthorizedAccountRoles' as const;
  const short_ = (k: string) => (k.length > 40 ? k.slice(0, 22) + '…' : k);
  console.log(`\n== ${a} signer ${short(s)} (resolver ${short(mine)})`);
  // keys this signer MAY write on its own resolver (status for everyone; analyst also signal)
  for (const key of WRITABLE[a])
    expect(`${a} writes ITS OWN ${key}`, await attempt(s, mine, 'setText', [dns(name), key, key === STATUS_KEY ? 'paused' : 'x']), 'SUCCESS');
  // everything else on its own resolver reverts (incl. the analyst-only signal key for every non-analyst, and near-miss keys)
  const own = ['kavach.role', 'kavach.limits', 'description', 'kavach.model', 'kavach.signals', 'kavach.Signal', SIGNAL_KEY]
    .filter((k) => !WRITABLE[a].includes(k));
  for (const key of own) expect(`${a} writes its own ${key}`, await attempt(s, mine, 'setText', [dns(name), key, 'x']), REV);
  expect(`${a} writes its own addr`, await attempt(s, mine, 'setAddress', [dns(name), 60n, addrOf(a)]), REV);
  // ENSIP-26 / ENSIP-25 records are owner-only: the agent's own key and every other agent's key must revert on every one of them
  const std = [CONTEXT_KEY, WEB_ENDPOINT_KEY, registrationKey(agentIds()[a] ?? '1'), ...CONSENT_KEYS];
  for (const key of std) expect(`${a} writes its own ${short_(key)}`, await attempt(s, mine, 'setText', [dns(name), key, 'x']), REV);
  for (const o of AGENTS.filter((x) => x !== a)) {
    for (const key of [CONTEXT_KEY, WEB_ENDPOINT_KEY, registrationKey(agentIds()[o] ?? '1'), ...CONSENT_KEYS])
      expect(`${a} writes ${o}'s ${short_(key)}  (cross-agent)`, await attempt(s, resolverOf[o], 'setText', [dns(fqdn(o)), key, 'x']), REV);
    // cross-agent: neither status nor signal of anyone else (so other signers can never touch the analyst's kavach.signal, and vice versa)
    for (const key of [STATUS_KEY, SIGNAL_KEY])
      expect(`${a} writes ${o}'s ${key}  (cross-agent)`, await attempt(s, resolverOf[o], 'setText', [dns(fqdn(o)), key, 'fired']), REV);
    expect(`${a} writes ${o}'s addr  (cross-agent)`, await attempt(s, resolverOf[o], 'setAddress', [dns(fqdn(o)), 60n, addrOf(o)]), REV);
  }
  // root resolver (kavach.eth + treasury): owner only
  for (const n of [fqdn('kavach'), fqdn('treasury')]) for (const key of [STATUS_KEY, SIGNAL_KEY, 'kavach.lossBound', 'kavach.router'])
    expect(`${a} writes ${key} on ${n}  (root resolver)`, await attempt(s, rRoot, 'setText', [dns(n), key, 'x']), REV);
}
console.log(bad ? `\n${bad} FAILED` : '\nall EAC scoping simulations behaved as expected');
process.exit(bad ? 1 : 0);
