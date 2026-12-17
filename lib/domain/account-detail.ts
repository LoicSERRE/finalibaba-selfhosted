import { depreciatedValueCents } from "@/lib/domain/depreciation";
import Decimal from "decimal.js";
import { getAccountTaxRate } from "@/lib/domain/tax";
import { calcLoanStats, hasLoanParams, isBankReportedLoan, type LoanStats } from "@/lib/domain/loan";
import { FR_PFU_TOTAL_RATE } from "@/lib/domain/tax-locale";
import type { TaxTreatment } from "@/app/generated/prisma/enums";
import { baseCurrency } from "@/lib/utils/base-currency";

export const TYPE_TO_TAB: Record<string, string> = {
  CHECKING: "liquidites",
  SAVINGS: "liquidites",
  MEAL_VOUCHER: "liquidites",
  // Shown with the balance accounts (it has no positions to list), under its own type label.
  EMPLOYEE_SAVINGS: "liquidites",
  INVESTMENT: "investissements",
  CRYPTO: "investissements",
  REAL_ESTATE: "immobilier",
  AUTOMOBILE: "automobiles",
  LOAN: "credits",
};

// ── Input ──────────────────────────────────────────────────────────────────────

export interface AccountDetailHolding {
  id: string;
  ticker: string;
  name: string | null;
  quantity: Decimal;
  lastPriceCents: bigint;
  costBasisCents: bigint | null;
  targetPct: number | null;
  currency: string;
  nativePriceCents: bigint | null;
  nativeCostBasisCents: bigint | null;
}

export interface AccountDetailBalance {
  id: string;
  balanceCents: bigint;
  /** In the account's currency when it is not EUR (v2.18). */
  nativeBalanceCents?: bigint | null;
  recordedAt: Date;
}

export interface AccountDetailTransaction {
  id: string;
  // Carries the origin prefix (`manual_`, `csv_`, `woob:`...). Only a manual
  // entry may be deleted from the table, because only a manual entry ever
  // moved a HistoricalBalance row - see lib/domain/manual-entries.ts.
  syncId: string;
  date: Date;
  label: string;
  amountCents: bigint;
  /** In the account's currency when it is not EUR (v2.18). */
  nativeAmountCents?: bigint | null;
  categoryId: string | null;
  // Automatic detection (lib/domain/internal-transfers.ts) needs an exact
  // amount match on both sides within a few days, and a matching row on
  // BOTH accounts - a fee-adjusted amount, a slower transfer, or a
  // receiving account whose own sync never records a deposit transaction
  // all defeat it silently. This is the manual override for exactly that:
  // see setInternalTransferFlag in lib/actions/transactions.ts.
  isInternalTransfer: boolean;
  // Whether this transaction already has a linked IncomeEvent - "Mark as
  // income" (mark-as-income-button.tsx) only renders when this is null, so
  // the same real payment can't be recorded twice.
  incomeEvent: { id: string } | null;
  // Empty unless this transaction was split across multiple categories -
  // see CLAUDE.md's "Split transactions". Drives whether the category cell
  // renders the plain <select> or the split badge/dialog.
  splits: { categoryId: string | null; amountCents: bigint }[];
  // The user's own note and tags (v2.14).
  note: string | null;
  tags: string[];
}

export interface AccountDetailAccount {
  id: string;
  name: string;
  type: string; // AccountType
  /** ISO 4217, "EUR" when absent (v2.18, dev-docs/currencies.md). */
  currency?: string;
  syncId: string | null;
  gocardlessAccountId: string | null;
  investmentSubtype: string | null;
  investmentStartDate: Date | null;
  taxTreatment: TaxTreatment;
  taxRatePct: number | null;
  manualValueCents: bigint | null;
  /** Optional, a car's yearly depreciation (v2.24, lib/domain/depreciation.ts). */
  annualDepreciationPct?: number | null;
  manualValueDate?: Date | null;
  liabilityCents: bigint | null;
  purchasePriceCents: bigint | null;
  insuranceMonthlyCents: bigint | null;
  loanAmountCents: bigint | null;
  loanTaeg: number | null;
  loanDurationMonths: number | null;
  loanDeferralMonths: number | null;
  loanStartDate: Date | null;
  institution: { name: string } | null;
  holdings: AccountDetailHolding[];
  /**
   * Most recent first. Every caller orders by
   * `[{ recordedAt: "desc" }, { id: "desc" }]`, and the second key is not
   * decoration: `recordedAt` is not unique, and two rows on the same instant
   * left the displayed balance up to whatever order the database happened to
   * return - a corrected balance re-imported for a day it already had would
   * sometimes show the old figure and sometimes the new one. `id` is a cuid,
   * so ordering by it descending resolves the tie toward the row written last,
   * which is the one that meant to win.
   */
  history: AccountDetailBalance[];
  /** Most recent first (matches the page's `orderBy: { date: "desc" }`). */
  transactions: AccountDetailTransaction[];
}

export interface AccountDetailInput {
  account: AccountDetailAccount;
  intlLocale: string;
  /** Evaluation instant - never read internally via `new Date()`, so this stays pure/deterministic for tests. */
  now: Date;
}

// ── Output ─────────────────────────────────────────────────────────────────────

export interface HoldingWithTax extends AccountDetailHolding {
  marketValueCents: bigint;
  gainCents: bigint | null; // null = no cost basis known
  gainPct: number | null;
  taxCents: bigint | null;
  pct: number; // % of account total
}

export interface RebalancingRow {
  id: string;
  ticker: string;
  pct: number;
  targetPctInt: number;
  driftPts: number;
  driftValueCents: bigint;
  isOverweight: boolean;
  suggestedQty: number | null;
  /** driftValueCents !== 0 && driftPts !== 0 - matches the original JSX gate for showing a suggested trade. */
  showSuggestion: boolean;
}

export interface HistoryRow extends AccountDetailBalance {
  delta: bigint | null;
}

export interface ChartPoint {
  date: string; // pre-formatted per intlLocale, matches historical behavior
  // ISO 8601 "YYYY-MM-DD" - see net-worth-chart.tsx's XAxis dataKey
  // comment: `date` alone (day+month, no year) can repeat once the 60
  // charted points span more than 12 months, and a duplicated category
  // axis value breaks Recharts' own hover/tooltip index resolution past
  // the point where values start repeating - a real, precisely
  // reproduced bug, not theoretical.
  isoDate: string;
  balance: number;
}

export interface AccountDetailResult {
  isFiat: boolean;
  isInvestment: boolean;
  isRealEstate: boolean;
  isAutomobile: boolean;
  isLoan: boolean;
  isSynced: boolean;
  canImportCsv: boolean;
  existingFingerprints: string[];
  existingBalanceDates: string[];

  /** The account's own currency, and its balance and last change in it (null on EUR). */
  currency: string;
  currentNative: bigint | null;
  latestDeltaNative: bigint | null;

  taxRate: number | null;
  loanStats: LoanStats | null;

  currentValue: bigint;
  latestDelta: bigint | null;
  chartData: ChartPoint[];
  historyRows: HistoryRow[];

  // Real estate / automobile
  value: bigint;
  liability: bigint;
  equity: bigint;
  ltv: number;
  purchasePrice: bigint;

  backTab: string;
  subtypeLabel: string;

  // Investments
  holdingsWithTax: HoldingWithTax[];
  rebalancingRows: RebalancingRow[];
  totalCostBasis: bigint;
  totalGain: bigint;
  hasCostBasis: boolean;
  totalGainPct: number | null;
  totalTax: bigint;
  netAfterTax: bigint;
}

// ── computeAccountDetail ─────────────────────────────────────────────────────

function holdingMarketValue(h: { quantity: Decimal; lastPriceCents: bigint }): bigint {
  return BigInt(
    new Decimal(h.quantity.toString())
      .mul(h.lastPriceCents.toString())
      .round()
      .toNumber()
  );
}

/**
 * A loan's schedule stats, or null without complete terms. For a loan its
 * bank reports (v2.19.2: terms the user completed), the schedule only feeds
 * the estimates - the remaining capital is the bank's figure.
 */
function accountLoanStats(account: AccountDetailAccount, now: Date): LoanStats | null {
  if (!hasLoanParams(account)) return null;
  const stats = calcLoanStats(
    {
      loanAmountCents: account.loanAmountCents,
      loanTaeg: account.loanTaeg,
      loanDurationMonths: account.loanDurationMonths,
      loanDeferralMonths: account.loanDeferralMonths ?? 0,
      loanStartDate: account.loanStartDate,
    },
    account.insuranceMonthlyCents ?? BigInt(0),
    now
  );
  return isBankReportedLoan(account) ? { ...stats, currentCapitalCents: account.liabilityCents ?? stats.currentCapitalCents } : stats;
}

// NOSONAR (typescript:S3776) - complexity 17, under this project's own
// deliberately-raised threshold of 20 (see eslint.config.mjs's
// sonarjs/cognitive-complexity rule and lib/domain/dashboard.ts's identical
// justification) - SonarQube's stricter default of 15 is not the threshold
// this codebase has standardized on.
export function computeAccountDetail(input: AccountDetailInput): AccountDetailResult { // NOSONAR
  const { account, intlLocale, now } = input;

  const isFiat = ["CHECKING", "SAVINGS", "MEAL_VOUCHER", "EMPLOYEE_SAVINGS"].includes(account.type);
  const isInvestment = ["INVESTMENT", "CRYPTO"].includes(account.type);
  const isRealEstate = account.type === "REAL_ESTATE";
  const isAutomobile = account.type === "AUTOMOBILE";
  const isLoan = account.type === "LOAN";
  const isSynced = !!account.syncId;
  const canImportCsv = isFiat && !isSynced && !account.gocardlessAccountId;
  // Native amounts: a CSV for a foreign account is in its own currency, and
  // so must be what it is compared against.
  const existingFingerprints = account.transactions.map(
    (tx) => `${tx.date.toISOString().slice(0, 10)}|${tx.label.trim().toLowerCase()}|${(tx.nativeAmountCents ?? tx.amountCents).toString()}`
  );
  const existingBalanceDates = account.history.map((h) => h.recordedAt.toISOString().slice(0, 10));

  const taxRate = getAccountTaxRate(account);

  const loanStats = isLoan ? accountLoanStats(account, now) : null;

  // Current value
  let currentValue = BigInt(0);
  if (isRealEstate || isAutomobile) {
    currentValue = depreciatedValueCents(account, now);
  } else if (isLoan) {
    currentValue = loanStats?.currentCapitalCents ?? (account.liabilityCents ?? BigInt(0));
  } else if (isInvestment) {
    currentValue = account.holdings.reduce((sum, h) => sum + holdingMarketValue(h), BigInt(0));
  } else {
    currentValue = account.history[0]?.balanceCents ?? BigInt(0);
  }

  // Delta vs previous record (fiat)
  const latestDelta =
    account.history.length >= 2
      ? account.history[0].balanceCents - account.history[1].balanceCents
      : null;

  const currency = account.currency ?? baseCurrency();
  const nativeAt = (i: number) => account.history[i]?.nativeBalanceCents ?? null;
  const currentNative = isFiat ? nativeAt(0) : null;
  const previousNative = nativeAt(1);
  const latestDeltaNative = currentNative !== null && previousNative !== null ? currentNative - previousNative : null;

  // Chart data - chronological, last 60 points
  const chartData: ChartPoint[] = [...account.history]
    .reverse()
    .slice(-60)
    .map((h) => ({
      date: new Intl.DateTimeFormat(intlLocale, {
        day: "numeric",
        month: "short",
      }).format(h.recordedAt),
      isoDate: h.recordedAt.toISOString().slice(0, 10),
      balance: Number(h.balanceCents),
    }));

  // History rows with deltas (desc order)
  const historyRows: HistoryRow[] = account.history.map((h, i) => ({
    ...h,
    delta:
      i < account.history.length - 1
        ? h.balanceCents - account.history[i + 1].balanceCents
        : null,
  }));

  // Real estate / automobile fields (a car net of its yearly depreciation)
  const value = depreciatedValueCents(account, now);
  const liability = account.liabilityCents ?? BigInt(0);
  const equity = value - liability;
  const ltv = value > BigInt(0) ? Math.round((Number(liability) / Number(value)) * 100) : 0;

  const purchasePrice = account.purchasePriceCents ?? BigInt(0);
  const backTab = TYPE_TO_TAB[account.type] ?? "liquidites";

  // ── Fiscal calculations (investments) ─────────────────────────────────────
  let totalCostBasis = BigInt(0);
  let totalGain = BigInt(0);
  let hasCostBasis = false;

  const holdingsWithTax: HoldingWithTax[] = account.holdings.map((h) => {
    const marketValueCents = holdingMarketValue(h);

    const pct =
      currentValue > BigInt(0)
        ? Math.round((Number(marketValueCents) / Number(currentValue)) * 100)
        : 0;

    if (h.costBasisCents == null || taxRate === null) {
      return { ...h, marketValueCents, gainCents: null, gainPct: null, taxCents: null, pct };
    }

    hasCostBasis = true;
    const gainCents = marketValueCents - h.costBasisCents;
    const gainPct =
      h.costBasisCents > BigInt(0)
        ? (Number(gainCents) / Number(h.costBasisCents)) * 100
        : null;
    // Tax only on positive gains (per-position display)
    const taxCents =
      gainCents > BigInt(0) ? BigInt(Math.round(Number(gainCents) * taxRate)) : BigInt(0);

    totalCostBasis += h.costBasisCents;
    totalGain += gainCents;

    return { ...h, marketValueCents, gainCents, gainPct, taxCents, pct };
  });

  const totalGainPct =
    hasCostBasis && totalCostBasis > BigInt(0)
      ? (Number(totalGain) / Number(totalCostBasis)) * 100
      : null;
  // Tax on NET gain (losses offset gains - matches French PFU logic for hypothetical full liquidation)
  const totalTax =
    hasCostBasis && taxRate !== null && totalGain > BigInt(0)
      ? BigInt(Math.round(Number(totalGain) * taxRate))
      : BigInt(0);
  const netAfterTax = currentValue - totalTax;

  // ── Rebalancing (per targeted holding) ──────────────────────────────────
  const rebalancingRows: RebalancingRow[] = holdingsWithTax
    .filter((h): h is HoldingWithTax & { targetPct: number } => h.targetPct != null)
    .map((h) => {
      const targetPctInt = Math.round(h.targetPct * 100);
      const driftPts = h.pct - targetPctInt;
      const targetValueCents = BigInt(Math.round(Number(currentValue) * h.targetPct));
      const driftValueCents = h.marketValueCents - targetValueCents;
      const isOverweight = driftValueCents > BigInt(0);
      const suggestedQty =
        h.lastPriceCents > BigInt(0)
          ? Math.abs(Number(driftValueCents)) / Number(h.lastPriceCents)
          : null;
      return {
        id: h.id,
        ticker: h.ticker,
        pct: h.pct,
        targetPctInt,
        driftPts,
        driftValueCents,
        isOverweight,
        suggestedQty,
        showSuggestion: driftValueCents !== BigInt(0) && driftPts !== 0,
      };
    });

  // Subtype label
  let subtypeLabel = "";
  if (account.type === "INVESTMENT" && account.investmentSubtype) {
    subtypeLabel = ` · ${account.investmentSubtype}`;
  } else if (account.type === "CRYPTO") {
    subtypeLabel = ` · ${+(FR_PFU_TOTAL_RATE * 100).toFixed(1)}% flat tax`;
  }

  return {
    isFiat,
    isInvestment,
    isRealEstate,
    isAutomobile,
    isLoan,
    isSynced,
    canImportCsv,
    existingFingerprints,
    existingBalanceDates,
    currency,
    currentNative,
    latestDeltaNative,
    taxRate,
    loanStats,
    currentValue,
    latestDelta,
    chartData,
    historyRows,
    value,
    liability,
    equity,
    ltv,
    purchasePrice,
    backTab,
    subtypeLabel,
    holdingsWithTax,
    rebalancingRows,
    totalCostBasis,
    totalGain,
    hasCostBasis,
    totalGainPct,
    totalTax,
    netAfterTax,
  };
}
