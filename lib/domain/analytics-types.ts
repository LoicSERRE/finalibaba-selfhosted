/**
 * The shapes computeAnalytics takes and returns. Declarations only, split out
 * of analytics.ts for size - a type never needs reading to follow the maths,
 * and 300 lines of them sat between the helpers and the function.
 */
import type { CompanyShare } from "@/lib/domain/company";
import type { ProjectedVehicle } from "@/lib/domain/projection";
import type Decimal from "decimal.js";
import type { TaxTreatment } from "@/app/generated/prisma/enums";
import type { PricePoint, YFDividendInfo } from "@/lib/domain/analytics-market";
import type { TaxYear } from "@/lib/domain/tax-due";
import type { ExternalFlow } from "@/lib/domain/investment-flows";
import type { PortfolioReturns } from "@/lib/domain/investment-returns";


// ── Input ──────────────────────────────────────────────────────────────────────

export interface AnalyticsHolding {
  ticker: string;
  name: string | null;
  quantity: Decimal;
  lastPriceCents: bigint;
  costBasisCents: bigint | null;
}

export interface AnalyticsAccount {
  id: string;
  name: string;
  type: string; // AccountType
  investmentSubtype: string | null;
  investmentStartDate: Date | null;
  taxTreatment: TaxTreatment;
  taxRatePct: number | null;
  /** See the field's own schema comment - skips dividendEffectiveTaxRate for
   *  this account's holdings in the dividend-calendar estimate, for a broker
   *  that already withholds everything before the dividend lands. */
  dividendsAlreadyNet: boolean;
  /** Annual savings interest, 0-1 ratio. Null = unknown, contributes nothing. */
  interestRatePct: number | null;
  /** What the rate was before it last changed - see AccountInterestRate.
   *  Optional so every caller that does not estimate savings interest (the
   *  API routes, the share view) stays unchanged. */
  interestRateHistory?: { ratePct: number; until: Date }[];
  manualValueCents: bigint | null;
  /** A car's yearly loss of value and when its value was typed (lib/domain/depreciation.ts).
   *  Optional: a caller that leaves them out gets the typed value, as before v2.24. */
  annualDepreciationPct?: number | null;
  manualValueDate?: Date | null;
  liabilityCents: bigint | null;
  syncId: string | null;
  loanAmountCents: bigint | null;
  loanTaeg: number | null;
  loanDurationMonths: number | null;
  loanDeferralMonths: number | null;
  loanStartDate: Date | null;
  /** Optional: callers that never show the own-funds runway leave it out. */
  loanFundsOnAccounts?: boolean;
  institution: { name: string } | null;
  holdings: AnalyticsHolding[];
  history: { balanceCents: bigint }[]; // most recent first, only the latest entry is read
}

export interface AnalyticsBalance {
  accountId: string;
  recordedAt: Date;
  balanceCents: bigint;
}

export interface AnalyticsSettings {
  salaryNetCents: bigint;
  monthlyExpensesCents: bigint;
  monthlySavedCents: bigint;
  taxRatePea: number;
  taxRateCto: number;
}

export interface AnalyticsIncomeEvent {
  type: "DIVIDEND" | "INTEREST";
  amountCents: bigint;
  taxWithheldCents: bigint | null;
}

// v1.14 - one row per user-defined Goal. accountId: null means "track
// total net worth" (the exact math the old single global
// UserSettings.savingsGoalCents figure always did) - see the Goal model's
// own schema comment for the full accountId semantics.
export interface AnalyticsGoal {
  id: string;
  name: string;
  targetCents: bigint;
  targetDate: Date | null;
  accountId: string | null;
  /** For a goal with no account: NET_WORTH (default) or FINANCIAL, without the cars (v2.24). */
  basis?: string;
}

/** A recorded disposal (the Sale model): realised gain = proceeds - cost basis. */
export interface AnalyticsSale {
  accountId: string;
  date: Date;
  proceedsCents: bigint;
  costBasisCents: bigint;
  /** Crypto, for the tax owed (lib/domain/crypto-global-method.ts); optional. */
  portfolioValueBeforeCents?: bigint | null;
  portfolioCostBeforeCents?: bigint | null;
}

export interface AnalyticsInput {
  accounts: AnalyticsAccount[];
  /** Every recorded sale of the accounts above, all years. Optional: a caller
   *  that leaves it out (API routes, the share view) gets the figures it
   *  always had, as if nothing had ever been sold. */
  sales?: readonly AnalyticsSale[];
  /** What decides the tax owed on those sales (lib/domain/tax-due.ts): the
   *  profile's country and the years marked paid. Absent: no French rule, no
   *  year marked paid. */
  taxContext?: { country: string | null; paidYears: ReadonlySet<number> };
  allBalances: AnalyticsBalance[];
  /** Money in and out of the INVESTMENT and CRYPTO accounts, from
   *  externalInvestmentFlows(). Absent: no TWR beyond the balances alone,
   *  no XIRR. */
  investmentFlows?: readonly ExternalFlow[];
  settings: AnalyticsSettings;
  goals: AnalyticsGoal[];
  yfData: Record<string, YFDividendInfo>;
  incomeEventsYtd: AnalyticsIncomeEvent[];
  msciWorldHistory: PricePoint[];
  sp500History: PricePoint[];
  cac40History: PricePoint[];
  /** Locale used to format the display date strings below (e.g. "fr-FR", "en-US"). */
  intlLocale: string;
  /** Evaluation instant - never read internally via `new Date()`/`Date.now()`, so this function stays pure and deterministic for tests. */
  now: Date;
  /** The person's company shares, same meaning as in DashboardInput. */
  companyShares?: readonly CompanyShare[];
}

// ── Output ─────────────────────────────────────────────────────────────────────

export interface AssetRow {
  id: string;
  name: string;
  institution: string;
  type: string;
  subtype: string | null;
  value: bigint;
  costBasis: bigint | null;
  gain: bigint | null;
  tax: bigint | null;
}

export interface TopAssetRow extends AssetRow {
  pct: number; // % of grossAssets
}

// v1.14 - one row per Goal, current value already resolved (net worth, or
// the linked account's own AssetRow.value) and progress already computed
// via lib/domain/goals.ts's computeGoalProgress.
export interface GoalRow {
  id: string;
  name: string;
  targetCents: bigint;
  targetDate: Date | null;
  accountId: string | null;
  accountName: string | null; // set only when accountId is set
  /** FINANCIAL when the goal tracks the financial net worth (v2.24). */
  basis: string;
  currentCents: bigint;
  pct: number;
  remaining: bigint;
}

export interface InvestPerfRow {
  id: string;
  name: string;
  institution: string;
  subtype: string | null;
  value: bigint;
  /** Cost basis of the positions still held - what the latent gain is measured against. */
  costBasis: bigint;
  /** Latent gain on the positions still held. */
  gain: bigint;
  tax: bigint;
  investmentStartDate: Date | null;
  /** Gain locked in by this account's recorded sales, all years. */
  realizedGain: bigint;
  /** The part of realizedGain from sales of the current calendar year (v2.25). */
  realizedGainThisYear: bigint;
  /** Cost basis of everything this account has sold. */
  soldCostBasis: bigint;
  /** (latent + realised gain) / (cost of everything bought, held or sold):
   *  unaffected by selling, and by moving the proceeds to another account. */
  returnPct: number;
  gainNet: bigint;
  cagr: number | null;
}

export interface DividendCalendarRow {
  isin: string;
  name: string;
  symbol: string;
  subtype: string | null;
  country: string;
  valueCents: bigint;
  annualEstCents: bigint;
  annualNetCents: bigint;
  taxRate: number;
  /** True when taxRate is 0 because the account's own broker already
   *  withholds everything (Account.dividendsAlreadyNet), not because the
   *  holding is genuinely tax-free (a PEA still reports 0 for that reason
   *  too - this only disambiguates the two for display). */
  alreadyNet: boolean;
  divYield: number;
  exDividendDate: Date | null;
  annualRatePerShare: number | null;
  daysLeft: number | null;
  isPast: boolean;
  isSoon: boolean;
}

export interface DebtAccountRow {
  id: string;
  name: string;
  institution: string;
  type: string;
  value: bigint;
  liability: bigint;
  equity: bigint;
  ltv: number;
}

export interface AllocationSliceResult {
  key: string; // translate with tAlloc(key) at render time
  value: number;
  color: string;
}

export interface HistoryPoint {
  date: string; // pre-formatted per intlLocale, matches historical behavior
  netWorth: number;
}

export interface MonthlyHistoryPoint extends HistoryPoint {
  month: string; // "YYYY-MM"
}

export interface SavingsInterestHistoryPoint {
  date: string; // pre-formatted per intlLocale, matches HistoryPoint's own convention
  isoDate: string; // "YYYY-MM-DD", for the chart's XAxis dataKey
  estimatedCents: number;
}

/**
 * Net worth over the current calendar year (v2.20), both ends read from the
 * same month-end history: the last month before the year, else the year's
 * first known month (startMonth says which), and the latest month.
 */
export interface YearChange {
  startMonth: string; // "YYYY-MM"
  startCents: number;
  endCents: number;
}

export interface PerformanceRow extends MonthlyHistoryPoint {
  delta: number | null;
  deltaPct: number | null;
}

export interface AnalyticsResult {
  hasData: boolean;

  // KPIs
  /** After latent tax - the figure every screen shows as "net worth", and
   *  the same definition lib/domain/dashboard.ts uses. */
  netWorth: bigint;
  /** Before latent tax. Only for surfaces that show the deduction itself
   *  (the KPI card's sub-line, the export breakdown, the projection's
   *  second curve) - never as a headline. */
  netWorthBeforeTax: bigint;
  /** Net worth after tax without the cars (their value net of their own
   *  liability): what is invested or saved, not what is driven (v2.24). */
  financialNetWorth: bigint;
  /** Whether there is a car to leave out: the figure is only worth showing then. */
  hasVehicles: boolean;
  grossAssets: bigint;
  totalLiabilities: bigint;
  totalLatentTax: bigint;
  /** Tax owed on realised gains and not settled yet, deducted from netWorth
   *  like the latent tax (lib/domain/tax-due.ts). */
  unsettledTaxDue: bigint;
  /** Every tax year that has a sale on a taxable account. */
  taxYears: TaxYear[];
  investedPct: number;
  hasTaxData: boolean;
  // v1.14 - gain-weighted blended tax rate (0-1 ratio) across every taxable
  // account with a real unrealized gain, for the projection chart's
  // tax-aware mode. 0 when hasTaxData is false (nothing to weight).
  effectiveTaxRate: number;
  momDelta: number | null;

  // Savings rate
  hasSalary: boolean;
  hasDeclaredSavings: boolean;
  savingsRate: number | null;
  salaryNetCents: bigint;
  monthlySavedCents: bigint;

  // Runway
  hasExpenses: boolean;
  runwayMonths: number | null;
  /**
   * The runway once the loans whose money still sits on the user's accounts
   * are repaid from savings (v2.20). null when no loan is flagged that way -
   * then it is the runway itself.
   */
  ownFundsRunwayMonths: number | null;
  /** What those loans still owe, taken out of savings for that runway. */
  borrowedFundsHeldCents: bigint;
  monthlyExpensesCents: bigint;
  savingsCents: bigint; // allocation["savings"]
  /** What the projection holds apart (v2.26): crypto, kept at today's value,
   *  and each car with its own yearly depreciation. */
  projectionInputs: { cryptoCents: number; vehicles: ProjectedVehicle[] };
  /** Current + savings accounts, meal vouchers excluded: what the runway divides (v2.24). */
  liquidCents: bigint;

  // Goals (v1.14 - N independent goals, replacing the old single global
  // figure)
  goals: GoalRow[];

  // Real tracked passive income (IncomeEvent, YTD)
  realYtdDividendsNetCents: bigint;
  realYtdInterestNetCents: bigint;
  realYtdPassiveNetCents: bigint;

  // Estimated passive income (dividend yield model)
  annualDividendsCents: bigint;
  annualDividendsNetCents: bigint;
  annualInterestCents: bigint;
  /** Interest-bearing accounts with no rate set - see the estimate above. */
  accountsMissingInterestRate: number;
  /** Balance-weighted average rate (0-1) across SAVINGS accounts with a
   *  known rate. Null when none have one - see the field's own comment. */
  weightedSavingsRatePct: number | null;
  /** Full-calendar-year interest projection across every SAVINGS account
   *  with a known rate, via the "méthode des quinzaines" - see
   *  lib/domain/savings-projection.ts. */
  estimatedYearEndSavingsInterestCents: bigint;
  /** How that same projection would have read at each past quinzaine
   *  boundary this year, for a chart of how the estimate has moved over
   *  time - see lib/domain/savings-projection.ts's estimateYearEndInterestSeries.
   *  A boundary no SAVINGS account with a rate has any balance history for
   *  yet is simply absent, not plotted at 0. */
  estimatedYearEndInterestHistory: SavingsInterestHistoryPoint[];
  annualPassiveCents: bigint;
  monthlyPassiveCents: number;
  dividendCalendar: DividendCalendarRow[];

  // Investment performance
  investPerfRows: InvestPerfRow[];
  investTotalCostBasis: bigint;
  /** Net money put in: cost basis held minus every realised gain. A gain that
   *  is sold and reinvested, in the same account or another one, is not new
   *  money, so selling and reinvesting leaves this unchanged. */
  investTotalInvested: bigint;
  investTotalValue: bigint;
  /** Latent gain only (positions still held). */
  investTotalGain: bigint;
  investTotalRealizedGain: bigint;
  /** Realised gain of the calendar year of `now`, and that year. */
  investRealizedGainThisYear: bigint;
  investRealizedYear: number;
  investTotalTax: bigint;
  investTotalGainNet: bigint;
  /** (latent + realised gain) / investTotalInvested; 0 when nothing net is invested. */
  investReturnPct: number;
  /** Annualised TWR (investReturns.twr); null under a year of balance history. */
  investCAGR: number | null;
  investAllHaveDates: boolean;
  /** TWR, XIRR and the indices run with the same flows (lib/domain/investment-returns.ts). */
  investReturns: PortfolioReturns;
  taxRatePea: number;
  taxRateCto: number;

  // Benchmark comparison

  // Allocation radar
  garantis: bigint;
  risques: bigint;
  garantisPct: number;

  // Allocation
  allocationSlices: AllocationSliceResult[];
  totalAllocation: number;

  // History / charts
  performanceRows: PerformanceRow[];
  /** null with fewer than two months of history in reach. */
  yearChange: YearChange | null;

  // Top assets
  topAssets: TopAssetRow[];
  // Every asset (not just the top 10 above) - exposed so a Goal linked to
  // an account outside the top 10 can still resolve its current value
  // without a second query, see the "Goals" computation below.
  assetRows: AssetRow[];

  // Financing / debt
  debtAccounts: DebtAccountRow[];
  debtRatio: number;
}
