export const dynamic = "force-dynamic";

import { prisma } from "@/lib/db/prisma";
import { loadPeaDepositsExport } from "@/lib/services/pea-deposits";
import { getViewContext } from "@/lib/auth-context";
import { loadCompanyShares } from "@/lib/services/net-worth";
import { loadTaxContext } from "@/lib/services/tax-due";
import { loadDataAsOf } from "@/lib/services/data-as-of";
import { externalInvestmentFlows } from "@/lib/domain/investment-flows";
import { localeToIntl } from "@/lib/utils/format";
import { FR_PFU_TOTAL_RATE, FR_SOCIAL_LEVIES_RATE } from "@/lib/domain/tax-locale";
import { AnalyticsEmptyState } from "@/components/analytics/analytics-empty-state";
import {
  ExportAnalyticsButton,
} from "@/components/shared/export-analytics-button";
import { getTranslations, getLocale } from "next-intl/server";
import {
  computeAnalytics,
  buildAnalyticsExport,
  holdingMarketValue,
  ISIN_TO_YF_SYMBOL,
  BENCHMARK_SYMBOLS,
} from "@/lib/domain/analytics";
import { fetchYFDividends, fetchYFPriceHistory, resolveHoldingSectorWeights } from "@/lib/services/yahoo-finance";
import { aggregateSectorExposure } from "@/lib/domain/sector-exposure";
import { KpiCards } from "@/components/analytics/kpi-cards";
import { CashflowCards } from "@/components/analytics/cashflow-cards";
import { GoalAndPassiveIncome } from "@/components/analytics/goal-and-passive-income";
import { SavingsInterestEstimateSection } from "@/components/analytics/savings-interest-estimate-section";
import { DEFAULT_RETURN_REFERENCE, projectionReturnBasis } from "@/lib/domain/projection";
import { ProjectionChart } from "@/components/analytics/projection-chart";
import { DividendCalendarSection } from "@/components/analytics/dividend-calendar-section";
import { InvestmentPerformanceSection } from "@/components/analytics/investment-performance-section";
import { BenchmarkSection } from "@/components/analytics/benchmark-section";
import { AllocationRadarSection } from "@/components/analytics/allocation-radar-section";
import { DetailedAllocationSection } from "@/components/analytics/detailed-allocation-section";
import { MonthlyPerformanceSection } from "@/components/analytics/monthly-performance-section";
import { TopAssetsSection } from "@/components/analytics/top-assets-section";
import { FinancingSection } from "@/components/analytics/financing-section";
import { YearChangeCard } from "@/components/analytics/year-change-card";
import { loadPeriodLedger } from "@/lib/services/budget-period";

// Stand-in for a grantor who has never opened Settings, used only when reading
// someone else's portfolio (a guest's page view must not create rows in the
// grantor's account). Every money field is 0, which computeAnalytics already
// treats as "not declared" - the cards it feeds simply don't render, exactly as
// they wouldn't for the grantor themselves. The tax rates mirror
// UserSettings' own schema defaults; they're only ever displayed here, since
// v1.x moved real tax treatment onto each Account.
const UNCONFIGURED_SETTINGS = {
  salaryNetCents: BigInt(0),
  monthlyExpensesCents: BigInt(0),
  monthlySavedCents: BigInt(0),
  taxRatePea: FR_SOCIAL_LEVIES_RATE,
  taxRateCto: FR_PFU_TOTAL_RATE,
  taxRateCrypto: FR_PFU_TOTAL_RATE,
  projectionReferenceRate: DEFAULT_RETURN_REFERENCE.referenceRate,
  projectionReferenceYears: DEFAULT_RETURN_REFERENCE.referenceYears,
} as const;

export default async function AnalyticsPage() {
  const [t, ta, tAlloc, tIncome, locale] = await Promise.all([
    getTranslations("analytics"),
    getTranslations("accountTypes"),
    getTranslations("allocation"),
    getTranslations("income"),
    getLocale(),
  ]);
  const intlLocale = localeToIntl(locale);

  const currentYear = new Date().getUTCFullYear();
  const startOfYear = new Date(Date.UTC(currentYear, 0, 1));
  const startOfNextYear = new Date(Date.UTC(currentYear + 1, 0, 1));

  const { ownerId, accountIds, readOnly, companyId } = await getViewContext();

  const [accounts, allBalances, settings, goals, yfData, incomeEventsYtd, msciWorldHistory, sp500History, cac40History, yearTotals, sales, flowRows] = await Promise.all([
    prisma.account.findMany({
      where: { id: { in: accountIds } },
      include: {
        institution: true,
        holdings: true,
        history: { orderBy: [{ recordedAt: "desc" }, { id: "desc" }], take: 1 },
        // Only the savings estimate reads this, and only a handful of rows
        // per account ever exist (one per rate change).
        interestRateHistory: { select: { ratePct: true, until: true } },
      },
    }),
    prisma.historicalBalance.findMany({ where: { accountId: { in: accountIds } }, orderBy: { recordedAt: "asc" } }),
    // Read-only view of someone else's portfolio: never upsert their row.
    // A missing row degrades to zeros, which is already this page's own
    // "not configured yet" path (hasSalary/hasExpenses/hasDeclaredSavings
    // all read as false), not fabricated data.
    readOnly
      ? prisma.userSettings.findUnique({ where: { userId: ownerId } }).then((s) => s ?? UNCONFIGURED_SETTINGS)
      : prisma.userSettings.upsert({ where: { userId: ownerId }, create: { userId: ownerId }, update: {} }),
    // v1.14 - N independent goals (replaces the old single global
    // UserSettings.savingsGoalCents figure). No include needed -
    // computeAnalytics resolves each goal's linked account name/value
    // itself from the already-fetched `accounts` above.
    prisma.goal.findMany({ where: { userId: ownerId }, orderBy: { createdAt: "asc" } }),
    // Fetch Yahoo Finance in parallel - ex-div dates + real yields (1h cache)
    fetchYFDividends(Object.values(ISIN_TO_YF_SYMBOL)),
    // Real tracked income (IncomeEvent) - separate from the estimate below,
    // which still feeds the dividend calendar further down this page.
    prisma.incomeEvent.findMany({
      where: { accountId: { in: accountIds }, date: { gte: startOfYear, lt: startOfNextYear } },
      select: { type: true, amountCents: true, taxWithheldCents: true },
    }),
    // Benchmark comparison - historical closes for the 3 reference indices (1h cache)
    fetchYFPriceHistory(BENCHMARK_SYMBOLS.msciWorld),
    fetchYFPriceHistory(BENCHMARK_SYMBOLS.sp500),
    fetchYFPriceHistory(BENCHMARK_SYMBOLS.cac40),
    // This year's money in and out, as /budgets?year= sums it (v2.20) -
    // the same ledger, so the same figure (v2.21.1).
    prisma.category
      .findMany({ where: { userId: ownerId }, select: { id: true, kind: true } })
      .then((categories) => loadPeriodLedger(accountIds, startOfYear, startOfNextYear, categories)),
    // Every recorded sale, all years: the realised gain, and the net amount
    // invested, both need the whole history, not this year's.
    prisma.sale.findMany({
      where: { accountId: { in: accountIds } },
      select: { accountId: true, date: true, proceedsCents: true, costBasisCents: true, portfolioValueBeforeCents: true, portfolioCostBeforeCents: true },
    }),
    // The rows that can carry money into or out of the investment accounts
    // (lib/domain/investment-flows.ts sorts out which ones do): TWR and XIRR.
    prisma.transaction.findMany({
      // A row the user confirmed (scripts/reclassify-flows.ts) counts as they said, whatever its flags.
      where: {
        accountId: { in: accountIds },
        OR: [{ isSecuritiesMovement: true }, { isInternalTransfer: true }, { flowKindOverride: { not: null } }],
      },
      select: {
        id: true, accountId: true, date: true, label: true, amountCents: true, isSecuritiesMovement: true,
        isInternalTransfer: true, internalTransferPairId: true, sourceEventType: true, flowKindOverride: true,
      },
    }),
  ]);
  const portfolioAccountIds = new Set(accounts.filter((a) => a.type === "INVESTMENT" || a.type === "CRYPTO").map((a) => a.id));

  // A person's company shares, as on their dashboard; none for a company's
  // own scope (lib/services/net-worth.ts).
  // The tax owed on realised gains is the person's own (their profile's
  // country, the years they marked paid); a company's tax is in its valuation.
  const [companyShares, taxContext] = companyId
    ? [[], undefined]
    : await Promise.all([loadCompanyShares(ownerId, new Date()), loadTaxContext(ownerId)]);
  // The same instant /accounts prints on its export: one definition, one query.
  const dataAsOf = await loadDataAsOf(accountIds);
  const result = computeAnalytics({
    accounts,
    sales: companyId ? [] : sales,
    investmentFlows: externalInvestmentFlows(flowRows, portfolioAccountIds),
    taxContext,
    allBalances,
    companyShares,
    settings,
    goals,
    yfData,
    incomeEventsYtd,
    msciWorldHistory,
    sp500History,
    cac40History,
    intlLocale,
    now: new Date(),
  });

  // Full sector-exposure breakdown (v1.16) - depends on `accounts` above, so
  // it can't join the first Promise.all. See CLAUDE.md's "Full sector-
  // exposure breakdown" for the full design (Yahoo Finance's free
  // ISIN-resolution + crumb-gated ETF path, with two optional fallback
  // providers) behind resolveHoldingSectorWeights.
  //
  // CRYPTO-account holdings skip that resolution entirely - a real
  // imprecision found in production: BTC/ETH-style tickers aren't ISINs
  // Yahoo (or either fallback provider) can classify under a GICS sector,
  // so every crypto holding landed in "unclassified" indistinguishable from
  // a genuine data gap, understating how much of the "unclassified" slice
  // was actually just "this app doesn't try to sector-classify crypto,
  // because crypto doesn't have a GICS sector" - a true statement, not a
  // missing lookup. Bucketing by the holding's own account type (known
  // locally, no network round-trip) is both more accurate and cheaper than
  // attempting - and always failing - the Yahoo path for these.
  // holdingLabel matches this app's existing "name falls back to ticker"
  // convention (holdings-table.tsx, investment-tab.tsx, export-accounts-
  // button.tsx) plus the account name, so a contribution tooltip reads
  // "iShares Core MSCI World (PEA)" rather than a bare ISIN - real user
  // request: knowing *which* holdings make up a sector's percentage, not
  // just the total.
  const holdingLabel = (h: { name: string | null; ticker: string }, accountName: string) =>
    `${h.name ?? h.ticker} (${accountName})`;
  const investmentHoldings = accounts
    .filter((a) => a.type === "INVESTMENT")
    .flatMap((a) => a.holdings.map((h) => ({ ...h, accountName: a.name })));
  const cryptoHoldings = accounts
    .filter((a) => a.type === "CRYPTO")
    .flatMap((a) => a.holdings.map((h) => ({ ...h, accountName: a.name })));
  const investmentSectorWeights = await Promise.all(
    investmentHoldings.map((h) => resolveHoldingSectorWeights(h.ticker))
  );
  const sectorExposure = aggregateSectorExposure([
    ...investmentHoldings.map((h, i) => ({
      name: holdingLabel(h, h.accountName),
      marketValueCents: holdingMarketValue(h),
      sectorWeights: investmentSectorWeights[i],
    })),
    ...cryptoHoldings.map((h) => ({
      name: holdingLabel(h, h.accountName),
      marketValueCents: holdingMarketValue(h),
      sectorWeights: { crypto: 1 },
    })),
  ]);

  const allocationLabels = Object.fromEntries(
    result.allocationSlices.map((s) => [s.key, tAlloc(s.key as Parameters<typeof tAlloc>[0])])
  );
  const typeLabels = Object.fromEntries(
    (["CHECKING", "SAVINGS", "MEAL_VOUCHER", "EMPLOYEE_SAVINGS", "INVESTMENT", "CRYPTO", "REAL_ESTATE", "AUTOMOBILE"] as const).map(
      (k) => [k, ta(k)]
    )
  );
  const analyticsExport = buildAnalyticsExport(result, allocationLabels, typeLabels, await loadPeaDepositsExport(accounts));

  return (
    <div className="max-w-4xl mx-auto space-y-8">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--foreground)]">{t("title")}</h1>
          <p className="text-sm text-[var(--muted)] mt-1">{t("subtitle")}</p>
        </div>
        <div className="shrink-0"><ExportAnalyticsButton data={analyticsExport} dataAsOf={dataAsOf} /></div>
      </div>

      <KpiCards
        t={t}
        hasTaxData={result.hasTaxData}
        netWorth={result.netWorth}
        netWorthBeforeTax={result.netWorthBeforeTax}
        financialNetWorth={result.financialNetWorth}
        hasVehicles={result.hasVehicles}
        grossAssets={result.grossAssets}
        totalLiabilities={result.totalLiabilities}
        totalLatentTax={result.totalLatentTax}
        unsettledTaxDue={result.unsettledTaxDue}
        investedPct={result.investedPct}
        momDelta={result.momDelta}
      />

      {result.hasData && result.yearChange && (
        <YearChangeCard
          change={result.yearChange}
          savedCents={
            [...yearTotals.incomeMap.values()].reduce((a, b) => a + b, 0) - [...yearTotals.spendMap.values()].reduce((a, b) => a + b, 0)
          }
          year={currentYear}
          intlLocale={intlLocale}
        />
      )}

      {result.hasData && (
        <>
          <CashflowCards
            t={t}
            hasSalary={result.hasSalary}
            savingsRate={result.savingsRate}
            hasDeclaredSavings={result.hasDeclaredSavings}
            monthlySavedCents={result.monthlySavedCents}
            salaryNetCents={result.salaryNetCents}
            momDelta={result.momDelta}
            hasExpenses={result.hasExpenses}
            runwayMonths={result.runwayMonths}
            ownFundsRunwayMonths={result.ownFundsRunwayMonths}
            borrowedFundsHeldCents={result.borrowedFundsHeldCents}
            liquidCents={result.liquidCents}
            monthlyExpensesCents={result.monthlyExpensesCents}
          />

          <GoalAndPassiveIncome
            t={t}
            tIncome={tIncome}
            goals={result.goals}
            realYtdPassiveNetCents={result.realYtdPassiveNetCents}
            realYtdDividendsNetCents={result.realYtdDividendsNetCents}
            realYtdInterestNetCents={result.realYtdInterestNetCents}
            readOnly={readOnly}
          />

          <SavingsInterestEstimateSection
            t={t}
            weightedSavingsRatePct={result.weightedSavingsRatePct}
            estimatedYearEndSavingsInterestCents={result.estimatedYearEndSavingsInterestCents}
            estimatedYearEndInterestHistory={result.estimatedYearEndInterestHistory}
            accountsMissingInterestRate={result.accountsMissingInterestRate}
          />

          <ProjectionChart
            currentNetWorthCents={result.netWorthBeforeTax}
            liquidCents={result.savingsCents}
            investedCents={result.risques - BigInt(result.projectionInputs.cryptoCents)}
            cryptoCents={result.projectionInputs.cryptoCents}
            vehicles={result.projectionInputs.vehicles}
            annualContributionCents={result.hasDeclaredSavings ? result.monthlySavedCents * BigInt(12) : null}
            defaultLiquidReturnPct={
              result.weightedSavingsRatePct !== null ? Math.max(0, Math.round(result.weightedSavingsRatePct * 1000) / 10) : 1.5
            }
            returnBasis={projectionReturnBasis(result.investReturns.twr, {
              referenceRate: settings.projectionReferenceRate,
              referenceYears: settings.projectionReferenceYears,
            })}
            effectiveTaxRate={result.effectiveTaxRate}
            currentLatentTaxCents={Number(result.totalLatentTax)}
          />

          <DividendCalendarSection
            t={t}
            intlLocale={intlLocale}
            dividendCalendar={result.dividendCalendar}
            annualDividendsNetCents={result.annualDividendsNetCents}
            annualDividendsCents={result.annualDividendsCents}
          />

          <InvestmentPerformanceSection
            t={t}
            intlLocale={intlLocale}
            investPerfRows={result.investPerfRows}
            investTotalCostBasis={result.investTotalCostBasis}
            investTotalInvested={result.investTotalInvested}
            investTotalRealizedGain={result.investTotalRealizedGain}
            investTotalValue={result.investTotalValue}
            investTotalGain={result.investTotalGain}
            investTotalGainNet={result.investTotalGainNet}
            investTotalTax={result.investTotalTax}
            investReturnPct={result.investReturnPct}
            investCAGR={result.investCAGR}
            investAllHaveDates={result.investAllHaveDates}
            investReturns={result.investReturns}
            taxRatePea={result.taxRatePea}
            taxRateCto={result.taxRateCto}
          />

          <BenchmarkSection t={t} intlLocale={intlLocale} returns={result.investReturns} />

          <AllocationRadarSection
            t={t}
            garantis={result.garantis}
            risques={result.risques}
            garantisPct={result.garantisPct}
            sectorBreakdown={sectorExposure.breakdown}
            sectorContributions={sectorExposure.contributions}
            sectorUnclassifiedCents={sectorExposure.unclassifiedCents}
            sectorTotalCents={sectorExposure.totalCents}
          />

          <DetailedAllocationSection
            t={t}
            tAlloc={tAlloc}
            allocationSlices={result.allocationSlices}
            totalAllocation={result.totalAllocation}
          />

          <MonthlyPerformanceSection t={t} performanceRows={result.performanceRows} />

          <TopAssetsSection t={t} ta={ta} topAssets={result.topAssets} />

          <FinancingSection
            t={t}
            debtAccounts={result.debtAccounts}
            totalLiabilities={result.totalLiabilities}
            debtRatio={result.debtRatio}
            grossAssets={result.grossAssets}
          />
        </>
      )}

      {!result.hasData && <AnalyticsEmptyState />}
    </div>
  );
}
