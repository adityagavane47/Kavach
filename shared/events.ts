// FROZEN interface shared by agents/ and dashboard/. Change only on purpose (human-owned).
export type AgentName = 'alpha' | 'gamma' | 'risk' | 'delta' | 'analyst' | 'advisor';
export type Hex = `0x${string}`;

interface Base { ts: number; txHash?: Hex }

export type KavachEvent =
  | (Base & { type: 'TradeExecuted'; opId: string; agent: AgentName; account: Hex; tokenIn: string; tokenOut: string; amountIn: string; amountOut: string })
  | (Base & { type: 'TradeHeld'; opId: string; agent: AgentName; account: Hex; tier: 2 | 3; tokenIn: string; tokenOut: string; amountIn: string; deadline: number; reason: string })
  | (Base & { type: 'TradeApproved'; opId: string; by: 'risk' | 'guardian' })
  | (Base & { type: 'TradeCancelled'; opId: string; by: 'guardian' })
  | (Base & { type: 'TradeExpired'; opId: string })
  | (Base & { type: 'TradeRejected'; agent: AgentName; account: Hex; reason: string })
  | (Base & { type: 'AgentFrozen'; agent: AgentName; account: Hex; by: 'risk' | 'guardian' | 'router' })
  | (Base & { type: 'FundsRecalled'; agent: AgentName; account: Hex; token: string; amount: string })
  | (Base & { type: 'AgentFired'; agent: AgentName; ens: string })
  | (Base & { type: 'AgentSpawned'; agent: AgentName; account: Hex; ens: string })
  | (Base & { type: 'RuleChangeQueued'; key: string; oldValue: string; newValue: string; executableAt: number })
  | (Base & { type: 'RuleChangeCancelled'; key: string })
  | (Base & { type: 'RuleChangeExecuted'; key: string; newValue: string })
  | (Base & { type: 'FleetPaused' })
  | (Base & { type: 'BoundUpdated'; bound: string; token: 'kUSDC'; windowHours: number })
  | (Base & { type: 'AttackBlocked'; agent: AgentName; attack: string; reason: string })
  | (Base & { type: 'AgentThought'; agent: AgentName; text: string });

export interface AgentInfo {
  name: AgentName;
  ens: string;                 // e.g. "alpha.kavach.eth"
  role: 'trader' | 'co-signer' | 'advisor';
  status: 'active' | 'frozen' | 'fired';
  model: string;               // e.g. "claude-haiku-5-5" or "rules"
  account?: Hex;
  verified: boolean;           // ENS limits match on-chain Config
}
