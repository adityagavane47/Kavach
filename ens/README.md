# ens/ — Kavach ENS workstream

Registers and configures `kavach.eth` on the ENSv2 deployment on Ethereum Sepolia (11155111).
Unaudited hackathon code. No private keys live in this folder: signing is via the Foundry keystore (`--account owner`).

## Register kavach.eth
```bash
ens/scripts/register.sh --dry-run   # prints the cast commands, sends nothing
ens/scripts/register.sh             # mint -> commit -> wait 65s -> approve exact price -> register (prompts for keystore password per tx)
```
Addresses come from `config.sh` (source: https://docs.ens.domains/learn/deployments/).
The commit secret is stored at `ens/.secrets/kavach.secret` (gitignored via `ens/.gitignore`).

## Setup: PermissionedResolver + subnames + scoped roles
EAC cannot scope a role per name inside one resolver (a text-key role applies to every name the instance serves), so
there is ONE resolver instance per agent, plus one owner-only instance for `kavach.eth` + `treasury`. Each agent signer
gets `ROLE_SET_TEXT` for the `kavach.status` key only, on its own instance only. Unaudited hackathon code.
```bash
cd ens && npm install
npm run plan                      # read-only: stop-check, predicted addresses, 17 txs, simulations (sends nothing)
./scripts/rehearse.sh             # full run on a local anvil fork (impersonated owner, no keys) + verify + revert-test
./scripts/apply.sh --dry-run      # prints the cast commands
./scripts/apply.sh                # real: `cast send --account owner` per tx, asks for 'yes' first, idempotent/resumable
npm run verify                    # read-back through resolvers and the ENSv2 Universal Resolver + role matrix
npm run revert-test               # simulation-only EAC proof (every non-status write and every cross-agent write reverts)
npx tsx src/record-addresses.ts   # then commit shared/addresses.json on its own
./scripts/status.sh fire gamma    # kavach.status=fired + revoke the agent's role
./scripts/status.sh spawn delta   # kavach.status=active (guardian runs Config.activate first)
```
Protocol addresses are in `protocol.json` (docs.ens.domains/ens-deployments, checked for code on-chain). No script accepts a private key.

## Standard agent records: ENSIP-26 + ERC-8004 / ENSIP-25
Mentor request. ERC-8004 is used ONLY as an identity link for ENS (CLAUDE.md), not as a feature.
- **ENSIP-26** on `alpha|gamma|risk|delta.kavach.eth`: `agent-context` (Markdown: what it does, live Config limits, dashboard link) and
  `agent-endpoint[web]` = dashboard URL. No `mcp`/`a2a` endpoint exists, so none is published.
- **ERC-8004** IdentityRegistry `0x8004A818BFB912233c491871b3d84c89A494BD9e` (ERC-1967 proxy, "AgentIdentity" 2.0.0): the owner EOA registers
  each agent, then `setAgentURI` to a `data:` URI of the generated registration file (name = ENS name, ENS + web + agentWallet services).
- **ENSIP-25** on each name: `agent-registration[<ERC-7930 registry>][<agentId>] = "1"`. Sepolia registry encoding:
  `0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e` (version 0001, eip155 0000, 3-byte chain ref aa36a7, 20-byte address).
- Only the owner writes any of these keys; agent signers keep `ROLE_SET_TEXT` on `kavach.status` alone (verify.ts + revert-test.ts prove it).
```bash
export DASHBOARD_URL=https://<public dashboard>     # required; nothing in the repo supplies it
npm run erc8004                                     # read-only: registry code/ABI check, simulated register(), generated files in .plan/registrations/
./scripts/rehearse-8004.sh                          # full run on a local fork (no keys), ids in .plan/erc8004-ids.rehearse.json
./scripts/erc8004.sh --dry-run                      # prints the cast commands
./scripts/erc8004.sh                                # real: 4x register() + 4x setAgentURI via `cast send --account owner`, resumable
ENS_ERC8004_IDS=.plan/erc8004-ids.json ./scripts/apply.sh   # queues + sends the agent-context / agent-endpoint / agent-registration setText txs
npx tsx src/record-addresses.ts --erc8004           # writes shared/addresses.json ens.erc8004 (commit on its own)
```
After the ids are in `shared/addresses.json`, `plan.ts`, `verify.ts` and `revert-test.ts` pick them up with no env var.

## analyst.kavach.eth (advisory agent, no value path)
`analyst` has its own PermissionedResolver (version 5), a signer EOA (public address in `shared/addresses.json` `accounts.signers.analyst`; the key lives only in `agents/.env`),
and **no** Bloxchain account, Config role or router role. Its `addr` record is the signer. EAC: the analyst signer holds `ROLE_SET_TEXT` on exactly two keys of its OWN resolver,
`kavach.status` and `kavach.signal`. Nothing else, nowhere else (verify.ts + revert-test.ts prove it, including that no other agent signer can write the analyst's `kavach.signal`).
`kavach.signal` is untrusted data: anything that reads it must validate against a fixed schema and never pass its text into a trader prompt.
```bash
export DASHBOARD_URL=https://<public dashboard>
export ANALYST_SIGNER=0x<analyst signer>   # only until accounts.signers.analyst is in shared/addresses.json (must match it afterwards)
npm run plan && ./scripts/apply.sh --dry-run        # read-only
./scripts/erc8004.sh                                # register() + setAgentURI for analyst only (others are already done, no tx)
ENS_ERC8004_IDS=.plan/erc8004-ids.json ./scripts/apply.sh   # deploy resolver, register subname, grant status+signal, ENSIP-25/26 records
npx tsx src/record-addresses.ts && npx tsx src/record-addresses.ts --erc8004   # resolvers.analyst, signers.analyst, agentIds.analyst
./scripts/status.sh fire analyst                    # status=fired + revoke BOTH roles
```

## Operated accounts, signed consent, payment preference (owner-written, agents get NO role on these keys)
Per agent name: `kavach.accounts` (JSON list: chain, address, role), `kavach.accounts.consent` + `.consentMessage` (EIP-191 by the agent signer over
`I, <signer>, operate <account> on eip155:11155111 for <name>.kavach.eth. Issued <YYYY-MM-DD>.`), `kavach.paymentPreference`
(`{"chains":[..],"assets":[{symbol,address}],"payTo":..}`). Trader accounts also get `kavach.accounts.ownerConsent` + `.ownerConsentMessage`.
risk and analyst have no Bloxchain account: they list their signer EOA (`role: signer-eoa`) and `payTo` is that EOA.

**Consent route.** `@bloxchain/contracts` 2.0.0 accounts do **not** implement ERC-1271 (no `isValidSignature` in the sources or ABI; the live accounts revert
`NotSupported`), so a governed account cannot sign for itself. Route taken: a second signature by the account OWNER EOA (`ownerConsent`), and `verify.ts`
also proves on-chain that `account.owner()` is that EOA and the agent signer holds `KAVACH_TRADER` on the account (`hasRole`, a public read).
```bash
cd agents && npm run -s consent:sign -- 2026-12-05 > ../ens/consent/agents.json   # you run it; prints only {date, signatures}
cd ens && ./scripts/sign-owner-consent.sh 2026-12-05                              # keystore `owner`; writes ens/consent/owner.json
npm run plan && ./scripts/apply.sh                                                 # plan re-checks every signature recovers first
npm run verify && npm run revert-test
```

## TODO
- [ ] Demo prep: script where alpha's signer sends ONE real `setText` on gamma's name that reverts (fund the signer first).
- [ ] Renew before expiry (registered for 1 year; grace period is 28 days).
