// Simulation-only (eth_call) proof of Enhanced Access Control scoping. Sends NOTHING; no keys.
// Each agent signer: may write ITS OWN kavach.status; everything else reverts with EACUnauthorizedAccountRoles.
import { BaseError, ContractFunctionRevertedError, type Address } from 'viem';
import {
  AGENTS, STATUS_KEY, VERSION, addrOf, client, dns, fqdn, predictProxy, resolverAbi, resolverSalt, signerOf, short, type Label,
} from './lib.js';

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

const resolverOf = {} as Record<Label, Address>;
for (const l of AGENTS) {
  resolverOf[l] = await predictProxy(resolverSalt(VERSION[l]!));
  if (((await client.getCode({ address: resolverOf[l] })) ?? '0x') === '0x') { console.error(`resolver for ${l} not deployed yet; run after apply`); process.exit(2); }
}
for (const a of AGENTS) {
  const s = signerOf(a), mine = resolverOf[a], name = fqdn(a);
  console.log(`\n== ${a} signer ${short(s)} (resolver ${short(mine)})`);
  expect(`${a} writes ITS OWN ${STATUS_KEY}`, await attempt(s, mine, 'setText', [dns(name), STATUS_KEY, 'paused']), 'SUCCESS');
  for (const key of ['kavach.role', 'kavach.limits', 'description', 'kavach.model'])
    expect(`${a} writes its own ${key}`, await attempt(s, mine, 'setText', [dns(name), key, 'x']), 'revert EACUnauthorizedAccountRoles');
  expect(`${a} writes its own addr`, await attempt(s, mine, 'setAddress', [dns(name), 60n, addrOf(a)]), 'revert EACUnauthorizedAccountRoles');
  for (const o of AGENTS.filter((x) => x !== a))
    expect(`${a} writes ${o}'s ${STATUS_KEY}  (cross-agent)`, await attempt(s, resolverOf[o], 'setText', [dns(fqdn(o)), STATUS_KEY, 'fired']), 'revert EACUnauthorizedAccountRoles');
}
console.log(bad ? `\n${bad} FAILED` : '\nall EAC scoping simulations behaved as expected');
process.exit(bad ? 1 : 0);
