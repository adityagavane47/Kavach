// Pure builders for the standard agent records: ENSIP-26 (agent-context, agent-endpoint[...]), ENSIP-25
// (agent-registration[<ERC-7930 registry>][<agentId>]) and the ERC-8004 registration file. No chain access, no keys.
// Everything is derived from shared/addresses.json + live Config values passed in; nothing is hard-coded.
import { readFileSync } from 'node:fs';
import { formatUnits, getAddress, parseAbi, type Address } from 'viem';
import { DESC, MODEL, ROLE, addrOf, addrs, fqdn, type Label } from './lib.js';

/** ERC-8004 IdentityRegistry on Sepolia (mentor-supplied; code + ABI checked on-chain by `npm run erc8004`). */
export const REGISTRY = (addrs.ens.erc8004?.registry ?? '0x8004A818BFB912233c491871b3d84c89A494BD9e') as Address;

/** ERC-8004 IdentityRegistry surface we use (checked against the live implementation bytecode by erc8004.ts). */
export const identityAbi = parseAbi([
  'function register() returns (uint256 agentId)',
  'function setAgentURI(uint256 agentId, string newURI)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function name() view returns (string)', 'function symbol() view returns (string)', 'function getVersion() view returns (string)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
  'event URIUpdated(uint256 indexed agentId, string newURI, address indexed updatedBy)',
]);

/**
 * ERC-7930 interoperable address, EVM, 20-byte address:
 *   version(2B)=0001 | chainType(2B)=0000 (eip155) | chainRefLen(1B) | chainRef (minimal big-endian) | addrLen(1B)=14 | address
 * Lowercase hex, 0x prefix, per ENSIP-25 examples (mainnet: 0x000100000101148004a169...).
 */
export function erc7930(chainId: number, address: Address): string {
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  return `0x0001${'0000'}${(ref.length / 2).toString(16).padStart(2, '0')}${ref}14${address.slice(2).toLowerCase()}`;
}
export const registryInterop = () => erc7930(addrs.chainId as number, REGISTRY);
/** ENSIP-25 text-record key. Value SHOULD be "1". agentId MUST NOT contain [ or ]. */
export const registrationKey = (agentId: string | bigint) => {
  const id = String(agentId);
  if (/[[\]]/.test(id)) throw new Error('agentId contains [ or ]');
  return `agent-registration[${registryInterop()}][${id}]`;
};
export const REGISTRATION_VALUE = '1';
export const WEB_ENDPOINT_KEY = 'agent-endpoint[web]';
export const CONTEXT_KEY = 'agent-context';

/** Agent ids: ENS_ERC8004_IDS=<json file> (rehearsal / in-progress state) overrides shared/addresses.json ens.erc8004.agentIds. */
export function agentIds(): Partial<Record<Label, string>> {
  const f = process.env.ENS_ERC8004_IDS;
  if (f) { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return {}; } }
  return (addrs.ens.erc8004?.agentIds ?? {}) as Partial<Record<Label, string>>;
}

/** Dashboard base URL. Required (no default): there is no deployed dashboard URL in the repo to point at. */
export function dashboardUrl(): string | undefined {
  const u = process.env.DASHBOARD_URL?.replace(/\/+$/, '');
  if (!u) return undefined;
  if (!/^https?:\/\//.test(u)) throw new Error('DASHBOARD_URL must be an http(s) URL');
  return u;
}

export interface LiveConfig { cFleet: bigint; t1: bigint; t2: bigint; sMaxBps: bigint; bound: bigint }
const kusdc = (v: bigint) => `${Number(formatUnits(v, 6)).toLocaleString('en-US')} kUSDC`;

const WHAT: Record<string, string> = {
  alpha: 'Proposes Uniswap v3 swaps (kUSDC/kWETH) through KavachRouter from its Bloxchain governed account.',
  gamma: 'Proposes Uniswap v3 swaps (kUSDC/kWETH) through KavachRouter from its Bloxchain governed account. Its model is intentionally exposed to prompt injection in the demo.',
  risk: 'Co-signs tier-2 trades and auto-freezes accounts after 3 rejected attempts in 10 minutes. Rule-based, no LLM.',
  delta: 'Pre-provisioned trader slot. Inactive until the guardian activates it on Config; then it proposes swaps like alpha/gamma.',
  analyst: 'Publishes structured trade signals to its own kavach.signal record (data only; consumers must validate it). It has no governed account and no Router or Config role, so it cannot move value.',
};

/** ENSIP-26 agent-context (Markdown). Limits mirror Config at the time of writing; the live source of truth is kavach.limits. */
export function agentContext(l: Label, cfg: LiveConfig, dash: string, agentId?: string): string {
  const router = addrs.kavach.router as string;
  const lines = [
    `# ${fqdn(l)}`,
    `${DESC[l]}`,
    '',
    `- Role: ${ROLE[l]} | Model: ${MODEL[l]} | Status: live in the kavach.status record`,
    `- What it does: ${WHAT[l]}`,
    l === 'analyst'
      ? `- Signer (${addrs.chainId === 11155111 ? 'Sepolia' : `chain ${addrs.chainId}`}, no governed account): ${getAddress(addrOf(l))}. Writes only its own kavach.status and kavach.signal.`
      : `- Governed account (${addrs.chainId === 11155111 ? 'Sepolia' : `chain ${addrs.chainId}`}): ${getAddress(addrOf(l))}`,
    `- KavachRouter: ${router}`,
    `- Limits (enforced on-chain by Config/FleetCap, time-locked 24h; live copy in kavach.limits): fleet cap ${kusdc(cfg.cFleet)} per 24h shared by all agents; trades under ${kusdc(cfg.t1)} execute, up to ${kusdc(cfg.t2)} need risk co-sign, above that need the guardian; max slippage ${Number(cfg.sMaxBps) / 100}% vs TWAP.`,
    `- Cannot: choose a recipient (always its own account), change rules without the 24h time-lock, or exceed the fleet cap. Max fleet loss in 24h: ${kusdc(cfg.bound)} (kavach.eth kavach.lossBound).`,
    `- Dashboard: ${dash}`,
    agentId ? `- ERC-8004: agent #${agentId} in registry ${REGISTRY} (verify via the ${registrationKey(agentId)} record).` : '- ERC-8004: not registered yet.',
    '- Unaudited hackathon code.',
  ];
  return lines.join('\n');
}

/** ERC-8004 registration file (https://eips.ethereum.org/EIPS/eip-8004#registration-v1), generated from our data. */
export function registrationFile(l: Label, agentId: string, dash: string) {
  return {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: fqdn(l),
    description: `${DESC[l]} ${WHAT[l]}`,
    services: [
      { name: 'web', endpoint: dash },
      { name: 'ENS', endpoint: fqdn(l), version: 'v1' },
      { name: 'agentWallet', endpoint: `eip155:${addrs.chainId}:${getAddress(addrOf(l))}` },
    ],
    x402Support: false,
    active: l !== 'delta',
    registrations: [{ agentId: Number(agentId), agentRegistry: `eip155:${addrs.chainId}:${REGISTRY}` }],
    supportedTrust: [],
  };
}
export const toDataUri = (o: unknown) => `data:application/json;base64,${Buffer.from(JSON.stringify(o)).toString('base64')}`;
export const fromDataUri = (u: string) => JSON.parse(Buffer.from(u.replace(/^data:application\/json;base64,/, ''), 'base64').toString('utf8'));
