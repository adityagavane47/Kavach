// Read-only check of the finished setup: resolvers, records (read back through each name's resolver and, if viem
// supports it, through the ENSv2 Universal Resolver), and the role matrix. Exit code 1 on any mismatch.
import type { Hex } from 'viem';
import { encodeFunctionData, decodeFunctionResult, namehash, zeroAddress, type Address } from 'viem';
import {
  AGENTS, DESC, OWNER, MODEL, ROLE, ROLE_SET_TEXT, ROLE_SET_RESOLVER, ROLE_SET_SUBREGISTRY, ROOT_LABEL, VERSION, ETH_REGISTRY, WRITABLE,
  ALL_WRITABLE_KEYS, addrOf, addrAbi, addrs, client, dns, fqdn, keyResource, labelId,
  predictProxy, readConfig, registryAbi, resolverAbi, resolverSalt, signerOf, textAbi, REGISTRY_SALT, short, type Label,
} from './lib.js';
import {
  CAIP2, CONSENT_KEYS, DATE_RE, K_ACCOUNTS, K_CONSENT, K_CONSENT_MSG, K_OWNER_CONSENT, K_OWNER_CONSENT_MSG, K_PAYMENT, TRADER_ROLE_HASH,
  accountsEntries, isTrader, operatedAccount, paymentPref, recover, same,
} from './consent.js';
import { parseAbi } from 'viem';
import { CONTEXT_KEY, REGISTRATION_VALUE, REGISTRY, WEB_ENDPOINT_KEY, agentContext, agentIds, dashboardUrl, fromDataUri, registrationKey, identityAbi } from './agent-meta.js';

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
    ['kavach.limits', cfg.limits], ['kavach.status', 'active']];
  for (const [k, v] of exp) check((await textVia(r, n, k)) === v, `${n} ${k} = ${v.length > 48 ? v.slice(0, 45) + '...' : v}`);
  check((await addrVia(r, n)) === addrOf(l).toLowerCase(), `${n} addr = ${addrOf(l)}`);
}

// role matrix: signer X holds SET_TEXT[key] on resolver Y  <=>  X is Y's own agent AND key is one of X's WRITABLE keys
// (every agent: kavach.status; analyst: also kavach.signal). Nobody but the owner has root roles, on any resolver incl. the root one.
for (const x of AGENTS) for (const y of AGENTS) for (const k of ALL_WRITABLE_KEYS) {
  const has = await client.readContract({ address: resolverOf[y]!, abi: resolverAbi, functionName: 'hasRoles', args: [keyResource(k), ROLE_SET_TEXT, signerOf(x)] });
  check(has === (x === y && WRITABLE[x].includes(k)), `${x} signer ${has ? 'CAN' : 'cannot'} write ${k} on ${y}'s resolver`);
}
for (const x of AGENTS) for (const [yn, yr] of [...AGENTS.map((y) => [y, resolverOf[y]!] as const), ['kavach/treasury (root)', rRoot] as const]) {
  const root = await client.readContract({ address: yr, abi: resolverAbi, functionName: 'hasRootRoles', args: [ROLE_SET_TEXT, signerOf(x)] });
  check(!root, `${x} signer has no root SET_TEXT on ${yn}'s resolver`);
  if (yr === rRoot) for (const k of ALL_WRITABLE_KEYS) {
    const h = await client.readContract({ address: yr, abi: resolverAbi, functionName: 'hasRoles', args: [keyResource(k), ROLE_SET_TEXT, signerOf(x)] });
    check(!h, `${x} signer cannot write ${k} on the root resolver`);
  }
}
// analyst: no write on any owner-only key of ANY resolver, and no role on the registries (name ownership / resolver / subregistry)
{
  const a = signerOf('analyst');
  const ownerKeys = ['description', 'kavach.role', 'kavach.model', 'kavach.limits', 'kavach.router', 'kavach.lossBound'];
  for (const [yn, yr] of [...AGENTS.map((y) => [y, resolverOf[y]!] as const), ['root', rRoot] as const]) for (const k of ownerKeys) {
    const h = await client.readContract({ address: yr, abi: resolverAbi, functionName: 'hasRoles', args: [keyResource(k), ROLE_SET_TEXT, a] });
    check(!h, `analyst signer cannot write owner-only ${k} on ${yn}'s resolver`);
  }
  for (const [rn, reg, labels] of [['ETHRegistry', ETH_REGISTRY, [ROOT_LABEL]], ['UserRegistry', userRegistry, ['treasury', ...AGENTS]]] as const) for (const l of labels) for (const [rl, role] of [['SET_RESOLVER', ROLE_SET_RESOLVER], ['SET_SUBREGISTRY', ROLE_SET_SUBREGISTRY]] as const) {
    const h = await client.readContract({ address: reg, abi: registryAbi, functionName: 'hasRoles', args: [labelId(l), role, a] }).catch(() => false);
    check(!h, `analyst signer has no ${rl} on ${l} in ${rn}`);
  }
  check(a.toLowerCase() !== OWNER.toLowerCase() && !AGENTS.filter((x) => x !== 'analyst').some((x) => signerOf(x).toLowerCase() === a.toLowerCase()), 'analyst signer is distinct from owner and every other agent signer');
}
// ---- standard agent records: ENSIP-26 (agent-context, agent-endpoint[web]), ENSIP-25 (agent-registration[..][id]) + ERC-8004 entries
const ids = agentIds(), dash = dashboardUrl();
const stdKeys = (l: Label) => [CONTEXT_KEY, WEB_ENDPOINT_KEY, ...(ids[l] ? [registrationKey(ids[l]!)] : [])];
const withIds = AGENTS.filter((l) => ids[l]);
if (!withIds.length) console.log('\nskip ERC-8004 / ENSIP-25/26 checks: no agent ids in shared/addresses.json ens.erc8004 (or ENS_ERC8004_IDS)');
else {
  for (const l of AGENTS.filter((x) => !ids[x])) check(false, `${fqdn(l)} has no ERC-8004 id yet (shared/addresses.json ens.erc8004.agentIds.${l})`);
  console.log('\n-- ERC-8004 + ENSIP-25/26');
  if (!dash) console.log('note: DASHBOARD_URL unset -> agent-context/endpoint are checked for presence only, not exact value');
  for (const l of withIds) {
    const id = ids[l]!, r = resolverOf[l]!, n = fqdn(l);
    const [ctx, web, reg] = await Promise.all([CONTEXT_KEY, WEB_ENDPOINT_KEY, registrationKey(id)].map((k) => textVia(r, n, k)));
    check(dash ? ctx === agentContext(l, cfg.raw, dash, id) : !!ctx?.includes(n), `${n} agent-context ${dash ? '= generated text' : 'present'} (${ctx?.length} chars)`);
    check(dash ? web === dash : /^https?:\/\//.test(web ?? ''), `${n} agent-endpoint[web] = ${web}`);
    check(reg === REGISTRATION_VALUE, `${n} ${registrationKey(id).slice(0, 30)}…[${id}] = "${reg}"`);
    // ERC-8004 side: owner EOA owns it, agentURI is a registration file naming this ENS name + registry + id (registry -> ENS direction of ENSIP-25)
    const [own, uri] = await Promise.all([client.readContract({ address: REGISTRY, abi: identityAbi, functionName: 'ownerOf', args: [BigInt(id)] }),
      client.readContract({ address: REGISTRY, abi: identityAbi, functionName: 'tokenURI', args: [BigInt(id)] })]);
    check(own.toLowerCase() === OWNER.toLowerCase(), `ERC-8004 #${id} (${l}) owned by owner EOA ${short(own)}`);
    let f: any = {}; try { f = fromDataUri(uri); } catch { /* not a data: URI */ }
    const reg0 = f.registrations?.[0], ens = f.services?.find((x: any) => x.name === 'ENS');
    check(f.name === n && ens?.endpoint === n && String(reg0?.agentId) === id && String(reg0?.agentRegistry).toLowerCase() === `eip155:${addrs.chainId}:${REGISTRY}`.toLowerCase(),
      `ERC-8004 #${id} registration file: name/ENS service = ${n}, registry+id match`);
  }
  // nobody but the owner may write ANY of these keys: no agent signer holds SET_TEXT on their resources (own or other resolver), nor root-level
  for (const x of AGENTS) for (const y of AGENTS) for (const k of stdKeys(y)) {
    const res = keyResource(k);
    const has = await client.readContract({ address: resolverOf[y]!, abi: resolverAbi, functionName: 'hasRoles', args: [res, ROLE_SET_TEXT, signerOf(x)] });
    check(!has, `${x} signer cannot write ${k.length > 40 ? k.slice(0, 22) + '…' : k} on ${y}'s resolver`);
  }
}

// ---- operated accounts + signed consent + payment preference (everything recomputed from chain state, nothing trusted from a record)
{
  console.log('\n-- accounts, consent, payment preference');
  const accAbi = parseAbi(['function owner() view returns (address)', 'function hasRole(bytes32,address) view returns (bool)']);
  const json = (v: string): any => { try { return JSON.parse(v); } catch { return undefined; } };
  for (const l of AGENTS) {
    const r = resolverOf[l]!, n = fqdn(l), signer = signerOf(l), acct = operatedAccount(l);
    const [accRaw, cSig, cMsg, oSig, oMsg, payRaw] = await Promise.all([K_ACCOUNTS, K_CONSENT, K_CONSENT_MSG, K_OWNER_CONSENT, K_OWNER_CONSENT_MSG, K_PAYMENT].map((k) => textVia(r, n, k)));
    // 1. listed accounts == shared/addresses.json (and, for risk/analyst, explicitly the signer EOA)
    const list = json(accRaw!);
    const want = accountsEntries(l);
    check(Array.isArray(list) && list.length === want.length && want.every((w, i) => list[i]?.chain === CAIP2 && same(String(list[i]?.address), w.address) && list[i]?.role === w.role),
      `${n} kavach.accounts lists ${want.map((w) => `${w.role} ${short(w.address)}`).join(', ')} (addresses.json)`);
    // 2. agent consent: message has the exact template for this signer/account/name and a valid date; signature recovers to the signer
    const m = /^I, (0x[0-9a-fA-F]{40}), operate (0x[0-9a-fA-F]{40}) on (eip155:\d+) for ([a-z]+\.kavach\.eth)\. Issued (\d{4}-\d{2}-\d{2})\.$/.exec(cMsg ?? '');
    check(!!m && same(m[1]!, signer) && same(m[2]!, acct) && m[3] === CAIP2 && m[4] === n && DATE_RE.test(m[5]!), `${n} consent message names signer ${short(signer)}, account ${short(acct)}, ${CAIP2}, ${n}, issued ${m?.[5]}`);
    let rec = ''; try { rec = await recover(cMsg!, cSig as Hex); } catch { /* malformed */ }
    check(!!rec && same(rec, signer), `${n} kavach.accounts.consent recovers to signer ${short(signer)} (got ${rec ? short(rec) : 'unrecoverable'})`);
    if (isTrader(l)) {
      // 3. trader account: owner consent + on-chain proof the signer really is that account's trader (ERC-1271 unsupported by Bloxchain 2.0.0)
      const om = /^I, (0x[0-9a-fA-F]{40}), own (0x[0-9a-fA-F]{40}) on (eip155:\d+) and authorize (0x[0-9a-fA-F]{40}) to operate it as trader for ([a-z]+\.kavach\.eth)\. Issued (\d{4}-\d{2}-\d{2})\.$/.exec(oMsg ?? '');
      check(!!om && same(om[1]!, OWNER) && same(om[2]!, acct) && om[3] === CAIP2 && same(om[4]!, signer) && om[5] === n && om[6] === m?.[5], `${n} owner consent message names owner, account, signer, ${n}, same issue date`);
      let orec = ''; try { orec = await recover(oMsg!, oSig as Hex); } catch { /* malformed */ }
      check(!!orec && same(orec, OWNER), `${n} kavach.accounts.ownerConsent recovers to owner ${short(OWNER)} (got ${orec ? short(orec) : 'unrecoverable'})`);
      const [accOwner, hasTrader] = await Promise.all([
        client.readContract({ address: acct, abi: accAbi, functionName: 'owner' }),
        client.readContract({ address: acct, abi: accAbi, functionName: 'hasRole', args: [TRADER_ROLE_HASH, signer] }),
      ]);
      check(same(accOwner, OWNER), `${short(acct)}.owner() on-chain = owner ${short(OWNER)}`);
      check(hasTrader, `${short(acct)}.hasRole(KAVACH_TRADER, ${l} signer ${short(signer)}) on-chain`);
    } else {
      check(!oSig && !oMsg, `${n} has no ownerConsent (no governed account; signer EOA only)`);
    }
    // 4. payment preference parses and matches addresses.json
    const pay = json(payRaw!), wp = paymentPref(l);
    check(!!pay && JSON.stringify(pay.chains) === JSON.stringify(wp.chains) && /^eip155:\d+$/.test(pay.chains?.[0] ?? '') && Array.isArray(pay.assets) && pay.assets.length === 1
      && pay.assets[0].symbol === 'kUSDC' && same(String(pay.assets[0].address), wp.assets[0]!.address) && same(String(pay.payTo), wp.payTo),
      `${n} kavach.paymentPreference parses: ${CAIP2}, kUSDC ${short(addrs.tokens.kUSDC.address)}, payTo ${short(wp.payTo)}`);
  }
  // nobody but the owner may write ANY of these keys, on any resolver
  for (const x of AGENTS) for (const y of AGENTS) for (const k of CONSENT_KEYS) {
    const has = await client.readContract({ address: resolverOf[y]!, abi: resolverAbi, functionName: 'hasRoles', args: [keyResource(k), ROLE_SET_TEXT, signerOf(x)] });
    check(!has, `${x} signer cannot write ${k} on ${y}'s resolver`);
  }
}
// end-to-end: the way apps/dashboard resolve names (ENSv2 Universal Resolver); needs a viem build that speaks UR v2
try {
  const { createPublicClient, http } = await import('viem');
  const { sepolia } = await import('viem/chains');
  const { RPC, protocol } = await import('./lib.js');
  const ur = createPublicClient({ chain: { ...sepolia, contracts: { ...sepolia.contracts, ensUniversalResolver: { address: protocol.universalResolverV2 as Address } } }, transport: http(RPC) });
  for (const l of AGENTS) {
    const st = await ur.getEnsText({ name: fqdn(l), key: 'kavach.status' });
    check(st === 'active', `Universal Resolver: ${fqdn(l)} kavach.status = ${st}`);
  }
  for (const l of withIds) {
    const id = ids[l]!;
    for (const k of [CONTEXT_KEY, WEB_ENDPOINT_KEY, registrationKey(id)]) {
      const v = await ur.getEnsText({ name: fqdn(l), key: k });
      check(!!v && (k !== registrationKey(id) || v === REGISTRATION_VALUE), `Universal Resolver: ${fqdn(l)} ${k.length > 40 ? k.slice(0, 22) + '…' : k} = ${(v ?? '').slice(0, 40).replace(/\n/g, ' ')}${(v ?? '').length > 40 ? '…' : ''}`);
    }
  }
  const lb = await ur.getEnsText({ name: 'kavach.eth', key: 'kavach.lossBound' });
  check(lb === cfg.bound, `Universal Resolver: kavach.eth kavach.lossBound = ${lb}`);
} catch (e) { check(false, `Universal Resolver read failed: ${(e as Error).message.split('\n')[0]}`); }
console.log(bad ? `\n${bad} check(s) FAILED` : '\nall checks passed');
process.exit(bad ? 1 : 0);
