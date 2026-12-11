export interface ModelPrice { input_usd_per_mtok: number; output_usd_per_mtok: number }
/** Cost in USD from token usage; null if no pricing row (caller falls back to the reserved estimate and flags it). */
export function costFromUsage(price: ModelPrice | null, inputTokens: number, outputTokens: number): number | null {
  if (!price) return null;
  const c = (inputTokens * price.input_usd_per_mtok + outputTokens * price.output_usd_per_mtok) / 1_000_000;
  return Math.round(c * 1e6) / 1e6;
}
