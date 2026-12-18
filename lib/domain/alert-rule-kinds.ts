/**
 * The decisions behind the v2.26 alert rule kinds, with no I/O: the checkers
 * in lib/services/alerts/portfolio-rules.ts fetch, call these and store the
 * state they return. Like every edge-triggered rule here, a first evaluation
 * records where things stand without firing (balanceLastAbove's convention),
 * except a reminder, whose whole point is its date.
 */
import { isPendingPlan } from "@/lib/domain/investment-flows";
import { peaFifthAnniversary } from "@/lib/domain/tax-profile";

const DAY_MS = 86_400_000;

/** How far the last close sits below the highest one, in % (0 at a new high). */
export function drawdownFromPeak(
  series: readonly { close: number }[],
): { peak: number; last: number; drawdownPct: number } | null {
  if (series.length === 0) return null;
  const peak = Math.max(...series.map((p) => p.close));
  const last = series.at(-1)!.close;
  if (!Number.isFinite(peak) || peak <= 0) return null;
  return { peak, last, drawdownPct: ((peak - last) / peak) * 100 };
}

/** How many of the levels the value is at or above, whatever their order. */
export function levelBand(value: number, levels: readonly number[]): number {
  return levels.filter((level) => value >= level).length;
}

export interface BandDecision {
  fire: boolean;
  band: number;
}

/**
 * DRAWDOWN_FROM_PEAK: fires each time a deeper level is reached. Recovering
 * lowers the stored band without firing, so falling back through a level
 * already told fires again.
 */
export function evaluateDrawdown(drawdownPct: number, levelsPct: readonly number[], lastBand: number | null): BandDecision {
  const band = levelBand(drawdownPct, levelsPct);
  return { fire: lastBand !== null && band > lastBand, band };
}

/** EXTERNAL_INDICATOR: fires whenever the value moves to another band, up or down. */
export function evaluateBands(value: number, levels: readonly number[], lastBand: number | null): BandDecision {
  const band = levelBand(value, levels);
  return { fire: lastBand !== null && band !== lastBand, band };
}

export type ShareState = "BELOW" | "WITHIN" | "ABOVE";

/** CATEGORY_SHARE: where a share (%) stands against an optional minimum and maximum. */
export function shareState(pct: number, minPct: number | null, maxPct: number | null): ShareState {
  if (minPct !== null && pct < minPct) return "BELOW";
  if (maxPct !== null && pct > maxPct) return "ABOVE";
  return "WITHIN";
}

/** Fires on leaving the range and on coming back into it. */
export function evaluateShare(state: ShareState, last: ShareState | null): boolean {
  return last !== null && state !== last;
}

export type ReminderSpec =
  | { source: "FIXED_DATE"; month: number; day: number }
  | { source: "PEA_FIFTH_ANNIVERSARY"; peaStart: Date | null };

/** Midnight UTC on a month (1-12) and day, a day past the month's end kept to its last day. */
function dayOfYear(year: number, month: number, day: number): Date {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1, Math.min(day, lastDay)));
}

/**
 * The occurrence a reminder is waiting for: this year's date until that day
 * has passed, then next year's; a PEA's fifth anniversary until it has
 * passed, then none.
 */
export function reminderOccurrence(spec: ReminderSpec, now: Date): Date | null {
  if (spec.source === "PEA_FIFTH_ANNIVERSARY") {
    if (!spec.peaStart) return null;
    const fifth = peaFifthAnniversary(spec.peaStart);
    const day = new Date(Date.UTC(fifth.getUTCFullYear(), fifth.getUTCMonth(), fifth.getUTCDate()));
    return now.getTime() < day.getTime() + DAY_MS ? day : null;
  }
  const thisYear = dayOfYear(now.getUTCFullYear(), spec.month, spec.day);
  return now.getTime() < thisYear.getTime() + DAY_MS ? thisYear : dayOfYear(now.getUTCFullYear() + 1, spec.month, spec.day);
}

/** Due from leadDays before the occurrence, once: not if already told since that moment. */
export function reminderDue(now: Date, occurrence: Date, leadDays: number, lastFiredOn: Date | null): boolean {
  const from = occurrence.getTime() - Math.max(0, leadDays) * DAY_MS;
  if (now.getTime() < from) return false;
  return lastFiredOn === null || lastFiredOn.getTime() < from;
}

export type DcaPeriod = "MONTH" | "QUARTER" | "YEAR";

export interface Period {
  key: string;
  start: Date;
  end: Date;
}

/** The last closed month, quarter or year before `now` (UTC), with its key. */
export function previousPeriod(now: Date, period: DcaPeriod): Period {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  if (period === "YEAR") {
    return { key: String(year - 1), start: new Date(Date.UTC(year - 1, 0, 1)), end: new Date(Date.UTC(year, 0, 1)) };
  }
  if (period === "QUARTER") {
    const currentStart = month - (month % 3);
    const start = new Date(Date.UTC(year, currentStart - 3, 1));
    const quarter = start.getUTCMonth() / 3 + 1;
    return { key: `${start.getUTCFullYear()}-Q${quarter}`, start, end: new Date(Date.UTC(year, currentStart, 1)) };
  }
  const start = new Date(Date.UTC(year, month - 1, 1));
  const key = `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, "0")}`;
  return { key, start, end: new Date(Date.UTC(year, month, 1)) };
}

export interface PurchaseRow {
  label: string;
  amountCents: bigint;
  sourceEventType: string | null;
}

/**
 * Executed purchases of a position: debits whose label starts with its name
 * ("<name> - Sparplan ausgeführt", "<name> - Kauforder", the broker's own
 * wording), pending plan executions left out.
 */
export function countExecutedPurchases(rows: readonly PurchaseRow[], holdingName: string): number {
  const prefix = `${holdingName.toLowerCase()} - `;
  return rows.filter(
    (row) => row.amountCents < BigInt(0) && row.label.toLowerCase().startsWith(prefix) && !isPendingPlan(row),
  ).length;
}

/**
 * MVRV Z-score of the last day: (market cap - realised cap) / the population
 * standard deviation of every market cap so far, the realised cap being the
 * market cap over the MVRV. null without two days or with a non-positive MVRV.
 */
export function mvrvZScore(rows: readonly { marketCap: number; mvrv: number }[]): number | null {
  if (rows.length < 2) return null;
  const last = rows.at(-1)!;
  if (!Number.isFinite(last.mvrv) || last.mvrv <= 0) return null;
  const mean = rows.reduce((sum, r) => sum + r.marketCap, 0) / rows.length;
  const variance = rows.reduce((sum, r) => sum + (r.marketCap - mean) ** 2, 0) / rows.length;
  if (variance === 0) return null;
  return (last.marketCap - last.marketCap / last.mvrv) / Math.sqrt(variance);
}
