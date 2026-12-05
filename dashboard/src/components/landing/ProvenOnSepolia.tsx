import { etherscanTx, shortHash } from '@/lib/format';

const EVIDENCE: { label: string; tx: string }[] = [
  {
    label: 'Hijacked agent tried to send 1,000 kUSDC out → blocked by Bloxchain permissions',
    tx: '0xa9a334154c38ec1e1748e28169bb4b3e1fefde2a10d5fd0b13db40ca79543da2',
  },
  {
    label: 'Trade on a forbidden pool → rejected by the router',
    tx: '0x8b5aa8547b790603d86c1052feb1fd22dcc4e811168f69bf86fb38f0f622490d',
  },
  {
    label: '1,000 kUSDC trade held, co-signed by the risk agent',
    tx: '0x10686d919a4f9f52d53043febf3babaf14e74f5e55ba49b01868d991d0ce53f9',
  },
  {
    label: '2,500 kUSDC trade held, approved by the human guardian',
    tx: '0xfd7adfc1f9d7b27a19111af782941657bf48e126ebeea3a8bc616e56bb286045',
  },
  {
    label: 'Rule change queued behind a 24h time-lock',
    tx: '0x311329fe39085d41f556eecbacdb2a419d11c2e78e3facff1d95f6eb9437054a',
  },
  {
    label: 'Analyst published its market signal to its own ENS record',
    tx: '0xbc70e4d2236fd245ef1a655080e7f1682f8215c568c9c73baa65a1b884d489c1',
  },
];

export function ProvenOnSepolia() {
  return (
    <section id="proven" className="scroll-mt-8 border-t border-steel px-6 py-20 sm:px-12 lg:pl-24 lg:pr-12">
      <h2 className="text-t33">Proven on Sepolia</h2>
      <ul className="mt-8 max-w-4xl">
        {EVIDENCE.map((item) => (
          <li
            key={item.tx}
            className="flex flex-col justify-between gap-2 border-t border-steel py-3.5 last:border-b sm:flex-row sm:items-baseline sm:gap-6"
          >
            <span>{item.label}</span>
            <a
              href={etherscanTx(item.tx)}
              target="_blank"
              rel="noreferrer"
              className="tnum shrink-0 text-steel underline underline-offset-4 hover:text-ink"
            >
              {shortHash(item.tx)} on Etherscan
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
