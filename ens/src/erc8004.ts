// ERC-8004 IdentityRegistry: read-only check + plan. Sends NOTHING, touches no key (scripts/erc8004.sh sends, via `cast --account owner`).
//   npm run erc8004            verify registry code/ABI, show per-agent state, simulate register(), write .plan/registrations/*.json
//   tsx src/erc8004.ts uri <agent> <id>     print the data: URI for that agent's registration file (used by scripts/erc8004.sh)
import { mkdirSync, writeFileSync } from 'node:fs';
import { toFunctionSelector, type Address } from 'viem';
import { AGENTS, OWNER, client, fqdn, short, type Label } from './lib.js';
import { REGISTRY, identityAbi, agentIds, dashboardUrl, fromDataUri, registrationFile, registryInterop, toDataUri } from './agent-meta.js';


const dashOrPlaceholder = () => dashboardUrl() ?? 'https://DASHBOARD_URL.unset.invalid';

if (process.argv[2] === 'uri') {
  const l = process.argv[3] as Label, id = process.argv[4]!;
  if (!AGENTS.includes(l) || !/^\d+$/.test(id)) { console.error('usage: uri <alpha|gamma|risk|delta|analyst> <id>'); process.exit(1); }
  const d = dashboardUrl(); if (!d) { console.error('DASHBOARD_URL is not set'); process.exit(1); }
  console.log(toDataUri(registrationFile(l, id, d)));
  process.exit(0);
}

const code = ((await client.getCode({ address: REGISTRY })) ?? '0x');
if (code === '0x') { console.error(`STOP: ${REGISTRY} has no code on chain ${client.chain.id}`); process.exit(2); }
const impl = await client.getStorageAt({ address: REGISTRY, slot: '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc' });
const implAddr = `0x${(impl ?? '0x').slice(-40)}` as Address;
const implCode = (await client.getCode({ address: implAddr })) ?? '0x';
const [nm, sym, ver] = await Promise.all(['name', 'symbol', 'getVersion'].map((f) => client.readContract({ address: REGISTRY, abi: identityAbi, functionName: f } as never) as Promise<string>));
console.log(`registry ${REGISTRY}  ERC-1967 proxy -> impl ${implAddr} (${(implCode.length - 2) / 2} bytes)  name=${nm} symbol=${sym} version=${ver}`);
console.log(`ERC-7930 interop address (Sepolia): ${registryInterop()}`);
let bad = false;
for (const sig of ['register()', 'setAgentURI(uint256,string)', 'tokenURI(uint256)', 'ownerOf(uint256)']) {
  const has = implCode.includes(toFunctionSelector(sig).slice(2));
  console.log(`${has ? 'ok  ' : 'FAIL'} implementation exposes ${sig}`); bad ||= !has;
}
// simulate register() from the owner: the return value is the id the registry would assign right now
const next = await client.simulateContract({ account: OWNER, address: REGISTRY, abi: identityAbi, functionName: 'register' }).then((r) => String(r.result), (e) => { bad = true; return `SIMULATION REVERTED ${(e as Error).message.split('\n')[0]}`; });
console.log(`simulate register() from owner: would assign agentId ${next}`);

const ids = agentIds(); const dash = dashOrPlaceholder();
mkdirSync(new URL('../.plan/registrations/', import.meta.url), { recursive: true });
let pending = 0;
for (const l of AGENTS) {
  const id = ids[l];
  const shownId = id ?? next;
  const file = registrationFile(l, shownId, dash);
  writeFileSync(new URL(`../.plan/registrations/${l}.json`, import.meta.url), JSON.stringify(file, null, 2));
  if (!id) { pending += 2; console.log(`todo ${fqdn(l)}: register() then setAgentURI(<id>, data: URI ${toDataUri(file).length} chars)   [id shown in .plan/registrations/${l}.json is only a prediction]`); continue; }
  const [owner, uri] = await Promise.all([
    client.readContract({ address: REGISTRY, abi: identityAbi, functionName: 'ownerOf', args: [BigInt(id)] }),
    client.readContract({ address: REGISTRY, abi: identityAbi, functionName: 'tokenURI', args: [BigInt(id)] }),
  ]);
  const okOwner = owner.toLowerCase() === OWNER.toLowerCase();
  const fresh = uri.startsWith('data:') && JSON.stringify(fromDataUri(uri)) === JSON.stringify(file);
  console.log(`${okOwner ? 'ok  ' : 'FAIL'} ${fqdn(l)} id ${id} owner ${short(owner)}${okOwner ? ' (owner EOA)' : ' != OWNER'}; ${fresh ? 'agentURI up to date' : 'agentURI differs -> setAgentURI pending'}`);
  bad ||= !okOwner; if (!fresh) pending++;
}
console.log(`\n${pending} pending 8004 tx(s). Dashboard URL for the file: ${dashboardUrl() ?? 'UNSET (set DASHBOARD_URL before applying)'}. Nothing was sent.`);
process.exit(bad ? 1 : 0);
