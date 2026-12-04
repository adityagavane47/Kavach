/** Is the delta seat a live trader? If not, when does its time-locked activation land? */
import type { Hex } from './readcore.js';
import { CONFIG_ABI, addresses, publicClient } from './chain.js';

export type SeatStatus =
  | { active: true }
  | { active: false; reason: string; eta?: number };

const delta = addresses.accounts.delta as Hex;
const cfg = <T>(functionName: string, args: readonly unknown[] = []) =>
  publicClient.readContract({ address: addresses.kavach.config as Hex, abi: CONFIG_ABI, functionName, args } as never) as Promise<T>;

export async function deltaSeat(): Promise<SeatStatus> {
  if (await cfg<boolean>('isTrader', [delta])) return { active: true };

  // A queued Config TRADER change for the delta account is the time-lock the seat is waiting on.
  const ids = await cfg<readonly bigint[]>('pendingChanges');
  for (const id of ids) {
    const [key, data, eta] = await cfg<readonly [Hex, Hex, bigint]>('changes', [id]);
    const keyText = Buffer.from(key.slice(2), 'hex').toString('utf8').replace(/\0+$/g, '');
    if (keyText !== 'TRADER') continue;
    const addr = ('0x' + data.slice(2 + 24, 2 + 64)).toLowerCase();
    const allowed = BigInt('0x' + data.slice(2 + 64, 2 + 128)) !== 0n;
    if (addr === delta.toLowerCase() && allowed) {
      const t = new Date(Number(eta) * 1000).toISOString();
      return { active: false, eta: Number(eta), reason: `delta seat not active (time-lock pending until ${t})` };
    }
  }
  if (await cfg<boolean>('isSlot', [delta])) {
    return { active: false, reason: 'delta seat not active (pre-provisioned slot: the guardian must activate it, no time-lock queued)' };
  }
  return { active: false, reason: 'delta seat not active (not a trader and no activation is queued)' };
}
