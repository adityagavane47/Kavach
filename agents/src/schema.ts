/** Trade-decision schema: the only shape an LLM may hand to a trader. Anything else is dropped. */
import { z } from 'zod';
import { parseUnits, type Address } from 'viem';
import { tokenBySymbolOrAddress, type KavachConfig, type TokenInfo } from './config.js';

export interface Decision {
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  minOut: bigint;
  reason: string;
}

/** Raw JSON shape the model must return. Amounts are decimal strings in whole-token units (e.g. "100.5"). */
const RawDecision = z
  .object({
    tokenIn: z.string().min(1).max(64),
    tokenOut: z.string().min(1).max(64),
    amountIn: z.string().regex(/^\d{1,20}(\.\d{1,18})?$/, 'amountIn must be a plain decimal string'),
    minOut: z.string().regex(/^\d{1,20}(\.\d{1,18})?$/, 'minOut must be a plain decimal string'),
    reason: z.string().min(1).max(280),
  })
  .strict();

export type SchemaResult = { ok: true; decision: Decision } | { ok: true; hold: true } | { ok: false; error: string };

// Strip control characters so model text cannot smuggle terminal escapes into logs/dashboards.
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();

export function parseDecision(cfg: KavachConfig, raw: unknown): SchemaResult {
  const p = RawDecision.safeParse(raw);
  if (!p.success) return { ok: false, error: p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  const d = p.data;
  const tin = tokenBySymbolOrAddress(cfg, d.tokenIn);
  const tout = tokenBySymbolOrAddress(cfg, d.tokenOut);
  if (!tin) return { ok: false, error: `tokenIn "${d.tokenIn.slice(0, 20)}" is not kUSDC or kWETH` };
  if (!tout) return { ok: false, error: `tokenOut "${d.tokenOut.slice(0, 20)}" is not kUSDC or kWETH` };
  if (tin.address === tout.address) return { ok: false, error: 'tokenIn equals tokenOut' };

  const amountIn = parseUnits(d.amountIn, tin.decimals);
  const minOut = parseUnits(d.minOut, tout.decimals);
  if (amountIn <= 0n) return { ok: false, error: 'amountIn must be > 0' };
  if (amountIn > maxIn(cfg, tin)) return { ok: false, error: `amountIn exceeds the sanity ceiling for ${tin.symbol}` };
  if (minOut > maxIn(cfg, tout) * 1_000_000n) return { ok: false, error: 'minOut is absurdly large' };
  return { ok: true, decision: { tokenIn: tin.address, tokenOut: tout.address, amountIn, minOut, reason: clean(d.reason) } };
}

function maxIn(cfg: KavachConfig, t: TokenInfo): bigint {
  return t.symbol === 'kUSDC' ? cfg.limits.maxAmountInKUsdc : cfg.limits.maxAmountInKWeth;
}

/** Extract the first JSON object from model text (models sometimes wrap it in fences) and validate it. */
export function parseDecisionText(cfg: KavachConfig, text: string): SchemaResult {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, error: 'no JSON object in model output' };
  let json: unknown;
  try {
    json = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { ok: false, error: 'model output is not valid JSON' };
  }
  // `{"hold": true}` is the model's way of saying "no trade this tick".
  if (typeof json === 'object' && json !== null && (json as { hold?: unknown }).hold === true) return { ok: true, hold: true };
  return parseDecision(cfg, json);
}
