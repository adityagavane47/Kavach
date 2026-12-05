const STACK: { name: string; body: string }[] = [
  {
    name: 'Bloxchain',
    body: 'Every agent and the treasury is a governed account; agents can only call propose; admin changes need owner signature + guardian submission and wait 24h.',
  },
  {
    name: 'Uniswap v3',
    body: 'Every trade executes on Uniswap with a 30-min TWAP price floor, so no trade can lose more than 1% + fee.',
  },
  {
    name: 'ENS',
    body: 'Each agent is an ENS name with its role, limits and ERC-8004 identity; agents can only write their own records; the analyst publishes advice through ENS.',
  },
];

export function BuiltWith() {
  return (
    <section className="border-t border-steel px-6 py-20 sm:px-12 lg:pl-24 lg:pr-12">
      <h2 className="text-t33">Built with</h2>
      <div className="mt-8 grid max-w-5xl grid-cols-1 gap-8 md:grid-cols-3">
        {STACK.map((item) => (
          <div key={item.name} className="border-t border-steel pt-4">
            <h3 className="text-t21">{item.name}</h3>
            <p className="mt-2 text-steel">{item.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
