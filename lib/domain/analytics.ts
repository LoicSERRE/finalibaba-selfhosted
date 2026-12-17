/**
 * Analytics aggregation. The single pass over every account that produces the
 * whole /analytics page.
 *
 * Split into siblings at v2.10.2, after four release audits in a row flagged
 * this file for size (1148 lines): the static market data lives in
 * analytics-market.ts, the input/result shapes in analytics-types.ts, and the
 * export payload in analytics-export.ts. Nothing moved between them but text -
 * the aggregation below is unchanged, and both are re-exported here so the
 * fifteen call sites keep importing from one module.
 */
import { getAccountTaxRate } from "@/lib/domain/tax";
import { depreciatedValueCents } from "@/lib/domain/depreciation";
import { calcCurrentCapital, hasLoanParams, historyLiabilityCents, isBankReportedLoan } from "@/lib/domain/loan";
import { ALLOCATION_CATEGORY_COLORS as CATEGORY_COLORS } from "@/lib/utils/palette";
import { mergedKeys, shareTotals, sharesOn, type CompanyShare } from "@/lib/domain/company";
import {
  computeSavingsInterestProjection,
  computeGoalRows,
  computeDebtAccounts,
  analyseHoldings,
  analyseFiatAccount,
  type PendingDividendRow,
} from "@/lib/domain/analytics-sections";
import type {
  AnalyticsInput,
  AnalyticsResult,
  AnalyticsSale,
  AllocationSliceResult,
  AssetRow,
  DividendCalendarRow,
  InvestPerfRow,
  MonthlyHistoryPoint,
  PerformanceRow,
  TopAssetRow,
  YearChange,
} from "@/lib/domain/analytics-types";
import { computeTaxDue } from "@/lib/domain/tax-due";
import { portfolioReturns, type PortfolioReturns } from "@/lib/domain/investment-returns";

export * from "@/lib/domain/analytics-market";
export * from "@/lib/domain/analytics-types";
export * from "@/lib/domain/analytics-export";

// ── computeAnalytics ─────────────────────────────────────────────────────────
//
// One pass over the accounts, then a series of pure derivations from what that
// pass accumulated. Split at v2.11 from a single CCN-44 function into the
// steps below; __tests__/money-characterization.test.ts pins the whole result
// to the cent, with and without market data, and did not move.

type InvestPerfRowInternal = Omit<InvestPerfRow, "returnPct" | "gainNet" | "cagr" | "realizedGain" | "soldCostBasis">;
type Account = AnalyticsInput["accounts"][number];

/** Everything the per-account pass accumulates. */
type AccountTotals = {
  grossAssets: bigint;
  totalLiabilities: bigint;
  /** Owed on loans whose money still sits on the user's accounts. */
  borrowedFundsHeld: bigint;
  hasFundsHeldLoan: boolean;
  /** Current and savings accounts: what pays the bills (the runway, v2.24). */
  liquidCents: bigint;
  /** Cars' value net of their own liability, unclamped (v2.24): what the
   *  financial net worth leaves out. A car worth less than its loan lowers
   *  net worth, so leaving it out raises the financial figure: the loan goes
   *  with the car it paid for. */
  vehicleNetCents: bigint;
  hasVehicles: boolean;
  totalLatentTax: bigint;
  // Gain-weighted blended effective tax rate across every account with a real
  // unrealized gain, for the projection chart's tax-aware mode (see
  // lib/domain/projection.ts): Σ(taxRate * gainCents) over Σ(gainCents).
  // EXEMPT/DEFERRED accounts contribute rate 0, pulling the blend down for a
  // mostly tax-advantaged portfolio, exactly as totalLatentTax itself does.
  weightedTaxRateSum: number;
  totalPositiveGainCents: bigint;
  annualDividendsCents: bigint;    // gross
  annualDividendsNetCents: bigint; // net after tax
  annualInterestCents: bigint;     // already net (French regulated savings are income-tax-exempt)
  // Interest-bearing accounts with no rate set. A null rate contributes
  // nothing, which is correct - but indistinguishable on screen from an
  // account that genuinely pays none, and this estimate is consumed by the
  // markdown export where nobody would ever see the shortfall. Counting it
  // lets the consumer say "this figure covers 2 of your 4 savings accounts".
  accountsMissingInterestRate: number;
  // Balance-weighted average rate across SAVINGS accounts with a known rate:
  // a plain average would treat a 50€ Livret Jeune at 2.5% as equally
  // significant as a 15,000€ Livret A at 1.5%. Accounts with no rate are left
  // out of both sums rather than assumed to earn 0.
  weightedSavingsRateSum: number; // Σ(rate * balanceCents)
  savingsBalanceWithRateCents: bigint;
  allocation: Record<string, bigint>;
  assetRows: AssetRow[];
  investPerfRowsInternal: InvestPerfRowInternal[];
  dividendRowsData: PendingDividendRow[];
};

function emptyTotals(): AccountTotals {
  return {
    grossAssets: BigInt(0),
    totalLiabilities: BigInt(0),
    borrowedFundsHeld: BigInt(0),
    hasFundsHeldLoan: false,
    liquidCents: BigInt(0),
    vehicleNetCents: BigInt(0),
    hasVehicles: false,
    totalLatentTax: BigInt(0),
    weightedTaxRateSum: 0,
    totalPositiveGainCents: BigInt(0),
    annualDividendsCents: BigInt(0),
    annualDividendsNetCents: BigInt(0),
    annualInterestCents: BigInt(0),
    accountsMissingInterestRate: 0,
    weightedSavingsRateSum: 0,
    savingsBalanceWithRateCents: BigInt(0),
    allocation: {
      cash: BigInt(0),
      savings: BigInt(0),
      investments: BigInt(0),
      crypto: BigInt(0),
      realEstate: BigInt(0),
      auto: BigInt(0),
      employeeSavings: BigInt(0),
    },
    assetRows: [],
    investPerfRowsInternal: [],
    dividendRowsData: [],
  };
}

/** An account's value, and its cost basis/gain/tax when those are known. */
type AccountValuation = {
  value: bigint;
  basis: { costBasis: bigint; gain: bigint; tax: bigint } | null;
};

/** Real estate and cars: a manual value (a car's net of its yearly depreciation), with equity counted in allocation. */
function addManualAsset(t: AccountTotals, account: Account, now: Date): AccountValuation {
  const value = depreciatedValueCents(account, now);
  const liability = account.liabilityCents ?? BigInt(0);
  t.totalLiabilities += liability;
  const equity = value - liability > BigInt(0) ? value - liability : BigInt(0);
  t.allocation[account.type === "AUTOMOBILE" ? "auto" : "realEstate"] += equity;
  if (account.type === "AUTOMOBILE") {
    t.vehicleNetCents += value - liability;
    t.hasVehicles = true;
  }
  t.grossAssets += value;
  return { value, basis: null };
}

/** Latent tax on a gain, accumulated into the blended-rate sums. */
function addLatentTax(t: AccountTotals, gain: bigint, taxRate: number): bigint {
  const tax = gain > BigInt(0) ? BigInt(Math.round(Number(gain) * taxRate)) : BigInt(0);
  t.totalLatentTax += tax;
  if (gain > BigInt(0)) {
    t.weightedTaxRateSum += taxRate * Number(gain);
    t.totalPositiveGainCents += gain;
  }
  return tax;
}

function addInvestmentAccount(t: AccountTotals, account: Account, yfData: AnalyticsInput["yfData"]): AccountValuation {
  const taxRate = getAccountTaxRate(account);
  const contrib = analyseHoldings(account, taxRate, yfData);
  t.annualDividendsCents += contrib.dividendsGrossCents;
  t.annualDividendsNetCents += contrib.dividendsNetCents;
  t.dividendRowsData.push(...contrib.dividendRows);

  const tax = contrib.hasBasis && taxRate !== null ? addLatentTax(t, contrib.gain, taxRate) : BigInt(0);
  if (contrib.hasBasis && account.type === "INVESTMENT") {
    t.investPerfRowsInternal.push({
      id: account.id,
      name: account.name,
      institution: account.institution?.name ?? "",
      subtype: account.investmentSubtype ?? null,
      value: contrib.value,
      costBasis: contrib.costBasis,
      gain: contrib.gain,
      tax,
      investmentStartDate: account.investmentStartDate ?? null,
    });
  }
  t.allocation[account.type === "CRYPTO" ? "crypto" : "investments"] += contrib.value;
  t.grossAssets += contrib.value;
  return {
    value: contrib.value,
    basis: contrib.hasBasis ? { costBasis: contrib.costBasis, gain: contrib.gain, tax } : null,
  };
}

/**
 * The runway on the user's own money: savings once the loans whose money
 * still sits there are repaid, never below zero. Only with such a loan and
 * declared expenses - otherwise there is nothing to tell apart.
 */
function ownFundsRunway(
  savings: bigint,
  t: AccountTotals,
  monthlyExpensesCents: bigint
): Pick<AnalyticsResult, "ownFundsRunwayMonths" | "borrowedFundsHeldCents"> {
  if (!t.hasFundsHeldLoan || monthlyExpensesCents <= BigInt(0)) {
    return { ownFundsRunwayMonths: null, borrowedFundsHeldCents: t.borrowedFundsHeld };
  }
  const own = savings > t.borrowedFundsHeld ? savings - t.borrowedFundsHeld : BigInt(0);
  return { ownFundsRunwayMonths: Number(own) / Number(monthlyExpensesCents), borrowedFundsHeldCents: t.borrowedFundsHeld };
}

/** A loan is a pure liability: it reduces net worth and has no asset row. */
function loanOutstanding(account: Account, now: Date): bigint {
  // The bank's own figure when the bank reports it (isBankReportedLoan).
  if (!hasLoanParams(account) || isBankReportedLoan(account)) return account.liabilityCents ?? BigInt(0);
  return calcCurrentCapital(
    {
      loanAmountCents: account.loanAmountCents,
      loanTaeg: account.loanTaeg,
      loanDurationMonths: account.loanDurationMonths,
      loanDeferralMonths: account.loanDeferralMonths ?? 0,
      loanStartDate: account.loanStartDate,
    },
    now
  );
}

function addFiatAccount(t: AccountTotals, account: Account): AccountValuation {
  const fiat = analyseFiatAccount(account);
  t.allocation[fiat.bucket] += fiat.value;
  t.annualInterestCents += fiat.annualInterestCents;
  t.weightedSavingsRateSum += fiat.weightedRateSum;
  t.savingsBalanceWithRateCents += fiat.balanceWithRateCents;
  if (fiat.missingRate) t.accountsMissingInterestRate += 1;
  // Meal vouchers only buy food: they are not money the runway can spend.
  if (account.type !== "MEAL_VOUCHER") t.liquidCents += fiat.value;
  t.grossAssets += fiat.value;
  return { value: fiat.value, basis: null };
}

/** A company savings plan (PEE, PERCO): its balance, invested, in its own bucket. */
function addEmployeeSavings(t: AccountTotals, account: Account): AccountValuation {
  const value = account.history[0]?.balanceCents ?? BigInt(0);
  t.allocation["employeeSavings"] += value;
  t.grossAssets += value;
  return { value, basis: null };
}

function valueAccount(t: AccountTotals, account: Account, yfData: AnalyticsInput["yfData"], now: Date): AccountValuation {
  if (account.type === "REAL_ESTATE" || account.type === "AUTOMOBILE") return addManualAsset(t, account, now);
  if (account.type === "EMPLOYEE_SAVINGS") return addEmployeeSavings(t, account);
  if (account.type === "INVESTMENT" || account.type === "CRYPTO") return addInvestmentAccount(t, account, yfData);
  return addFiatAccount(t, account);
}

/** The single pass: each account is visited once and feeds every total. */
function aggregateAccounts(accounts: Account[], yfData: AnalyticsInput["yfData"], now: Date): AccountTotals {
  const t = emptyTotals();
  for (const account of accounts) {
    if (account.type === "LOAN") {
      const owed = loanOutstanding(account, now);
      t.totalLiabilities += owed;
      if (account.loanFundsOnAccounts) {
        t.borrowedFundsHeld += owed;
        t.hasFundsHeldLoan = true;
      }
      continue;
    }
    const { value, basis } = valueAccount(t, account, yfData, now);
    t.assetRows.push({
      id: account.id,
      name: account.name,
      institution: account.institution?.name ?? "",
      type: account.type,
      subtype: account.investmentSubtype ?? null,
      value,
      costBasis: basis ? basis.costBasis : null,
      gain: basis ? basis.gain : null,
      tax: basis ? basis.tax : null,
    });
  }
  return t;
}

const YEAR_MS = 365.25 * 86_400_000;

/** A cumulative return spread over `years`, as a percentage a year. */
function annualPct(cumulativePct: number, years: number): number {
  return (Math.pow(1 + cumulativePct / 100, 1 / years) - 1) * 100;
}

/** Math.round(part / whole * 100), or the fallback when there is no whole. */
function roundedPct(part: bigint, whole: bigint, fallback: number): number {
  return whole > BigInt(0) ? Math.round((Number(part) / Number(whole)) * 100) : fallback;
}

function sumBy(rows: InvestPerfRowInternal[], pick: (r: InvestPerfRowInternal) => bigint): bigint {
  return rows.reduce((s, r) => s + pick(r), BigInt(0));
}

/** What an account's recorded sales locked in. */
type Realized = { gain: bigint; soldCostBasis: bigint };
const NOTHING_SOLD: Realized = { gain: BigInt(0), soldCostBasis: BigInt(0) };

/** Realised gain and sold cost basis per account, all years. */
function realizedByAccount(sales: readonly AnalyticsSale[]): Map<string, Realized> {
  const byAccount = new Map<string, Realized>();
  for (const sale of sales) {
    const r = byAccount.get(sale.accountId) ?? NOTHING_SOLD;
    byAccount.set(sale.accountId, {
      gain: r.gain + sale.proceedsCents - sale.costBasisCents,
      soldCostBasis: r.soldCostBasis + sale.costBasisCents,
    });
  }
  return byAccount;
}

/** Realised gain of the sales dated in `year` (UTC calendar year). */
function realizedGainOfYear(sales: readonly AnalyticsSale[], accountIds: ReadonlySet<string>, year: number): bigint {
  return sales.reduce(
    (sum, s) => (accountIds.has(s.accountId) && s.date.getUTCFullYear() === year ? sum + s.proceedsCents - s.costBasisCents : sum),
    BigInt(0),
  );
}

/**
 * Per-row return%, net gain and annual rate, computed once rather than in
 * JSX. The return is measured against everything the account ever bought,
 * held or sold, so a sale neither inflates nor erases it; the annual rate
 * spreads that same return over the years since the account's start date.
 */
function withReturns(row: InvestPerfRowInternal, nowMs: number, realized: Realized): InvestPerfRow {
  const boughtCost = row.costBasis + realized.soldCostBasis;
  const returnPct = Number(boughtCost) > 0 ? (Number(row.gain + realized.gain) / Number(boughtCost)) * 100 : 0;
  let cagr: number | null = null;
  if (row.investmentStartDate && Number(boughtCost) > 0) {
    const years = (nowMs - row.investmentStartDate.getTime()) / YEAR_MS;
    if (years >= 1 / 12) cagr = annualPct(returnPct, years);
  }
  return { ...row, realizedGain: realized.gain, soldCostBasis: realized.soldCostBasis, returnPct, gainNet: row.gain - row.tax, cagr };
}

/**
 * Investment performance (CTO / PEA): totals, overall CAGR, per-row figures.
 * The money invested is the net amount put in - cost basis held minus every
 * realised gain - so a gain sold in one account and reinvested in another
 * counts once, as a gain, and never as a new contribution.
 */
function computeInvestmentPerformance(rows: InvestPerfRowInternal[], nowMs: number, sales: readonly AnalyticsSale[]) {
  const realized = realizedByAccount(sales);
  const investTotalCostBasis = sumBy(rows, (r) => r.costBasis);
  const investTotalValue = sumBy(rows, (r) => r.value);
  const investTotalGain = sumBy(rows, (r) => r.gain);
  const investTotalTax = sumBy(rows, (r) => r.tax);
  const investTotalRealizedGain = rows.reduce((sum, r) => sum + (realized.get(r.id) ?? NOTHING_SOLD).gain, BigInt(0));
  const investTotalInvested = investTotalCostBasis - investTotalRealizedGain;
  const investReturnPct = investTotalInvested > BigInt(0)
    ? (Number(investTotalGain + investTotalRealizedGain) / Number(investTotalInvested)) * 100
    : 0;
  const rowIds = new Set(rows.map((r) => r.id));
  return {
    investTotalCostBasis,
    investTotalInvested,
    investTotalValue,
    investTotalGain,
    investTotalRealizedGain,
    investRealizedGainThisYear: realizedGainOfYear(sales, rowIds, new Date(nowMs).getUTCFullYear()),
    investRealizedYear: new Date(nowMs).getUTCFullYear(),
    investTotalTax,
    // What the gross gain leaves once the latent tax is paid. The tax a sale
    // already made due is not latent, it is a debt (taxDue, lot 3).
    investTotalGainNet: investTotalGain + investTotalRealizedGain - investTotalTax,
    investReturnPct,
    investAllHaveDates: rows.length > 0 && rows.every((r) => r.investmentStartDate !== null),
    investPerfRows: rows.map((row) => withReturns(row, nowMs, realized.get(row.id) ?? NOTHING_SOLD)),
  };
}

const isPortfolioAccount = (type: string) => type === "INVESTMENT" || type === "CRYPTO";

/**
 * TWR, XIRR and the indices run with the same flows, for the portfolio made
 * of every INVESTMENT and CRYPTO account: a broker's cash account pays for
 * both, and its ledger cannot tell which one a purchase went to.
 */
function computePortfolioReturns(input: AnalyticsInput, assetRows: readonly AssetRow[]): PortfolioReturns {
  const rows = assetRows.filter((r) => isPortfolioAccount(r.type));
  const accountIds = new Set(rows.map((r) => r.id));
  const realized = (input.sales ?? [])
    .filter((s) => accountIds.has(s.accountId))
    .reduce((sum, s) => sum + s.proceedsCents - s.costBasisCents, BigInt(0));
  // Net money invested, as investTotalInvested, over the whole portfolio -
  // unknown as soon as one account has a position without a cost basis.
  const costBasis = rows.every((r) => r.costBasis !== null) ? rows.reduce((sum, r) => sum + r.costBasis!, BigInt(0)) : null;
  return portfolioReturns({
    snapshots: input.allBalances,
    accountIds,
    flows: input.investmentFlows ?? [],
    valueCents: rows.reduce((sum, r) => sum + r.value, BigInt(0)),
    investedCents: costBasis === null ? null : costBasis - realized,
    indices: { msciWorld: input.msciWorldHistory, sp500: input.sp500History, cac40: input.cac40History },
    now: input.now,
  });
}

/** The indices' annual rates over the TWR's window, when that window is a year or more. */
function benchmarkAnnualRates(returns: PortfolioReturns): AnalyticsResult["benchmarkCAGRs"] {
  if (returns.twr?.annualizedPct == null || returns.benchmarks === null) return null;
  const rate = (s: { annualizedPct: number | null } | null) => s?.annualizedPct ?? null;
  return { msciWorld: rate(returns.benchmarks.msciWorld), sp500: rate(returns.benchmarks.sp500), cac40: rate(returns.benchmarks.cac40) };
}

/**
 * Real tracked income (IncomeEvent, year to date) - what the "Passive income"
 * card displays. Distinct from the dividend/interest ESTIMATE, which the
 * dividend calendar still needs.
 */
function computeRealYtdIncome(events: AnalyticsInput["incomeEventsYtd"]) {
  const net = (type: string) =>
    events
      .filter((e) => e.type === type)
      .reduce((sum, e) => sum + (e.amountCents - (e.taxWithheldCents ?? BigInt(0))), BigInt(0));
  const realYtdDividendsNetCents = net("DIVIDEND");
  const realYtdInterestNetCents = net("INTEREST");
  return {
    realYtdDividendsNetCents,
    realYtdInterestNetCents,
    realYtdPassiveNetCents: realYtdDividendsNetCents + realYtdInterestNetCents,
  };
}

/** Known ex-dividend dates first, soonest first; unknown ones last. */
function byExDividendDate(a: { exDividendDate: Date | null }, b: { exDividendDate: Date | null }): number {
  if (!a.exDividendDate && !b.exDividendDate) return 0;
  if (!a.exDividendDate) return 1;
  if (!b.exDividendDate) return -1;
  return a.exDividendDate.getTime() - b.exDividendDate.getTime();
}

function buildDividendCalendar(
  rows: PendingDividendRow[],
  yfData: AnalyticsInput["yfData"],
  nowMs: number
): DividendCalendarRow[] {
  return rows
    .map((r) => ({ ...r, ...(yfData[r.symbol] ?? { exDividendDate: null, annualYield: null, annualRatePerShare: null }) }))
    .sort(byExDividendDate)
    .map((r) => {
      const daysLeft = r.exDividendDate ? Math.ceil((r.exDividendDate.getTime() - nowMs) / 86_400_000) : null;
      const isPast = daysLeft !== null && daysLeft < 0;
      const isSoon = daysLeft !== null && daysLeft >= 0 && daysLeft <= 30;
      return { ...r, daysLeft, isPast, isSoon };
    });
}

/**
 * Month-end net worth, carrying each account's last known balance forward
 * through months where it has no row. Liabilities count only once their
 * account has appeared. A loan its bank reports already counts through its
 * own (negative) balance rows, so its liabilityCents is not subtracted again
 * - the dashboard's series does the same (lib/domain/dashboard.ts).
 */
function computeMonthlyHistory(
  accounts: Account[],
  allBalances: AnalyticsInput["allBalances"],
  intlLocale: string
): MonthlyHistoryPoint[] {
  const liabMap = new Map<string, bigint>();
  for (const a of accounts) liabMap.set(a.id, historyLiabilityCents(a));

  const monthMap = new Map<string, Map<string, bigint>>();
  for (const b of allBalances) {
    const month = b.recordedAt.toISOString().slice(0, 7);
    if (!monthMap.has(month)) monthMap.set(month, new Map());
    monthMap.get(month)!.set(b.accountId, b.balanceCents);
  }
  const running = new Map<string, bigint>();
  // NOSONAR (typescript:S2871) - "YYYY-MM" keys (ISO 8601, from
  // toISOString().slice(0,7) above): lexicographic order already equals
  // chronological order by design, localeCompare adds nothing here.
  return [...monthMap.keys()].sort().map((month) => { // NOSONAR
    for (const [id, v] of monthMap.get(month)!) running.set(id, v);
    let gross = BigInt(0);
    for (const v of running.values()) gross += v;
    let liab = BigInt(0);
    for (const [id, v] of liabMap) { if (running.has(id)) liab += v; }
    const [y, m] = month.split("-");
    return {
      month,
      date: new Intl.DateTimeFormat(intlLocale, { month: "short", year: "2-digit" }).format(new Date(+y, +m - 1, 1)),
      netWorth: Number(gross - liab),
    };
  });
}

/**
 * Month-end history with the company shares added, each carried forward to
 * the month's last known point. A month only a company reported gets a row.
 */
function withCompanyShares(
  monthly: MonthlyHistoryPoint[],
  shares: readonly CompanyShare[],
  intlLocale: string,
): MonthlyHistoryPoint[] {
  if (shares.length === 0) return monthly;
  const toMonth = (isoDate: string) => isoDate.slice(0, 7);
  const months = mergedKeys(monthly.map((p) => p.month), shares, toMonth);
  const shareValues = sharesOn(months, shares, toMonth);
  let own = -1;
  return months.map((month, k) => {
    while (own + 1 < monthly.length && monthly[own + 1].month <= month) own++;
    const [y, m] = month.split("-");
    return {
      month,
      date: new Intl.DateTimeFormat(intlLocale, { month: "short", year: "2-digit" }).format(new Date(+y, +m - 1, 1)),
      netWorth: (own >= 0 ? monthly[own].netWorth : 0) + shareValues[k].net,
    };
  });
}

/** Net worth since the start of `now`'s year, from the month-end history alone. */
function computeYearChange(monthlyHistory: MonthlyHistoryPoint[], now: Date): YearChange | null {
  const january = `${now.getUTCFullYear()}-01`;
  const before = monthlyHistory.filter((p) => p.month < january).at(-1);
  const start = before ?? monthlyHistory.find((p) => p.month >= january);
  const end = monthlyHistory.at(-1);
  if (!start || !end || start === end) return null;
  return { startMonth: start.month, startCents: start.netWorth, endCents: end.netWorth };
}

/** The last six months, each with its change against the month before. */
function computePerformanceRows(monthlyHistory: MonthlyHistoryPoint[]): PerformanceRow[] {
  const last6Months = monthlyHistory.slice(-6);
  return last6Months.map((row, i) => {
    const prev = i > 0 ? last6Months[i - 1].netWorth : null;
    const delta = prev !== null ? row.netWorth - prev : null;
    const deltaPct = prev && prev !== 0 ? (delta! / Math.abs(prev)) * 100 : null;
    return { ...row, delta, deltaPct };
  });
}

function monthOnMonthDelta(monthlyHistory: MonthlyHistoryPoint[]): number | null {
  return monthlyHistory.length >= 2
    ? monthlyHistory.at(-1)!.netWorth - monthlyHistory.at(-2)!.netWorth
    : null;
}

/**
 * Declared monthly savings take priority over the month-on-month delta,
 * which inter-account transfers, market moves and first-sync imports distort.
 */
function computeSavingsRate(settings: AnalyticsInput["settings"], momDelta: number | null): number | null {
  if (settings.salaryNetCents <= BigInt(0)) return null;
  if (settings.monthlySavedCents > BigInt(0)) {
    return (Number(settings.monthlySavedCents) / Number(settings.salaryNetCents)) * 100;
  }
  return momDelta !== null ? (momDelta / Number(settings.salaryNetCents)) * 100 : null;
}

function buildTopAssets(assetRows: AssetRow[], grossAssets: bigint): TopAssetRow[] {
  return [...assetRows]
    .sort((a, b) => Number(b.value - a.value))
    .slice(0, 10)
    .map((asset) => ({ ...asset, pct: roundedPct(asset.value, grossAssets, 0) }));
}

function buildAllocationSlices(allocation: Record<string, bigint>): AllocationSliceResult[] {
  return Object.entries(allocation)
    .filter(([, v]) => v > BigInt(0))
    .map(([key, value]) => ({
      key,
      value: Number(value),
      color: CATEGORY_COLORS[key] ?? "#6b7280",
    }))
    .sort((a, b) => b.value - a.value);
}

export function computeAnalytics(input: AnalyticsInput): AnalyticsResult {
  const { accounts, allBalances, settings, goals, yfData, incomeEventsYtd, intlLocale, now, companyShares = [] } = input;
  const nowMs = now.getTime();

  const t = aggregateAccounts(accounts, yfData, now);
  const { totalLatentTax, allocation, assetRows } = t;
  // Company shares, the same way computeDashboard adds them: an asset in its
  // own bucket when positive, a liability when the company owes more.
  const shares = shareTotals(companyShares);
  const grossAssets = t.grossAssets + shares.assetsCents;
  const totalLiabilities = t.totalLiabilities + shares.liabilitiesCents;
  allocation["companies"] = (allocation["companies"] ?? BigInt(0)) + shares.assetsCents;

  const perf = computeInvestmentPerformance(t.investPerfRowsInternal, nowMs, input.sales ?? []);
  const returns = computePortfolioReturns(input, assetRows);

  // "Net worth" means AFTER latent tax, here as in lib/domain/dashboard.ts.
  // These two files used to disagree - this one called the pre-tax figure
  // `netWorth` - and the disagreement was not academic: the KPI card knew to
  // display the after-tax one, but the goals on the same page were fed this
  // variable, so a goal could read 100% complete against a number the card
  // directly above it said you did not have.
  //
  // Since v2.24 "after tax" also takes off the tax owed on gains already
  // realised: selling at a gain moves the tax from latent to due, it does not
  // make it disappear (lib/domain/tax-due.ts).
  const taxDue = computeTaxDue(input.sales ?? [], accounts, {
    country: input.taxContext?.country ?? null,
    paidYears: input.taxContext?.paidYears ?? new Set(),
    now,
  });
  const netWorthBeforeTax = grossAssets - totalLiabilities;
  const netWorth = netWorthBeforeTax - totalLatentTax - taxDue.unsettledCents;
  // v2.24: what is saved or invested, not what is driven.
  const financialNetWorth = netWorth - t.vehicleNetCents;

  // Allocation metrics: "garantis" (cash + savings) against "risqués".
  const garantis = allocation["cash"] + allocation["savings"];
  // A company savings plan is invested in funds and locked for years:
  // never guaranteed (v2.24).
  const risques = allocation["investments"] + allocation["crypto"] + allocation["employeeSavings"];

  // Passive income ESTIMATE, net after tax. Dividends: net of flat tax /
  // social levies by account type. Savings interest: already net.
  const annualPassiveCents = t.annualDividendsNetCents + t.annualInterestCents;

  const hasExpenses = settings.monthlyExpensesCents > BigInt(0);
  // Year-end savings interest projection (méthode des quinzaines).
  const { estimatedYearEndSavingsInterestCents, estimatedYearEndInterestHistory } =
    computeSavingsInterestProjection(accounts, allBalances, now, intlLocale);

  const monthlyHistory = withCompanyShares(computeMonthlyHistory(accounts, allBalances, intlLocale), companyShares, intlLocale);
  const momDelta = monthOnMonthDelta(monthlyHistory);
  const allocationSlices = buildAllocationSlices(allocation);

  return {
    // Not grossAssets > 0 - a LOAN-only portfolio has real data (a mortgage,
    // real payments) but zero gross assets by design. Gating on grossAssets
    // showed the empty state to a user who had already added an account.
    hasData: accounts.length > 0 || companyShares.length > 0,
    netWorth,
    netWorthBeforeTax,
    financialNetWorth,
    hasVehicles: t.hasVehicles,
    grossAssets,
    totalLiabilities,
    totalLatentTax,
    unsettledTaxDue: taxDue.unsettledCents,
    taxYears: taxDue.years,
    investedPct: roundedPct(allocation["investments"] + allocation["crypto"] + allocation["employeeSavings"], grossAssets, 0),
    hasTaxData: totalLatentTax > BigInt(0) || taxDue.unsettledCents > BigInt(0),
    effectiveTaxRate: t.totalPositiveGainCents > BigInt(0) ? t.weightedTaxRateSum / Number(t.totalPositiveGainCents) : 0,
    momDelta,
    hasSalary: settings.salaryNetCents > BigInt(0),
    hasDeclaredSavings: settings.monthlySavedCents > BigInt(0),
    savingsRate: computeSavingsRate(settings, momDelta),
    salaryNetCents: settings.salaryNetCents,
    monthlySavedCents: settings.monthlySavedCents,
    hasExpenses,
    // Runway = total savings / monthly expenses.
    // Current accounts count since v2.24: the money on them pays the bills
    // just as much as a savings account does.
    runwayMonths: hasExpenses ? Number(t.liquidCents) / Number(settings.monthlyExpensesCents) : null,
    ...ownFundsRunway(t.liquidCents, t, settings.monthlyExpensesCents),
    liquidCents: t.liquidCents,
    monthlyExpensesCents: settings.monthlyExpensesCents,
    savingsCents: allocation["savings"],
    goals: computeGoalRows(goals, assetRows, accounts, netWorth, financialNetWorth),
    ...computeRealYtdIncome(incomeEventsYtd),
    annualDividendsCents: t.annualDividendsCents,
    annualDividendsNetCents: t.annualDividendsNetCents,
    annualInterestCents: t.annualInterestCents,
    accountsMissingInterestRate: t.accountsMissingInterestRate,
    // null (not 0) when no SAVINGS account has a known rate, so a display can
    // say "no data" instead of a misleading 0%.
    weightedSavingsRatePct: t.savingsBalanceWithRateCents > BigInt(0)
      ? t.weightedSavingsRateSum / Number(t.savingsBalanceWithRateCents)
      : null,
    estimatedYearEndSavingsInterestCents,
    estimatedYearEndInterestHistory,
    annualPassiveCents,
    monthlyPassiveCents: Number(annualPassiveCents) / 12,
    dividendCalendar: buildDividendCalendar(t.dividendRowsData, yfData, nowMs),
    investPerfRows: perf.investPerfRows,
    investTotalCostBasis: perf.investTotalCostBasis,
    investTotalInvested: perf.investTotalInvested,
    investTotalValue: perf.investTotalValue,
    investTotalGain: perf.investTotalGain,
    investTotalRealizedGain: perf.investTotalRealizedGain,
    investRealizedGainThisYear: perf.investRealizedGainThisYear,
    investRealizedYear: perf.investRealizedYear,
    investTotalTax: perf.investTotalTax,
    investTotalGainNet: perf.investTotalGainNet,
    investReturnPct: perf.investReturnPct,
    // The annual figure every surface called "CAGR" is now the annualised
    // time-weighted return: none under a year of balance history.
    investCAGR: returns.twr?.annualizedPct ?? null,
    investAllHaveDates: perf.investAllHaveDates,
    taxRatePea: settings.taxRatePea,
    taxRateCto: settings.taxRateCto,
    benchmarkCAGRs: benchmarkAnnualRates(returns),
    investReturns: returns,
    garantis,
    risques,
    garantisPct: roundedPct(garantis, garantis + risques, 50),
    allocationSlices,
    totalAllocation: allocationSlices.reduce((s, d) => s + d.value, 0),
    performanceRows: computePerformanceRows(monthlyHistory),
    yearChange: computeYearChange(monthlyHistory, now),
    topAssets: buildTopAssets(assetRows, grossAssets),
    assetRows,
    // Asset-backed liabilities (real estate, auto) only - LOAN accounts have their own tab.
    debtAccounts: computeDebtAccounts(accounts, now),
    debtRatio: roundedPct(totalLiabilities, grossAssets, 0),
  };
}
