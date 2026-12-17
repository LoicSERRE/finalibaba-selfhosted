/**
 * A car's value today, from the value typed in and a yearly loss of value
 * (v2.24). Optional: without a rate, or without the date the value was
 * entered, the typed value is the value, as it always was.
 *
 * Compounded and continuous: value x (1 - rate)^years, years counted to the
 * day since the value was entered, so the figure slides a little every day
 * instead of dropping once a year, and typing a new value starts again from
 * it. Never negative, never above the typed value (a date in the future does
 * not make a car appreciate).
 */

const YEAR_MS = 365.25 * 86_400_000;

export interface DepreciatingAsset {
  type: string;
  manualValueCents: bigint | null;
  /** 0-1 a year; null or 0 = none. Absent for callers that never read it. */
  annualDepreciationPct?: number | null;
  manualValueDate?: Date | null;
}

export function depreciatedValueCents(asset: DepreciatingAsset, now: Date): bigint {
  const value = asset.manualValueCents ?? BigInt(0);
  const rate = asset.annualDepreciationPct ?? 0;
  if (asset.type !== "AUTOMOBILE" || !asset.manualValueDate || rate <= 0 || value <= BigInt(0)) return value;
  const years = Math.max(0, (now.getTime() - asset.manualValueDate.getTime()) / YEAR_MS);
  const factor = Math.pow(1 - Math.min(rate, 1), years);
  return BigInt(Math.round(Number(value) * factor));
}
