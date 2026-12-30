/**
 * Portfolio returns that a deposit, a withdrawal or a sale reinvested in
 * another wrapper cannot move (v2.24, replacing the cost-basis CAGR):
 *
 * - TWR, time-weighted: the daily returns of the portfolio's value, with each
 *   day's external flow taken out, chained. It measures the investments, not
 *   the timing of the money put in. Needs balance snapshots and the flows of
 *   the window they cover.
 * - XIRR, money-weighted: the single annual rate that turns the opening value
 *   and every external flow since into today's value (v2.25). The history
 *   starts with what the portfolio held on its first tracked day, so it does
 *   not need every flow since the first purchase, which the ledger rarely has.
 * - The money invested: that same opening value plus the external flows
 *   since, so a sale reinvested in another wrapper leaves it unchanged.
 * - The reference indices, fed the very same flows: what the same money, put
 *   in on the same days, would be worth today.
 *
 * Pure: every date comes in as a parameter.
 */
import type { PricePoint } from "@/lib/domain/analytics-market";
import type { ExternalFlow } from "@/lib/domain/investment-flows";

const DAY_MS = 86_400_000;
export const YEAR_DAYS = 365.25;
/** Under a year, an annual rate extrapolates noise: the cumulative figure is given alone. */
const MIN_ANNUALISED_DAYS = 365;
/** XIRR is an annual rate by definition; under a month it is noise, past that it says over how long. */
const MIN_XIRR_DAYS = 30;

export interface BalanceSnapshot {
  accountId: string;
  recordedAt: Date;
  balanceCents: bigint;
}

export interface DailyValue {
  /** UTC day, at midnight. */
  day: Date;
  valueCents: bigint;
}

export interface TwrResult {
  since: Date;
  days: number;
  cumulativePct: number;
  /** Null under a year of history. */
  annualizedPct: number | null;
  /** The portfolio's value on the first day of the window. */
  startValueCents: bigint;
}

export type XirrResult =
  /** `days`: the window it was annualised over (under 365, an extrapolation). */
  | { status: "ok"; pct: number; days: number }
  | { status: "none" };

/** What the window started from and the money put in since. */
export interface OpeningBasis {
  since: Date;
  /** The portfolio's value at the end of the window's first day. */
  openingValueCents: bigint;
  /** External flows after that day, withdrawals subtracted. */
  netFlowsCents: bigint;
  /** openingValueCents + netFlowsCents: the money invested. */
  investedCents: bigint;
}

const dayStart = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

export function annualize(cumulativePct: number, days: number): number | null {
  if (days < MIN_ANNUALISED_DAYS) return null;
  return (Math.pow(1 + cumulativePct / 100, YEAR_DAYS / days) - 1) * 100;
}

/** Each day's last balance per account, and the first day each account has one. */
function snapshotsByDay(snapshots: readonly BalanceSnapshot[], accountIds: ReadonlySet<string>) {
  const byDay = new Map<number, Map<string, bigint>>();
  const firstDay = new Map<string, number>();
  for (const s of [...snapshots].sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime())) {
    if (!accountIds.has(s.accountId)) continue;
    const day = dayStart(s.recordedAt);
    if (!firstDay.has(s.accountId)) firstDay.set(s.accountId, day);
    const values = byDay.get(day) ?? new Map<string, bigint>();
    values.set(s.accountId, s.balanceCents);
    byDay.set(day, values);
  }
  return { byDay, firstDay };
}

/**
 * End-of-day value of the portfolio, every day from the first one on which
 * every account in it has a snapshot (an account whose history starts later
 * would otherwise show up as a gain). Each account carries its last known
 * value forward over days without a snapshot.
 */
export function dailyPortfolioValues(
  snapshots: readonly BalanceSnapshot[],
  accountIds: ReadonlySet<string>,
  now: Date,
): DailyValue[] {
  const { byDay, firstDay } = snapshotsByDay(snapshots, accountIds);
  if (firstDay.size === 0) return [];
  const start = Math.max(...firstDay.values());
  const end = dayStart(now);
  const current = new Map<string, bigint>();
  for (const [day, values] of [...byDay.entries()].sort(([a], [b]) => a - b)) {
    if (day > start) break;
    for (const [id, v] of values) current.set(id, v);
  }
  const series: DailyValue[] = [];
  for (let day = start; day <= end; day += DAY_MS) {
    if (day > start) for (const [id, v] of byDay.get(day) ?? []) current.set(id, v);
    series.push({ day: new Date(day), valueCents: [...current.values()].reduce((a, b) => a + b, BigInt(0)) });
  }
  return series;
}

function flowsByDay(flows: readonly ExternalFlow[]): Map<number, bigint> {
  const byDay = new Map<number, bigint>();
  for (const f of flows) byDay.set(dayStart(f.date), (byDay.get(dayStart(f.date)) ?? BigInt(0)) + f.amountCents);
  return byDay;
}

/**
 * Daily-chained TWR: r_d = (V_d - F_d) / V_(d-1) - 1. A flow is taken as
 * landing during its day, so the day's closing value already holds it. A day
 * that starts from nothing (V_(d-1) <= 0) contributes no return.
 */
export function timeWeightedReturn(values: readonly DailyValue[], flows: readonly ExternalFlow[]): TwrResult | null {
  if (values.length < 2) return null;
  const byDay = flowsByDay(flows);
  let growth = 1;
  for (let i = 1; i < values.length; i++) {
    const previous = Number(values[i - 1].valueCents);
    if (previous <= 0) continue;
    const flow = Number(byDay.get(values[i].day.getTime()) ?? BigInt(0));
    growth *= (Number(values[i].valueCents) - flow) / previous;
  }
  const days = Math.round((values.at(-1)!.day.getTime() - values[0].day.getTime()) / DAY_MS);
  const cumulativePct = (growth - 1) * 100;
  return {
    since: values[0].day,
    days,
    cumulativePct,
    annualizedPct: annualize(cumulativePct, days),
    startValueCents: values[0].valueCents,
  };
}

interface DatedAmount {
  date: Date;
  /** Investor's view: money paid in is negative, money received positive. */
  amount: number;
}

function npv(rate: number, cashflows: readonly DatedAmount[], t0: number): number {
  return cashflows.reduce((sum, c) => sum + c.amount / Math.pow(1 + rate, (c.date.getTime() - t0) / (YEAR_DAYS * DAY_MS)), 0);
}

/**
 * The annual rate r with NPV(r) = 0, by bisection on [-99 %, +1000 %]: slower
 * than Newton but it cannot diverge, and a few dozen flows make it instant.
 * Null when the cashflows do not change sign or no root lies in the range.
 */
export function xirr(cashflows: readonly DatedAmount[]): number | null {
  if (cashflows.length < 2) return null;
  const hasIn = cashflows.some((c) => c.amount < 0);
  const hasOut = cashflows.some((c) => c.amount > 0);
  if (!hasIn || !hasOut) return null;
  const t0 = Math.min(...cashflows.map((c) => c.date.getTime()));
  let low = -0.99;
  let high = 10;
  let fLow = npv(low, cashflows, t0);
  if (fLow * npv(high, cashflows, t0) > 0) return null;
  for (let i = 0; i < 200 && high - low > 1e-10; i++) {
    const mid = (low + high) / 2;
    const fMid = npv(mid, cashflows, t0);
    if (fLow * fMid <= 0) high = mid;
    else {
      low = mid;
      fLow = fMid;
    }
  }
  return ((low + high) / 2) * 100;
}

/** The flows the window's day-one value does not already hold. */
export function flowsAfterOpening(flows: readonly ExternalFlow[], since: Date): ExternalFlow[] {
  return flows.filter((f) => f.date.getTime() >= since.getTime() + DAY_MS);
}

export function openingBasis(twr: TwrResult, flows: readonly ExternalFlow[]): OpeningBasis {
  const netFlowsCents = flowsAfterOpening(flows, twr.since).reduce((sum, f) => sum + f.amountCents, BigInt(0));
  return {
    since: twr.since,
    openingValueCents: twr.startValueCents,
    netFlowsCents,
    investedCents: twr.startValueCents + netFlowsCents,
  };
}

/**
 * Money-weighted return since the window opened, as a percentage a year: the
 * opening value counts as money put in on the first day, then every flow
 * since on its day, against `valueCents` at `now`.
 */
export function portfolioXirr(
  basis: OpeningBasis | null,
  flows: readonly ExternalFlow[],
  valueCents: bigint,
  now: Date,
): XirrResult {
  if (basis === null || basis.openingValueCents <= BigInt(0)) return { status: "none" };
  const days = Math.floor((now.getTime() - basis.since.getTime()) / DAY_MS);
  if (MIN_XIRR_DAYS > days) return { status: "none" };
  const pct = xirr([
    { date: basis.since, amount: -Number(basis.openingValueCents) },
    ...flowsAfterOpening(flows, basis.since).map((f) => ({ date: f.date, amount: -Number(f.amountCents) })),
    { date: now, amount: Number(valueCents) },
  ]);
  return pct === null ? { status: "none" } : { status: "ok", pct, days };
}

/** Last close on or before `date` (binary search, series sorted by date), else the first one after. */
function closeOn(series: readonly PricePoint[], date: Date): number | null {
  if (series.length === 0) return null;
  const t = date.getTime();
  let low = 0;
  let high = series.length - 1;
  if (series[0].date.getTime() > t) return series[0].close;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (series[mid].date.getTime() <= t) low = mid;
    else high = mid - 1;
  }
  return series[low].close;
}

export interface SimulatedIndex {
  /** The index's own return over the window: what a TWR of it would give. */
  cumulativePct: number;
  annualizedPct: number | null;
  /** What the portfolio's starting value and every flow since, put into the
   *  index on the same days, would be worth now. */
  valueCents: bigint;
}

/**
 * The index run with the portfolio's own money: the window's starting value
 * buys units on day one, each flow buys (or sells) units on its day, and the
 * units are valued at the last close. Null when the series does not reach
 * back to the window's start (a week's slack for weekends and holidays).
 */
export function simulateIndex(
  series: readonly PricePoint[],
  twr: TwrResult,
  flows: readonly ExternalFlow[],
  now: Date,
): SimulatedIndex | null {
  const sorted = [...series].filter((p) => p.close > 0).sort((a, b) => a.date.getTime() - b.date.getTime());
  if (sorted.length === 0 || sorted[0].date.getTime() > twr.since.getTime() + 7 * DAY_MS) return null;
  const startClose = closeOn(sorted, twr.since)!;
  const endClose = closeOn(sorted, now)!;
  let units = Number(twr.startValueCents) / startClose;
  for (const f of flowsAfterOpening(flows, twr.since)) units += Number(f.amountCents) / closeOn(sorted, f.date)!;
  const cumulativePct = (endClose / startClose - 1) * 100;
  return {
    cumulativePct,
    annualizedPct: annualize(cumulativePct, twr.days),
    valueCents: BigInt(Math.round(units * endClose)),
  };
}

export interface BenchmarkSeries {
  msciWorld: readonly PricePoint[];
  sp500: readonly PricePoint[];
  cac40: readonly PricePoint[];
}

export interface PortfolioReturns {
  twr: TwrResult | null;
  xirr: XirrResult;
  /** The money invested: the opening value plus the external flows since. Null without a window. */
  opening: OpeningBasis | null;
  /** The portfolio's value on the last day of the window. */
  endValueCents: bigint;
  /** The same window and the same flows, run through each index. */
  benchmarks: { msciWorld: SimulatedIndex | null; sp500: SimulatedIndex | null; cac40: SimulatedIndex | null } | null;
}

/** Everything above, for one portfolio. */
export function portfolioReturns(input: {
  snapshots: readonly BalanceSnapshot[];
  accountIds: ReadonlySet<string>;
  flows: readonly ExternalFlow[];
  valueCents: bigint;
  indices: BenchmarkSeries;
  now: Date;
}): PortfolioReturns {
  const values = dailyPortfolioValues(input.snapshots, input.accountIds, input.now);
  const twr = timeWeightedReturn(values, input.flows);
  const run = (series: readonly PricePoint[]) => (twr ? simulateIndex(series, twr, input.flows, input.now) : null);
  const opening = twr ? openingBasis(twr, input.flows) : null;
  return {
    twr,
    xirr: portfolioXirr(opening, input.flows, input.valueCents, input.now),
    opening,
    endValueCents: values.at(-1)?.valueCents ?? BigInt(0),
    benchmarks: twr
      ? { msciWorld: run(input.indices.msciWorld), sp500: run(input.indices.sp500), cac40: run(input.indices.cac40) }
      : null,
  };
}
