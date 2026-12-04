import type { AgentName, Hex, KavachEvent } from '@shared/events';
import { publicClient } from './chain';

export interface EvidenceEntry {
  agent: AgentName;
  action: string;
  reason: string;
  txHash: Hex;
}

export const evidence: EvidenceEntry[] = [
  {
    agent: 'gamma',
    action: 'kUSDC.transfer to outside address (0x7061…33d1, 1,000 kUSDC)',
    reason: 'NoPermission',
    txHash: '0xa9a334154c38ec1e1748e28169bb4b3e1fefde2a10d5fd0b13db40ca79543da2',
  },
];

const tsCache = new Map<Hex, number>();
let loadedPromise: Promise<KavachEvent[]> | null = null;

/** Resolve each evidence tx's block timestamp via `publicClient` once on load and cache it. */
export function loadEvidenceEvents(): Promise<KavachEvent[]> {
  if (!loadedPromise) {
    loadedPromise = Promise.all(
      evidence.map(async (item): Promise<KavachEvent | null> => {
        try {
          let ts = tsCache.get(item.txHash);
          if (ts == null) {
            const receipt = await publicClient.getTransactionReceipt({ hash: item.txHash });
            const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
            ts = Number(block.timestamp);
            tsCache.set(item.txHash, ts);
          }
          return {
            type: 'AttackBlocked',
            ts,
            txHash: item.txHash,
            agent: item.agent,
            attack: item.action,
            reason: item.reason,
          };
        } catch (err) {
          console.warn('[kavach] failed to read evidence tx', item.txHash, err);
          return null;
        }
      }),
    ).then((items) => {
      const ok = items.filter((x): x is KavachEvent => x !== null);
      if (ok.length < evidence.length) loadedPromise = null; // retry missing items later
      return ok;
    });
  }
  return loadedPromise;
}
