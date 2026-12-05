// Shared helpers for the Kavach ENS scripts. Read-only chain access + calldata builders. NO private keys, NO sending.
import { readFileSync } from 'node:fs';
import {
  concat, createPublicClient, encodeAbiParameters, encodeFunctionData, getCreate2Address, http, keccak256,
  isAddress, namehash, parseAbi, stringToHex, toHex, type Address, type Hex,
} from 'viem';
import { sepolia } from 'viem/chains';
import { packetToBytes } from 'viem/ens';

const HERE = import.meta.dirname;
const readJson = (p: string) => JSON.parse(readFileSync(new URL(p, `file://${HERE}/`), 'utf8'));
export const addrs = readJson('../../shared/addresses.json');
export const protocol = readJson('../protocol.json') as Record<string, string>;
const configAbi = readJson('../../shared/abis/Config.json');

export const RPC = process.env.ENS_RPC ?? process.env.SEPOLIA_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com';
export const client = createPublicClient({ chain: sepolia, transport: http(RPC) });

export const OWNER = addrs.accounts.owner as Address;
export const FACTORY = protocol.verifiableFactory as Address;
export const RESOLVER_IMPL = protocol.permissionedResolverImpl as Address;
export const USER_REGISTRY_IMPL = protocol.userRegistryImpl as Address;
export const ETH_REGISTRY = addrs.ens.ethRegistry as Address;
export const ROOT_NAME = 'kavach.eth';
export const ROOT_LABEL = 'kavach';

// ---- EAC roles (https://docs.ens.domains/ensv2/permissioned-resolver, permissioned-registry)
export const ALL_ROLES = 0x1111111111111111111111111111111111111111111111111111111111111111n;
export const ROLE_SET_TEXT = 1n << 4n;
export const ROLE_SET_RESOLVER = 1n << 24n;
export const ROLE_SET_SUBREGISTRY = 1n << 20n;
// Same bitmap the ETH Registrar gives a name owner (docs: eth-registrar#roles-granted-at-registration)
export const REGISTRATION_ROLE_BITMAP =
  (1n << 20n) | ((1n << 20n) << 128n) | (1n << 24n) | ((1n << 24n) << 128n) | ((1n << 28n) << 128n);
export const STATUS_KEY = 'kavach.status';
export const statusResource = BigInt(keccak256(toHex(STATUS_KEY)));
/** analyst-only key: structured trade signal (data only; every consumer must validate it, never feed it to a prompt as free text). */
export const SIGNAL_KEY = 'kavach.signal';
export const keyResource = (key: string) => BigInt(keccak256(toHex(key)));
export const signalResource = keyResource(SIGNAL_KEY);

export const factoryAbi = parseAbi([
  'function deployProxy(address implementation, uint256 salt, bytes data)',
  'function proxyLogic() view returns (address)',
  'event ProxyDeployed(address indexed sender, address indexed proxyAddress, uint256 salt, address implementation)',
]);
export const resolverAbi = parseAbi([
  'function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)',
  'function setText(bytes name, string key, string value)',
  'function setAddress(bytes name, uint256 coinType, bytes addr)',
  'function grantSetterRoles(bytes setter, address account) returns (bool)',
  'function revokeRoles(uint256 resource, uint256 roleBitmap, address account) returns (bool)',
  'function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)',
  'function resolve(bytes name, bytes data) view returns (bytes)',
  'function hasRootRoles(uint256 roleBitmap, address account) view returns (bool)',
  'error EACUnauthorizedAccountRoles(uint256 resource, uint256 neededRoles, address account)',
  'error EACCannotGrantRoles(uint256 resource, uint256 roleBitmap)',
]);
export const registryAbi = parseAbi([
  'function setSubregistry(uint256 anyId, address subregistry)',
  'function setResolver(uint256 anyId, address resolver)',
  'function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)',
  'function hasRoles(uint256 anyId, uint256 roleBitmap, address account) view returns (bool)',
  'function getResolver(string label) view returns (address)',
  'function getSubregistry(string label) view returns (address)',
  'function getExpiry(uint256 anyId) view returns (uint64)',
  'function initialize((address account, uint256 roleBitmap)[] grants)',
]);
export const textAbi = parseAbi(['function text(bytes32 node, string key) view returns (string)']);
export const addrAbi = parseAbi(['function addr(bytes32 node, uint256 coinType) view returns (bytes)']);

// ---- names / agents
export const dns = (name: string): Hex => toHex(packetToBytes(name));
export const fqdn = (label: string) => (label === ROOT_LABEL ? ROOT_NAME : `${label}.${ROOT_NAME}`);
export type Label = 'alpha' | 'gamma' | 'risk' | 'delta' | 'analyst';
export const AGENTS: Label[] = ['alpha', 'gamma', 'risk', 'delta', 'analyst'];
/** The ONLY keys an agent signer may write, and only on its own resolver instance (EAC ROLE_SET_TEXT per key). Everything else: owner only. */
export const WRITABLE: Record<Label, string[]> = {
  alpha: [STATUS_KEY], gamma: [STATUS_KEY], risk: [STATUS_KEY], delta: [STATUS_KEY], analyst: [STATUS_KEY, SIGNAL_KEY],
};
export const ALL_WRITABLE_KEYS = [...new Set(Object.values(WRITABLE).flat())];

/**
 * Key allowed to write that agent's WRITABLE keys. risk signs with its own EOA (accounts.risk).
 * analyst: accounts.signers.analyst in shared/addresses.json; ANALYST_SIGNER (env) only for dry-run/rehearsal before that
 * entry exists (a mismatch with addresses.json is an error). It never reads a key, only the public address.
 */
export const signerOf = (l: Label): Address => {
  if (l === 'risk') return addrs.accounts.risk as Address;
  if (l === 'analyst') {
    const j = addrs.accounts.signers.analyst as string | undefined, e = process.env.ANALYST_SIGNER;
    if (j && e && j.toLowerCase() !== e.toLowerCase()) throw new Error('ANALYST_SIGNER differs from shared/addresses.json accounts.signers.analyst');
    const a = j ?? e;
    if (!a || !isAddress(a)) throw new Error('analyst signer unknown: set accounts.signers.analyst in shared/addresses.json (or ANALYST_SIGNER=0x… for a dry run)');
    return a as Address;
  }
  return addrs.accounts.signers[l] as Address;
};
/** Value of the `addr` record: the governed account; risk = its EOA; analyst has no governed account, so its signer EOA. */
export const addrOf = (l: Label | 'treasury'): Address => (l === 'analyst' ? signerOf(l) : (addrs.accounts[l] as Address));

export const MODEL: Record<string, string> = {
  treasury: 'none', alpha: 'claude-haiku-5-5', gamma: 'openrouter-free (fallback claude-haiku-5-5)',
  risk: 'none (rule-based, no LLM)', delta: 'claude-haiku-5-5', analyst: 'claude-sonnet-5-5',
};
export const ROLE: Record<string, string> = { treasury: 'treasury', alpha: 'trader', gamma: 'trader', risk: 'risk', delta: 'trader', analyst: 'analyst' };
export const DESC: Record<string, string> = {
  treasury: 'Kavach fleet treasury (Bloxchain governed account). Recall destination for fired agents.',
  alpha: 'Kavach trader agent alpha: Uniswap v3 swaps via KavachRouter.',
  gamma: 'Kavach trader agent gamma: Uniswap v3 swaps via KavachRouter (hijacked in the demo).',
  risk: 'Kavach risk agent: co-signs tier-2 trades, auto-freezes. Rule-based, no LLM.',
  delta: 'Kavach trader agent delta: pre-provisioned slot, spawned on demand.',
  analyst: 'Kavach analyst agent: publishes structured trade signals (kavach.signal). Advisory only: no account, no router or Config role.',
};

// ---- read live values from Config (never hard-coded)
export async function readConfig() {
  const address = addrs.kavach.config as Address;
  const rd = (functionName: string) => client.readContract({ address, abi: configAbi, functionName } as never) as Promise<bigint | number>;
  const [cFleet, t1, t2, sMaxBps, twapWindow, holdPeriod] = await Promise.all(
    ['cFleet', 't1', 't2', 'sMaxBps', 'twapWindow', 'holdPeriod'].map(rd));
  const [bound, criticalChangePending] = (await client.readContract(
    { address, abi: configAbi, functionName: 'bound' } as never)) as [bigint, boolean];
  const limits = JSON.stringify({
    cFleet: String(cFleet), t1: String(t1), t2: String(t2), sMaxBps: String(sMaxBps),
    twapWindow: String(twapWindow), holdPeriod: String(holdPeriod), windowSec: 86400, delaySec: 86400,
  });
  const raw = { cFleet: BigInt(cFleet!), t1: BigInt(t1!), t2: BigInt(t2!), sMaxBps: BigInt(sMaxBps!), bound };
  return { limits, bound: String(bound), criticalChangePending, raw };
}

// ---- deterministic addresses
const hashAbi = (types: { type: string }[], vals: unknown[]) => keccak256(encodeAbiParameters(types as never, vals as never));
/** salt = keccak256(abi.encode(keccak256("OwnedResolver"), owner, version)), docs scheme; version picks the instance. */
export const resolverSalt = (version: bigint) =>
  BigInt(hashAbi([{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }], [keccak256(stringToHex('OwnedResolver')), OWNER, version]));
export const REGISTRY_SALT = BigInt(hashAbi([{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }],
  [keccak256(stringToHex('UserRegistry')), namehash(ROOT_NAME), 0n]));
/** resolver instance versions: 0 = root + treasury (owner only), 1..5 = one per agent. */
export const VERSION: Record<string, bigint> = { root: 0n, alpha: 1n, gamma: 2n, risk: 3n, delta: 4n, analyst: 5n };

export async function predictProxy(salt: bigint): Promise<Address> {
  const proxyLogic = await client.readContract({ address: FACTORY, abi: factoryAbi, functionName: 'proxyLogic' });
  const outerSalt = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [OWNER, salt]));
  const initCode = concat(['0x3d604d80600a3d3981f3363d3d373d3d3d363d73', proxyLogic, '0x5af43d82803e903d91602b57fd5bf3', outerSalt]);
  return getCreate2Address({ from: FACTORY, salt: outerSalt, bytecodeHash: keccak256(initCode) });
}

// ---- calldata builders
const setText = (name: string, key: string, value: string) =>
  encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns(name), key, value] });
const setAddr = (name: string, a: Address) =>
  encodeFunctionData({ abi: resolverAbi, functionName: 'setAddress', args: [dns(name), 60n, a] });

export interface Records { name: string; addr?: Address; entries: [string, string][] }
export const recordCalls = (r: Records): Hex[] => [
  ...(r.addr ? [setAddr(r.name, r.addr)] : []),
  ...r.entries.map(([k, v]) => setText(r.name, k, v)),
];
export const resolverInit = (calls: Hex[]) =>
  encodeFunctionData({ abi: resolverAbi, functionName: 'initialize', args: [[{ account: OWNER, roleBitmap: ALL_ROLES }], calls] });
export const deployData = (impl: Address, salt: bigint, init: Hex) =>
  encodeFunctionData({ abi: factoryAbi, functionName: 'deployProxy', args: [impl, salt, init] });
/** Setter calldata whose only meaningful parts are the selector + the key (name/value are ignored by the resolver). */
export const grantKeyData = (key: string, signer: Address) =>
  encodeFunctionData({ abi: resolverAbi, functionName: 'grantSetterRoles', args: [encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: ['0x', key, ''] }), signer] });
export const grantStatusData = (signer: Address) => grantKeyData(STATUS_KEY, signer);

export const labelId = (label: string) => BigInt(keccak256(toHex(label)));
export const short = (a: string) => `${a.slice(0, 8)}…${a.slice(-4)}`;
