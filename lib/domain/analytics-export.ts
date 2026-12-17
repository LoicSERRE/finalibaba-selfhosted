/**
 * The serialized (no BigInt) export payload for ExportAnalyticsButton. Kept
 * out of the computation because it needs allocation-category and account-type
 * labels already translated, which is an i18n concern the pure maths stays
 * free of.
 */
import type { AnalyticsResult } from "@/lib/domain/analytics-types";
import type { OpeningBasis, PortfolioReturns, SimulatedIndex } from "@/lib/domain/investment-returns";
import { dueDayIso } from "@/lib/domain/tax-due";

// ── Serialized types (no BigInt) ──────────────────────────────────────────────

export type AllocationSliceExport = {
  name: string;
  valueCents: number;
  pct: number;
};

export type InvestPerfRowExport = {
  name: string;
  institution: string;
  subtype: string | null;
  valueCents: number;
  costBasisCents: number;
  gainCents: number;
  taxCents: number;
  returnPct: number;
  /** v2.25: gain locked in by this account's sales, all years and this calendar year. */
  realizedGainCents?: number;
  realizedGainThisYearCents?: number;
};

/** v2.25: a PEA's pay-ins against its ceiling (lib/domain/pea-deposits.ts). */
export type PeaDepositsExport = {
  name: string;
  depositedCents: number;
  remainingCents: number;
  ceilingCents: number;
  overCeiling: boolean;
  /** ISO, the first pay-in tracked; null when there is none. */
  since: string | null;
};

export type DividendRowExport = {
  name: string;
  symbol: string;
  country: string;
  subtype: string | null;
  valueCents: number;
  annualEstCents: number;
  annualNetCents: number;
  taxRate: number;
  divYield: number;
  exDividendDate: string | null; // ISO string
};

export type PerfRowExport = {
  date: string;
  netWorth: number;
  delta: number | null;
  deltaPct: number | null;
};

/** investReturns, in plain numbers (lib/domain/investment-returns.ts). */
export type SimulatedIndexExport = { cumulativePct: number; annualizedPct: number | null; valueCents: number };
export type InvestReturnsExport = {
  twr: { since: string; days: number; cumulativePct: number; annualizedPct: number | null } | null;
  xirr: { status: "ok"; pct: number; days: number } | { status: "none" };
  /** v2.25: the money invested, the window's opening value plus the external flows since. */
  opening?: { since: string; openingValueCents: number; netFlowsCents: number; investedCents: number } | null;
  endValueCents: number;
  benchmarks: { msciWorld: SimulatedIndexExport | null; sp500: SimulatedIndexExport | null; cac40: SimulatedIndexExport | null } | null;
};

export type TopAssetRowExport = {
  name: string;
  institution: string;
  typeLabel: string;
  subtype: string | null;
  valueCents: number;
  gainCents: number | null;
  taxCents: number | null;
  pct: number;
};

export type DebtAccountRowExport = {
  name: string;
  institution: string;
  typeLabel: string;
  valueCents: number;
  liabilityCents: number;
  equityCents: number;
  ltv: number;
};

export type AnalyticsExportData = {
  netWorth: number;
  netWorthBeforeTax: number;
  /** v2.24: net worth after tax without the cars; null when there is none. */
  financialNetWorth: number | null;
  grossAssets: number;
  totalLiabilities: number;
  totalLatentTax: number;
  /** v2.24: tax owed on realised gains, not settled yet, already out of netWorth. */
  unsettledTaxDue: number;
  /** v2.25: ISO, when the earliest of that tax falls due. */
  taxDueBy?: string | null;
  /** v2.25: every PEA's pay-ins against the ceiling. */
  peaDeposits?: PeaDepositsExport[];
  investedPct: number;
  hasTaxData: boolean;
  savingsRate: number | null;
  salaryNetCents: number;
  monthlySavedCents: number;
  momDeltaCents: number | null;
  runwayMonths: number | null;
  ownFundsRunwayMonths: number | null;
  borrowedFundsHeldCents: number;
  /** v2.20: net worth since the start of the year, null without the history. */
  yearChange: { startMonth: string; startCents: number; endCents: number } | null;
  /** The year yearChange is about: `now`'s, so a start month before it means 1 January. */
  yearChangeYear: number;
  savingsCents: number;
  liquidCents: number;
  monthlyExpensesCents: number;
  goals: { name: string; targetCents: number; pct: number; remainingCents: number; financial?: boolean }[];
  allocationSlices: AllocationSliceExport[];
  investPerfRows: InvestPerfRowExport[];
  investTotalValueCents: number;
  investTotalCostBasisCents: number;
  /** Net money put in (cost basis held - realised gains), see AnalyticsResult. */
  investTotalInvestedCents: number;
  /** Latent gain only. */
  investTotalGainCents: number;
  investTotalRealizedGainCents: number;
  investRealizedGainThisYearCents: number;
  investRealizedYear: number;
  investTotalTaxCents: number;
  investReturnPct: number;
  investCAGR: number | null;
  dividendRows: DividendRowExport[];
  annualDividendsCents: number;
  annualDividendsNetCents: number;
  annualInterestCents: number;
  accountsMissingInterestRate: number;
  weightedSavingsRatePct: number | null;
  estimatedYearEndSavingsInterestCents: number;
  annualPassiveCents: number;
  monthlyPassiveCents: number;
  performanceRows: PerfRowExport[];
  // Real tracked income (IncomeEvent, year-to-date) - distinct from the
  // Yahoo-yield-model estimate above, see lib/analytics.ts.
  realYtdDividendsNetCents: number;
  realYtdInterestNetCents: number;
  realYtdPassiveNetCents: number;
  // Benchmark comparison (null when investCAGR itself is null)
  /** TWR, XIRR and the indices run with the same flows (v2.24). */
  investReturns: InvestReturnsExport;
  // Allocation radar
  garantisCents: number;
  risquesCents: number;
  garantisPct: number;
  // Top assets (top 10 by value)
  topAssets: TopAssetRowExport[];
  // Financing / debt analysis
  debtAccounts: DebtAccountRowExport[];
  debtRatio: number;
};


/**
 * Builds the serialized (no BigInt) export payload for ExportAnalyticsButton.
 * Kept separate from computeAnalytics because it needs allocation category
 * (and account type) labels already translated, which is a rendering/i18n
 * concern the pure computation above must stay free of.
 */
export function buildAnalyticsExport(
  result: AnalyticsResult,
  allocationLabels: Record<string, string>,
  typeLabels: Record<string, string>,
  peaDeposits?: readonly PeaDepositsExport[],
): AnalyticsExportData {
  return {
    netWorth: Number(result.netWorth),
    netWorthBeforeTax: Number(result.netWorthBeforeTax),
    financialNetWorth: result.hasVehicles ? Number(result.financialNetWorth) : null,
    grossAssets: Number(result.grossAssets),
    totalLiabilities: Number(result.totalLiabilities),
    totalLatentTax: Number(result.totalLatentTax),
    unsettledTaxDue: Number(result.unsettledTaxDue),
    taxDueBy: earliestDue(result),
    peaDeposits: peaDeposits ? [...peaDeposits] : [],
    investedPct: result.investedPct,
    hasTaxData: result.hasTaxData,
    savingsRate: result.savingsRate ?? null,
    salaryNetCents: Number(result.salaryNetCents),
    monthlySavedCents: Number(result.monthlySavedCents),
    momDeltaCents: result.momDelta ?? null,
    runwayMonths: result.runwayMonths ?? null,
    ownFundsRunwayMonths: result.ownFundsRunwayMonths ?? null,
    borrowedFundsHeldCents: Number(result.borrowedFundsHeldCents),
    yearChange: result.yearChange,
    yearChangeYear: result.investRealizedYear,
    savingsCents: Number(result.savingsCents),
    liquidCents: Number(result.liquidCents),
    monthlyExpensesCents: Number(result.monthlyExpensesCents),
    goals: result.goals.map((g) => ({
      name: g.name,
      targetCents: Number(g.targetCents),
      pct: g.pct,
      remainingCents: Number(g.remaining),
      financial: g.basis === "FINANCIAL",
    })),
    allocationSlices: result.allocationSlices.map((s) => ({
      name: allocationLabels[s.key] ?? s.key,
      valueCents: s.value,
      pct: result.totalAllocation > 0 ? Math.round((s.value / result.totalAllocation) * 100) : 0,
    })),
    investPerfRows: result.investPerfRows.map((r) => ({
      name: r.name,
      institution: r.institution,
      subtype: r.subtype,
      valueCents: Number(r.value),
      costBasisCents: Number(r.costBasis),
      gainCents: Number(r.gain),
      taxCents: Number(r.tax),
      returnPct: r.returnPct,
      realizedGainCents: Number(r.realizedGain),
      realizedGainThisYearCents: Number(r.realizedGainThisYear),
    })),
    investTotalValueCents: Number(result.investTotalValue),
    investTotalCostBasisCents: Number(result.investTotalCostBasis),
    investTotalInvestedCents: Number(result.investTotalInvested),
    investTotalGainCents: Number(result.investTotalGain),
    investTotalRealizedGainCents: Number(result.investTotalRealizedGain),
    investRealizedGainThisYearCents: Number(result.investRealizedGainThisYear),
    investRealizedYear: result.investRealizedYear,
    investTotalTaxCents: Number(result.investTotalTax),
    investReturnPct: result.investReturnPct,
    investCAGR: result.investCAGR ?? null,
    dividendRows: result.dividendCalendar.map((r) => ({
      name: r.name,
      symbol: r.symbol,
      country: r.country,
      subtype: r.subtype,
      valueCents: Number(r.valueCents),
      annualEstCents: Number(r.annualEstCents),
      annualNetCents: Number(r.annualNetCents),
      taxRate: r.taxRate,
      divYield: r.divYield,
      exDividendDate: r.exDividendDate ? r.exDividendDate.toISOString() : null,
    })),
    annualDividendsCents: Number(result.annualDividendsCents),
    annualDividendsNetCents: Number(result.annualDividendsNetCents),
    annualInterestCents: Number(result.annualInterestCents),
    accountsMissingInterestRate: result.accountsMissingInterestRate,
    weightedSavingsRatePct: result.weightedSavingsRatePct,
    estimatedYearEndSavingsInterestCents: Number(result.estimatedYearEndSavingsInterestCents),
    annualPassiveCents: Number(result.annualPassiveCents),
    monthlyPassiveCents: result.monthlyPassiveCents,
    performanceRows: result.performanceRows.map((r) => ({
      date: r.date,
      netWorth: r.netWorth,
      delta: r.delta ?? null,
      deltaPct: r.deltaPct ?? null,
    })),
    realYtdDividendsNetCents: Number(result.realYtdDividendsNetCents),
    realYtdInterestNetCents: Number(result.realYtdInterestNetCents),
    realYtdPassiveNetCents: Number(result.realYtdPassiveNetCents),
    investReturns: exportReturns(result.investReturns),
    garantisCents: Number(result.garantis),
    risquesCents: Number(result.risques),
    garantisPct: result.garantisPct,
    topAssets: result.topAssets.map((a) => ({
      name: a.name,
      institution: a.institution,
      typeLabel: typeLabels[a.type] ?? a.type,
      subtype: a.subtype,
      valueCents: Number(a.value),
      gainCents: a.gain !== null ? Number(a.gain) : null,
      taxCents: a.tax !== null ? Number(a.tax) : null,
      pct: a.pct,
    })),
    debtAccounts: result.debtAccounts.map((a) => ({
      name: a.name,
      institution: a.institution,
      typeLabel: typeLabels[a.type] ?? a.type,
      valueCents: Number(a.value),
      liabilityCents: Number(a.liability),
      equityCents: Number(a.equity),
      ltv: a.ltv,
    })),
    debtRatio: result.debtRatio,
  };
}

function exportIndex(index: SimulatedIndex | null): SimulatedIndexExport | null {
  return index && { cumulativePct: index.cumulativePct, annualizedPct: index.annualizedPct, valueCents: Number(index.valueCents) };
}

function exportOpening(o: OpeningBasis | null): InvestReturnsExport["opening"] {
  return o && {
    since: o.since.toISOString(),
    openingValueCents: Number(o.openingValueCents),
    netFlowsCents: Number(o.netFlowsCents),
    investedCents: Number(o.investedCents),
  };
}

/** The earliest unsettled due date with tax on it, as its day at noon UTC. */
function earliestDue(result: AnalyticsResult): string | null {
  const due = result.taxYears
    .filter((y) => !y.settled && y.taxCents > BigInt(0) && y.dueDate !== null)
    .map((y) => y.dueDate!.getTime());
  return due.length === 0 ? null : dueDayIso(new Date(Math.min(...due)));
}

function exportReturns(r: PortfolioReturns): InvestReturnsExport {
  return {
    twr: r.twr && { since: r.twr.since.toISOString(), days: r.twr.days, cumulativePct: r.twr.cumulativePct, annualizedPct: r.twr.annualizedPct },
    xirr: r.xirr,
    opening: exportOpening(r.opening),
    endValueCents: Number(r.endValueCents),
    benchmarks: r.benchmarks && {
      msciWorld: exportIndex(r.benchmarks.msciWorld),
      sp500: exportIndex(r.benchmarks.sp500),
      cac40: exportIndex(r.benchmarks.cac40),
    },
  };
}
