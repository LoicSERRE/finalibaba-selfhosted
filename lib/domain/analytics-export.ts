/**
 * The serialized (no BigInt) export payload for ExportAnalyticsButton. Kept
 * out of the computation because it needs allocation-category and account-type
 * labels already translated, which is an i18n concern the pure maths stays
 * free of.
 */
import type { AnalyticsResult } from "@/lib/domain/analytics-types";
import type { PortfolioReturns, SimulatedIndex } from "@/lib/domain/investment-returns";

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

export type BenchmarkExport = {
  investCAGR: number;
  msciWorld: number | null;
  sp500: number | null;
  cac40: number | null;
};

/** investReturns, in plain numbers (lib/domain/investment-returns.ts). */
export type SimulatedIndexExport = { cumulativePct: number; annualizedPct: number | null; valueCents: number };
export type InvestReturnsExport = {
  twr: { since: string; days: number; cumulativePct: number; annualizedPct: number | null } | null;
  xirr:
    | { status: "ok"; pct: number }
    | { status: "incomplete"; flowsCents: number; investedCents: number }
    | { status: "none" };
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
  benchmark: BenchmarkExport | null;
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
  typeLabels: Record<string, string>
): AnalyticsExportData {
  return {
    netWorth: Number(result.netWorth),
    netWorthBeforeTax: Number(result.netWorthBeforeTax),
    financialNetWorth: result.hasVehicles ? Number(result.financialNetWorth) : null,
    grossAssets: Number(result.grossAssets),
    totalLiabilities: Number(result.totalLiabilities),
    totalLatentTax: Number(result.totalLatentTax),
    unsettledTaxDue: Number(result.unsettledTaxDue),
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
    benchmark:
      result.investCAGR !== null && result.benchmarkCAGRs !== null
        ? {
            investCAGR: result.investCAGR,
            msciWorld: result.benchmarkCAGRs.msciWorld,
            sp500: result.benchmarkCAGRs.sp500,
            cac40: result.benchmarkCAGRs.cac40,
          }
        : null,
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

function exportReturns(r: PortfolioReturns): InvestReturnsExport {
  const x = r.xirr;
  return {
    twr: r.twr && { since: r.twr.since.toISOString(), days: r.twr.days, cumulativePct: r.twr.cumulativePct, annualizedPct: r.twr.annualizedPct },
    xirr: x.status === "incomplete" ? { status: x.status, flowsCents: Number(x.flowsCents), investedCents: Number(x.investedCents) } : x,
    endValueCents: Number(r.endValueCents),
    benchmarks: r.benchmarks && {
      msciWorld: exportIndex(r.benchmarks.msciWorld),
      sp500: exportIndex(r.benchmarks.sp500),
      cac40: exportIndex(r.benchmarks.cac40),
    },
  };
}
