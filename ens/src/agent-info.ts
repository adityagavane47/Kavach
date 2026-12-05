// Prints "<resolver> <signer> <dnsName> <statusResource> [<signalResource> (analyst only)]" for one agent (used by scripts/status.sh). Read-only.
import { VERSION, dns, fqdn, predictProxy, resolverSalt, signalResource, signerOf, statusResource, type Label } from './lib.js';
const a = process.argv[2] as Label;
if (!(a in VERSION) || a === ('root' as string)) { console.error('unknown agent'); process.exit(1); }
console.log(await predictProxy(resolverSalt(VERSION[a]!)), signerOf(a), dns(fqdn(a)), statusResource.toString(), ...(a === 'analyst' ? [signalResource.toString()] : []));
