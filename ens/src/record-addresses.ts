// After a successful live run + `npm run verify`, merges the ENS entries into ../shared/addresses.json
// (kept separate so you can commit it on its own). Refuses to write unless the on-chain state matches.
import { readFileSync, writeFileSync } from 'node:fs';
import { AGENTS, REGISTRY_SALT, signerOf, VERSION, addrs, client, predictProxy, protocol, registryAbi, resolverSalt, ETH_REGISTRY } from './lib.js';
if (process.argv[2] === '--erc8004') {
  // merges ens.erc8004 {registry, interop, agentIds, recordKeys} after scripts/erc8004.sh; refuses if an id is not owned by the owner EOA
  const { AGENTS: AG, OWNER } = await import('./lib.js');
  const { REGISTRY, identityAbi, registryInterop } = await import('./agent-meta.js');
  const st = JSON.parse(readFileSync(process.env.ENS_ERC8004_IDS ?? new URL('../.plan/erc8004-ids.json', import.meta.url), 'utf8'));
  for (const l of AG) {
    if (!st[l]) { console.error(`no agentId for ${l}; run scripts/erc8004.sh first`); process.exit(1); }
    const o = await client.readContract({ address: REGISTRY, abi: identityAbi, functionName: 'ownerOf', args: [BigInt(st[l])] });
    if (o.toLowerCase() !== OWNER.toLowerCase()) { console.error(`#${st[l]} not owned by owner`); process.exit(1); }
  }
  const p = new URL('../../shared/addresses.json', import.meta.url); const j = JSON.parse(readFileSync(p, 'utf8'));
  j.ens.erc8004 = { registry: REGISTRY, interopAddress: registryInterop(), agentIds: Object.fromEntries(AG.map((l) => [l, String(st[l])])),
    recordKeys: { context: 'agent-context', endpointWeb: 'agent-endpoint[web]', registration: 'agent-registration[<interopAddress>][<agentId>]' } };
  writeFileSync(p, JSON.stringify(j, null, 2) + '\n'); console.log('updated shared/addresses.json ens.erc8004'); process.exit(0);
}
const root = await predictProxy(resolverSalt(VERSION.root!));
const cur = await client.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getResolver', args: ['kavach'] });
if (cur.toLowerCase() !== root.toLowerCase()) { console.error('kavach.eth is not on the new resolver yet; not writing'); process.exit(1); }
const resolvers: Record<string, string> = { kavach: root, treasury: root };
for (const l of AGENTS) {
  resolvers[l] = await predictProxy(resolverSalt(VERSION[l]!));
  if (((await client.getCode({ address: resolvers[l] as `0x${string}` })) ?? '0x') === '0x') { console.error(`resolver for ${l} not deployed yet; not writing`); process.exit(1); }
}
const path = new URL('../../shared/addresses.json', import.meta.url);
const j = JSON.parse(readFileSync(path, 'utf8'));
j.ens = { ...j.ens, resolver: root, resolverKind: 'PermissionedResolver (per-agent instances; EAC-scoped kavach.status)',
  verifiableFactory: protocol.verifiableFactory, permissionedResolverImpl: protocol.permissionedResolverImpl,
  userRegistry: await predictProxy(REGISTRY_SALT), universalResolver: protocol.universalResolverV2, resolvers };
// analyst has no Bloxchain account: only its signer EOA is recorded (public address, never a key)
j.accounts.signers = { ...j.accounts.signers, analyst: signerOf('analyst') };
writeFileSync(path, JSON.stringify(j, null, 2) + '\n');
console.log('updated shared/addresses.json ens.* and accounts.signers.analyst');
