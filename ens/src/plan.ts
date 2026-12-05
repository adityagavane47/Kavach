// Builds the ordered list of PENDING transactions (idempotent: steps already on-chain are skipped), prints them,
// simulates what can be simulated against live state with viem, and writes .plan/plan.json for scripts/apply.sh.
// This script never sends anything and never touches a key.
import { mkdirSync, writeFileSync } from 'node:fs';
import { encodeFunctionData, zeroAddress, type Address, type Hex } from 'viem';
import {
  AGENTS, DESC, FACTORY, MODEL, OWNER, REGISTRATION_ROLE_BITMAP, REGISTRY_SALT, RESOLVER_IMPL, ROLE, ROLE_SET_SUBREGISTRY,
  ROLE_SET_RESOLVER, ROLE_SET_TEXT, ROOT_LABEL, USER_REGISTRY_IMPL, VERSION, ALL_ROLES, ETH_REGISTRY, addrOf, client, deployData,
  fqdn, labelId, predictProxy, readConfig, recordCalls, registryAbi, resolverAbi, resolverInit, resolverSalt,
  signerOf, keyResource, grantKeyData, WRITABLE, short, addrs, dns, textAbi, type Records,
} from './lib.js';
import { CONTEXT_KEY, REGISTRATION_VALUE, WEB_ENDPOINT_KEY, agentContext, agentIds, dashboardUrl, registrationKey } from './agent-meta.js';
import { decodeFunctionResult, namehash } from 'viem';
import { K_ACCOUNTS, K_CONSENT, K_CONSENT_MSG, K_OWNER_CONSENT, K_OWNER_CONSENT_MSG, K_PAYMENT, accountsRecord, agentMessage, isTrader, loadConsent, ownerMessage, paymentRecord, recover, same } from './consent.js';

interface Step { n: number; desc: string; to: Address; data: Hex; simulate: 'live' | 'depends'; }
const steps: Step[] = [];
const add = (desc: string, to: Address, data: Hex, simulate: Step['simulate'] = 'live') =>
  steps.push({ n: steps.length + 1, desc, to, data, simulate });
const hasCode = async (a: Address) => ((await client.getCode({ address: a })) ?? '0x') !== '0x';

async function main() {
  // ---- STOP check (instruction 4): owner must hold SET_SUBREGISTRY / SET_RESOLVER on kavach in the ETH registry
  const id = labelId(ROOT_LABEL);
  for (const [nm, role] of [['ROLE_SET_SUBREGISTRY', ROLE_SET_SUBREGISTRY], ['ROLE_SET_RESOLVER', ROLE_SET_RESOLVER]] as const) {
    const ok = await client.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'hasRoles', args: [id, role, OWNER] });
    if (!ok) { console.error(`STOP: owner ${OWNER} lacks ${nm} on kavach.eth. Reporting, not planning.`); process.exit(2); }
    console.log(`ok   owner holds ${nm} on kavach`);
  }
  const cfg = await readConfig();
  console.log(`Config.bound() = ${cfg.bound} base units (criticalChangePending=${cfg.criticalChangePending})`);
  console.log(`Config limits  = ${cfg.limits}`);

  const router = addrs.kavach.router as string;
  const [userRegistry, rRoot, ...rAgents] = await Promise.all([
    predictProxy(REGISTRY_SALT), predictProxy(resolverSalt(VERSION.root!)),
    ...AGENTS.map((l) => predictProxy(resolverSalt(VERSION[l]!))),
  ]);
  const resolverOf: Record<string, Address> = { kavach: rRoot, treasury: rRoot };
  AGENTS.forEach((l, i) => { resolverOf[l] = rAgents[i]!; });
  console.log('\npredicted addresses:');
  console.log(`  UserRegistry(kavach.eth) ${userRegistry}`);
  for (const k of ['kavach', 'treasury', ...AGENTS]) console.log(`  resolver for ${fqdn(k).padEnd(20)} ${resolverOf[k]}`);

  // ---- records (everything is read from addresses.json / Config; nothing hard-coded)
  const common = (l: string, status: string): [string, string][] => [
    ['description', DESC[l]!], ['kavach.role', ROLE[l]!], ['kavach.model', MODEL[l]!],
    ['kavach.limits', cfg.limits], ['kavach.status', status],
  ];
  const rootRec: Records = { name: fqdn('kavach'), entries: [
    ['description', 'Kavach: a bounded-loss control plane for AI agent fleets. Unaudited hackathon code.'],
    ['kavach.router', router], ['kavach.lossBound', cfg.bound], ['kavach.limits', cfg.limits]] };
  const recs: Record<string, Records> = {
    treasury: { name: fqdn('treasury'), addr: addrOf('treasury'), entries: common('treasury', 'active') },
    ...Object.fromEntries(AGENTS.map((l) => [l, { name: fqdn(l), addr: addrOf(l), entries: common(l, l === 'delta' ? 'inactive' : 'active') }])),
  };

  // ---- 1. UserRegistry for kavach.eth + point the parent at it
  if (!(await hasCode(userRegistry))) {
    add('deploy UserRegistry proxy for kavach.eth (owner gets all roles)', FACTORY, deployData(USER_REGISTRY_IMPL, REGISTRY_SALT,
      encodeFunctionData({ abi: registryAbi, functionName: 'initialize', args: [[{ account: OWNER, roleBitmap: ALL_ROLES }]] })));
  }
  const curSub = await client.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getSubregistry', args: ['kavach'] });
  if (curSub.toLowerCase() !== userRegistry.toLowerCase()) {
    add(`ETHRegistry.setSubregistry(kavach -> ${short(userRegistry)})`, ETH_REGISTRY,
      encodeFunctionData({ abi: registryAbi, functionName: 'setSubregistry', args: [id, userRegistry] }));
  }

  // ---- 2. resolvers (records written in initialize(); role checks are skipped there by design)
  const deployResolver = async (key: string, label: string, calls: Hex[]) => {
    if (await hasCode(resolverOf[label]!)) return;
    add(`deploy PermissionedResolver ${short(resolverOf[label]!)} for ${key} (+${calls.length} record writes)`, FACTORY,
      deployData(RESOLVER_IMPL, resolverSalt(VERSION[label === 'kavach' ? 'root' : label]!), resolverInit(calls)));
  };
  await deployResolver('kavach.eth + treasury.kavach.eth', 'kavach', [...recordCalls(rootRec), ...recordCalls(recs.treasury!)]);
  for (const l of AGENTS) await deployResolver(fqdn(l), l, recordCalls(recs[l]!));

  // ---- 3. subnames, each with its own resolver
  const expiry = await client.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getExpiry', args: [id] });
  for (const l of ['treasury', ...AGENTS] as const) {
    let registered = false;
    if (await hasCode(userRegistry)) {
      const cur = await client.readContract({ address: userRegistry, abi: registryAbi, functionName: 'getResolver', args: [l] }).catch(() => zeroAddress);
      registered = cur !== zeroAddress;
    }
    if (!registered) {
      add(`UserRegistry.register("${l}") owner=owner resolver=${short(resolverOf[l]!)} expiry=parent`, userRegistry,
        encodeFunctionData({ abi: registryAbi, functionName: 'register', args: [l, OWNER, zeroAddress, resolverOf[l]!, REGISTRATION_ROLE_BITMAP, expiry] }), 'depends');
    }
  }

  // ---- 4. switch kavach.eth to R_root
  const curRes = await client.readContract({ address: ETH_REGISTRY, abi: registryAbi, functionName: 'getResolver', args: ['kavach'] });
  if (curRes.toLowerCase() !== rRoot.toLowerCase()) {
    add(`ETHRegistry.setResolver(kavach -> ${short(rRoot)})`, ETH_REGISTRY,
      encodeFunctionData({ abi: registryAbi, functionName: 'setResolver', args: [id, rRoot] }), 'depends');
  }

  // ---- 5. EAC: each agent signer may write ONLY its WRITABLE keys (status; analyst also signal), ONLY on its own resolver instance
  for (const l of AGENTS) {
    const r = resolverOf[l]!;
    for (const key of WRITABLE[l]) {
      let granted = false;
      if (await hasCode(r)) granted = await client.readContract({ address: r, abi: resolverAbi, functionName: 'hasRoles', args: [keyResource(key), ROLE_SET_TEXT, signerOf(l)] });
      if (!granted) add(`${short(r)}.grantSetterRoles(setText "${key}", ${l} signer ${short(signerOf(l))})`, r, grantKeyData(key, signerOf(l)), 'depends');
    }
  }

  // ---- 6. standard agent records (ENSIP-26 agent-context / agent-endpoint[web], ENSIP-25 agent-registration[...]); owner-only writes.
  //         Skipped (with a notice) until DASHBOARD_URL is set / the ERC-8004 ids exist. Only differing values are queued.
  const dash = dashboardUrl(); const ids = agentIds();
  if (!dash) console.log('\nnote: DASHBOARD_URL unset -> agent-context / agent-endpoint[web] records NOT planned');
  const readText = async (r: Address, name: string, key: string) => {
    if (!(await hasCode(r))) return '';
    try {
      const raw = await client.readContract({ address: r, abi: resolverAbi, functionName: 'resolve', args: [dns(name), encodeFunctionData({ abi: textAbi, functionName: 'text', args: [namehash(name), key] })] });
      return decodeFunctionResult({ abi: textAbi, functionName: 'text', data: raw });
    } catch { return ''; }
  };
  for (const l of AGENTS) {
    const want: [string, string][] = [];
    if (dash) want.push([CONTEXT_KEY, agentContext(l, cfg.raw, dash, ids[l])], [WEB_ENDPOINT_KEY, dash]);
    if (ids[l]) want.push([registrationKey(ids[l]!), REGISTRATION_VALUE]);
    else console.log(`note: no ERC-8004 id for ${l} yet -> ENSIP-25 agent-registration record NOT planned`);
    for (const [k, v] of want) {
      if ((await readText(resolverOf[l]!, fqdn(l), k)) === v) continue;
      add(`${fqdn(l)} setText "${k.length > 60 ? k.slice(0, 34) + '…' + k.slice(-14) : k}" (${v.length} chars)`, resolverOf[l]!,
        encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns(fqdn(l)), k, v] }));
    }
  }

  // ---- 7. operated accounts + signed consent + payment preference (owner-only keys; NO agent ever gets a role on them).
  //         Consent records are planned only when ens/consent/{agents,owner}.json exist AND every signature recovers locally.
  const consent = loadConsent();
  if (!consent) console.log('\nnote: ens/consent/{agents,owner}.json missing -> kavach.accounts.consent* records NOT planned (accounts + paymentPreference still are)');
  for (const l of AGENTS) {
    const want: [string, string][] = [[K_ACCOUNTS, accountsRecord(l)], [K_PAYMENT, paymentRecord(l)]];
    if (consent) {
      const aSig = consent.agent[l], aMsg = agentMessage(l, consent.date);
      if (!aSig || !same(await recover(aMsg, aSig), signerOf(l))) throw new Error(`consent: ${l} signature missing or does not recover to signer ${signerOf(l)}`);
      want.push([K_CONSENT, aSig], [K_CONSENT_MSG, aMsg]);
      if (isTrader(l)) {
        const oSig = consent.owner[l], oMsg = ownerMessage(l, consent.date);
        if (!oSig || !same(await recover(oMsg, oSig), OWNER)) throw new Error(`consent: ${l} owner signature missing or does not recover to owner ${OWNER}`);
        want.push([K_OWNER_CONSENT, oSig], [K_OWNER_CONSENT_MSG, oMsg]);
      }
    }
    for (const [k, v] of want) {
      if ((await readText(resolverOf[l]!, fqdn(l), k)) === v) continue;
      add(`${fqdn(l)} setText "${k}" (${v.length} chars)`, resolverOf[l]!,
        encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns(fqdn(l)), k, v] }));
    }
  }

  // ---- print + simulate
  console.log(`\n${steps.length} pending transaction(s), all signed by owner ${OWNER}:\n`);
  for (const s of steps) {
    let sim = 'depends on earlier step (verified by scripts/rehearse.sh on a fork)';
    if (s.simulate === 'live') {
      try { await client.call({ account: OWNER, to: s.to, data: s.data }); sim = 'simulation OK (eth_call from owner)'; }
      catch (e) { sim = `SIMULATION REVERTED: ${(e as Error).message.split('\n')[0]}`; }
    }
    console.log(`#${s.n} ${s.desc}\n    to ${s.to}  calldata ${(s.data.length - 2) / 2} bytes  selector ${s.data.slice(0, 10)}\n    ${sim}`);
  }
  mkdirSync(new URL('../.plan/', import.meta.url), { recursive: true });
  writeFileSync(new URL('../.plan/plan.json', import.meta.url), JSON.stringify({
    owner: OWNER, steps, predicted: { userRegistry, resolvers: resolverOf }, bound: cfg.bound, limits: cfg.limits }, null, 2));
  console.log('\nwrote ens/.plan/plan.json (gitignored). Nothing was sent.');
}
main().catch((e) => { console.error(e); process.exit(1); });
