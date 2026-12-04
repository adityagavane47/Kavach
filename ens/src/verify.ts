// Read-only check of the finished setup: resolvers, records (read back through each name's resolver and, if viem
// supports it, through the ENSv2 Universal Resolver), and the role matrix. Exit code 1 on any mismatch.
import { encodeFunctionData, decodeFunctionResult, namehash, zeroAddress, type Address } from 'viem';
import {
  AGENTS, DESC, MODEL, ROLE, ROLE_SET_TEXT, ROOT_LABEL, VERSION, ETH_REGISTRY, addrOf, addrAbi, addrs, client, dns, fqdn,
  predictProxy, readConfig, registryAbi, resolverAbi, resolverSalt, signerOf, statusResource, textAbi, REGISTRY_SALT, short,
} from './lib.js';

let bad = 0;
const check = (ok: boolean, msg: string) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) bad++; };

async function textVia(resolver: Address, name: string, key: string): Promise<string> {
  const data = encodeFunctionData({ abi: textAbi, functionName: 'text', args: [namehash(name), key] });
  const raw = await client.readContract({ address: resolver, abi: resolverAbi, functionName: 'resolve', args: [dns(name), data] });
  return decodeFunctionResult({ abi: textAbi, functionName: 'text', data: raw });
}
async function addrVia(resolver: Address, name: string): Promise<string> {
  const data = encodeFunctionData({ abi: addrAbi, functionName: 'addr', args: [namehash(name), 60n] });
  const raw = await client.readContract({ address: resolver, abi: resolverAbi, functionName: 'resolve', args: [dns(name), data] });
  return `0x${decodeFunctionResult({ abi: addrAbi, functionName: 'addr', data: raw }).slice(2)}`.toLowerCase();
}

const cfg = await readConfig();
const userRegistry = await predictProxy(REGISTRY_SALT);
check((await client.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getSubregistry', args: [ROOT_LABEL] })).toLowerCase() === userRegistry.toLowerCase(),
  `kavach.eth subregistry = UserRegistry ${short(userRegistry)}`);
const rRoot = await predictProxy(resolverSalt(VERSION.root!));
check((await client.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getResolver', args: [ROOT_LABEL] })).toLowerCase() === rRoot.toLowerCase(),
  `kavach.eth resolver = PermissionedResolver ${short(rRoot)} (was PublicResolverV2)`);

const resolverOf: Record<string, Address> = { treasury: rRoot };
for (const l of AGENTS) resolverOf[l] = await predictProxy(resolverSalt(VERSION[l]!));
for (const l of ['treasury', ...AGENTS]) {
  const got = await client.readContract({ address: userRegistry, abi: registryAbi, functionName: 'getResolver', args: [l] }).catch(() => zeroAddress);
  check(got.toLowerCase() === resolverOf[l]!.toLowerCase(), `${fqdn(l)} registry resolver = ${short(resolverOf[l]!)}`);
}

// root records
check((await textVia(rRoot, fqdn('kavach'), 'kavach.router')).toLowerCase() === (addrs.kavach.router as string).toLowerCase(), 'kavach.eth kavach.router = router');
check((await textVia(rRoot, fqdn('kavach'), 'kavach.lossBound')) === cfg.bound, `kavach.eth kavach.lossBound = Config.bound() (${cfg.bound})`);
// per-name records
for (const l of ['treasury', ...AGENTS] as const) {
  const r = resolverOf[l]!, n = fqdn(l);
  const exp: [string, string][] = [['description', DESC[l]!], ['kavach.role', ROLE[l]!], ['kavach.model', MODEL[l]!],
    ['kavach.limits', cfg.limits], ['kavach.status', l === 'delta' ? 'inactive' : 'active']];
  for (const [k, v] of exp) check((await textVia(r, n, k)) === v, `${n} ${k} = ${v.length > 48 ? v.slice(0, 45) + '...' : v}`);
  check((await addrVia(r, n)) === addrOf(l).toLowerCase(), `${n} addr = ${addrOf(l)}`);
}

// role matrix: signer X holds SET_TEXT[kavach.status] on resolver Y  <=>  X is Y's own agent; nobody but owner has root roles
for (const x of AGENTS) for (const y of AGENTS) {
  const has = await client.readContract({ address: resolverOf[y]!, abi: resolverAbi, functionName: 'hasRoles', args: [statusResource, ROLE_SET_TEXT, signerOf(x)] });
  check(has === (x === y), `${x} signer ${has ? 'CAN' : 'cannot'} write kavach.status on ${y}'s resolver`);
}
for (const x of AGENTS) for (const y of [...AGENTS]) {
  const root = await client.readContract({ address: resolverOf[y]!, abi: resolverAbi, functionName: 'hasRootRoles', args: [ROLE_SET_TEXT, signerOf(x)] });
  check(!root, `${x} signer has no root SET_TEXT on ${y}'s resolver`);
}
// end-to-end: the way apps/dashboard resolve names (ENSv2 Universal Resolver); needs a viem build that speaks UR v2
try {
  const { createPublicClient, http } = await import('viem');
  const { sepolia } = await import('viem/chains');
  const { RPC, protocol } = await import('./lib.js');
  const ur = createPublicClient({ chain: { ...sepolia, contracts: { ...sepolia.contracts, ensUniversalResolver: { address: protocol.universalResolverV2 as Address } } }, transport: http(RPC) });
  for (const l of AGENTS) {
    const st = await ur.getEnsText({ name: fqdn(l), key: 'kavach.status' });
    check(st === (l === 'delta' ? 'inactive' : 'active'), `Universal Resolver: ${fqdn(l)} kavach.status = ${st}`);
  }
  const lb = await ur.getEnsText({ name: 'kavach.eth', key: 'kavach.lossBound' });
  check(lb === cfg.bound, `Universal Resolver: kavach.eth kavach.lossBound = ${lb}`);
} catch (e) { check(false, `Universal Resolver read failed: ${(e as Error).message.split('\n')[0]}`); }
console.log(bad ? `\n${bad} check(s) FAILED` : '\nall checks passed');
process.exit(bad ? 1 : 0);
