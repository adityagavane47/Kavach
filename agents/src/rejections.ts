/** Counted TradeRejected events for one account in the last 10 minutes (router.rejectionCount is a lifetime total). */
import { hexToString, parseAbiItem, type Address, type Hex } from 'viem';
import type { Chain } from './chain.js';

const TRADE_REJECTED = parseAbiItem('event TradeRejected(address indexed account, bytes32 reason)');
/** PAUSED and NOT_TRADER are not counted by the router (KavachRouter._reject). */
const UNCOUNTED = new Set(['PAUSED', 'NOT_TRADER']);
export const REJECT_WINDOW_SEC = 600n;

export async function recentCountedRejections(chain: Chain, router: Address, account: Address): Promise<number> {
  const head = await chain.client.getBlock();
  const blocksBack = (REJECT_WINDOW_SEC / 12n) + 20n; // generous: Sepolia ~12s blocks; filtered by timestamp below
  const fromBlock = head.number > blocksBack ? head.number - blocksBack : 0n;
  const logs = await chain.client.getLogs({ address: router, event: TRADE_REJECTED, args: { account }, fromBlock, toBlock: head.number });
  let n = 0;
  for (const l of logs) {
    const reason = hexToString(l.args.reason as Hex).replace(/\0+$/, '');
    if (UNCOUNTED.has(reason)) continue;
    const blk = await chain.client.getBlock({ blockNumber: l.blockNumber! });
    if (head.timestamp - blk.timestamp <= REJECT_WINDOW_SEC) n++;
  }
  return n;
}
