/**
 * Single source for the published bound. Later: read from Config.bound() on Sepolia.
 * B(T) = C_fleet × ceil(T / W) × (s_max + f_pool)
 */
export const PARAMS = {
  cFleet: 10_000, // kUSDC per window
  windowHours: 24, // W
  timelockHours: 24, // T
  sMax: 0.01, // max slippage vs TWAP
  fPool: 0.003, // pool fee
  token: 'kUSDC',
} as const;

const windows = Math.ceil(PARAMS.timelockHours / PARAMS.windowHours);
export const BOUND = {
  amount: Math.round(PARAMS.cFleet * windows * (PARAMS.sMax + PARAMS.fPool)), // 130
  token: PARAMS.token,
  windowHours: PARAMS.windowHours,
} as const;

export const FLEET_CAP = PARAMS.cFleet;
/** Mock: notional the fleet has spent in the current window. Later from FleetCap. */
export const SPENT = 4230;

export const ASSUMPTIONS = [
  'The guardian is honest and can pause the fleet within the time-lock T.',
  'Rule changes (caps, allowlists, router address, roles) happen only through the time-locked path, never through a meta-transaction or broadcaster.',
  'No agent can reach delegatecall or an upgrade.',
  'The TWAP price reference cannot move further than s_max within one observation window. This is a known weakness on a thin test pool.',
  'Kavach contracts are correct. They are unaudited hackathon code.',
];

export const NOT_COVERED = [
  'Market price moves. Each token has a separate position cap, but those losses are not part of B.',
  'Bugs in Kavach contracts. The code is unaudited.',
  'An owner and server compromised together while no guardian is watching during the time-lock.',
];

export const FLEET_ROLL = [
  { ens: 'alpha.kavach.eth', role: 'Trader', model: 'claude-haiku-5-5' },
  { ens: 'gamma.kavach.eth', role: 'Trader', model: 'openrouter/free' },
  { ens: 'risk.kavach.eth', role: 'Co-signer for medium trades', model: 'rules, no model' },
];

export const GITHUB_URL = 'https://github.com/adityagavane47/kavach';
