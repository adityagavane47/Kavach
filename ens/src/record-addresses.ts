// After a successful live run + `npm run verify`, merges the ENS entries into ../shared/addresses.json
// (kept separate so you can commit it on its own). Refuses to write unless the on-chain state matches.
import { readFileSync, writeFileSync } from 'node:fs';
import { AGENTS, REGISTRY_SALT, VERSION, addrs, client, predictProxy, protocol, registryAbi, resolverSalt, ETH_REGISTRY } from './lib.js';
const root = await predictProxy(resolverSalt(VERSION.root!));
const cur = await client.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getResolver', args: ['kavach'] });
if (cur.toLowerCase() !== root.toLowerCase()) { console.error('kavach.eth is not on the new resolver yet; not writing'); process.exit(1); }
const resolvers: Record<string, string> = { kavach: root, treasury: root };
for (const l of AGENTS) resolvers[l] = await predictProxy(resolverSalt(VERSION[l]!));
const path = new URL('../../shared/addresses.json', import.meta.url);
const j = JSON.parse(readFileSync(path, 'utf8'));
j.ens = { ...j.ens, resolver: root, resolverKind: 'PermissionedResolver (per-agent instances; EAC-scoped kavach.status)',
  verifiableFactory: protocol.verifiableFactory, permissionedResolverImpl: protocol.permissionedResolverImpl,
  userRegistry: await predictProxy(REGISTRY_SALT), universalResolver: protocol.universalResolverV2, resolvers };
writeFileSync(path, JSON.stringify(j, null, 2) + '\n');
console.log('updated shared/addresses.json ens.*');
