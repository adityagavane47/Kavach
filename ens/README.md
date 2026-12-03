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

## TODO (tomorrow)
- [ ] Deploy our own **PermissionedResolver** via the `VerifiableFactory` (UUPS proxy, implementation `PermissionedResolverImpl`
      `0x115eb53f0c60696633855f90b138178fb40b2b2c`) and switch `kavach.eth` to it with `setResolver`.
      Enhanced Access Control is required so each agent key can write ONLY its own `kavach.status`.
      Tonight's resolver is `PublicResolverV2` (`0xdc4a563d00f5c3012b699794eb9e13a561be386f`), which cannot scope per-record writes.
- [ ] Renew before expiry (registered for 1 year; grace period is 28 days).
