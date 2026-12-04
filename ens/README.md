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

## TODO
- [ ] Demo prep: script where alpha's signer sends ONE real `setText` on gamma's name that reverts (fund the signer first).
- [ ] Renew before expiry (registered for 1 year; grace period is 28 days).
