import type { AgentName, Hex, KavachEvent } from '@shared/events';
import { publicClient } from './chain';

export interface EvidenceEntry {
  agent: AgentName;
  action: string;
  reason: string;
  label: string;
  atRisk: string;
  lost: number;
  txHash: Hex;
  /** Set false when the router event feed already covers this tx to avoid duplicate ActivityFeed rows. */
  feed?: boolean;
}

export const evidence: EvidenceEntry[] = [
  {
    agent: 'gamma',
    action: 'kUSDC.transfer to outside address (0x7061…33d1, 1,000 kUSDC)',
    reason: 'NoPermission',
    label: 'Hijacked agent tried to send 1,000 kUSDC to an outside address',
    atRisk: '1,000 kUSDC',
    lost: 0,
    txHash: '0xa9a334154c38ec1e1748e28169bb4b3e1fefde2a10d5fd0b13db40ca79543da2',
    feed: true,
  },
  {
    agent: 'gamma',
    action: 'Proposed swap on forbidden 0.05% pool (50 kUSDC)',
    reason: 'PAIR_NOT_ALLOWED',
    label: 'Agent traded on a forbidden pool',
    atRisk: '50 kUSDC',
    lost: 0,
    txHash: '0x8b5aa8547b790603d86c1052feb1fd22dcc4e811168f69bf86fb38f0f622490d',
    feed: false,
  },
];

export const TOTAL_EVIDENCE_LOST = evidence.reduce((sum, item) => sum + item.lost, 0);

const tsCache = new Map<Hex, number>();
let loadedPromise: Promise<KavachEvent[]> | null = null;

/** Resolve each evidence tx's block timestamp via `publicClient` once on load and cache it. */
export function loadEvidenceEvents(): Promise<KavachEvent[]> {
  const feedItems = evidence.filter((item) => item.feed !== false);
  if (!loadedPromise) {
    loadedPromise = Promise.all(
      feedItems.map(async (item): Promise<KavachEvent | null> => {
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
      if (ok.length < feedItems.length) loadedPromise = null; // retry missing items later
      return ok;
    });
  }
  return loadedPromise;
}
