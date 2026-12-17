import { depreciatedValueCents } from "@/lib/domain/depreciation";
import Decimal from "decimal.js";
import { getAccountTaxRate } from "@/lib/domain/tax";
import { calcCurrentCapital, hasLoanParams, historyLiabilityCents, isBankReportedLoan } from "@/lib/domain/loan";
import { buildDashboardHistory } from "@/lib/domain/dashboard-history";
import { holdingMarketValue } from "@/lib/domain/analytics";
import { getInstitutionLogoUrl } from "@/lib/domain/institutions";
import { shareTotals, type CompanyShare } from "@/lib/domain/company";
import type { TaxTreatment } from "@/app/generated/prisma/enums";

/**
 * value - liability, floored at 0 (an underwater property/vehicle doesn't
 * turn into a negative "asset" bucket in the allocation breakdown - its
 * excess liability still counts via totalLiabilities). Shared with
 * lib/analytics.ts's identical real-estate/automobile rule so the two
 * pages' net worth figures can't silently drift apart from each other.
 */
export function clampedEquity(value: bigint, liability: bigint): bigint {
  return value - liability > BigInt(0) ? value - liability : BigInt(0);
}

// ── Input ──────────────────────────────────────────────────────────────────

export interface DashboardHolding {
  quantity: Decimal;
  lastPriceCents: bigint;
  costBasisCents: bigint | null;
}

export interface DashboardAccount {
  id: string;
  name: string;
  type: string; // AccountType
  /** Set for an account a bank syncs - a LOAN with one is bank-reported (lib/domain/loan.ts). */
  syncId?: string | null;
  gocardlessAccountId?: string | null;
  institutionId: string | null;
  institution: { name: string; logoUrl: string | null } | null;
  taxTreatment: TaxTreatment;
  taxRatePct: number | null;
  manualValueCents: bigint | null;
  /** See AnalyticsAccount: optional, a car's depreciation (v2.24). */
  annualDepreciationPct?: number | null;
  manualValueDate?: Date | null;
  liabilityCents: bigint | null;
  loanAmountCents: bigint | null;
  loanTaeg: number | null;
  loanDurationMonths: number | null;
  loanDeferralMonths: number | null;
  loanStartDate: Date | null;
  holdings: DashboardHolding[];
  history: { balanceCents: bigint }[]; // most recent first, only history[0] is read
}

export interface DashboardBalance {
  accountId: string;
  recordedAt: Date;
  balanceCents: bigint;
}

export interface DashboardInput {
  accounts: DashboardAccount[];
  allBalances: DashboardBalance[];
  /** Locale used to format the display date strings in `history`. */
  intlLocale: string;
  /** Evaluation instant - never read internally via `new Date()`, so this stays pure/deterministic for tests. */
  now: Date;
  /**
   * The person's shares of companies (lib/domain/company.ts). The companies'
   * own accounts are never in `accounts` - baseAccountIds leaves them out -
   * so a company counts once, at the share held. Absent for a company's own
   * figures and for any set that is not one person's portfolio.
   */
  companyShares?: readonly CompanyShare[];
  /** Tax owed on realised gains and not settled yet (lib/domain/tax-due.ts),
   *  a debt like the latent tax. Absent for a company's own figures. */
  unsettledTaxDueCents?: bigint;
}

// ── Output ─────────────────────────────────────────────────────────────────

export interface DashboardInstitutionGroup {
  name: string | null;
  logoUrl: string | null;
  total: bigint;
  accounts: { id: string; name: string; value: bigint; type: string }[];
}

export interface DashboardHistoryPoint {
  date: string; // pre-formatted per intlLocale - for UI display only
  // ISO 8601 "YYYY-MM-DD" - added for app/api/v1/net-worth/history/route.ts,
  // which needs a real parseable date rather than the locale-formatted
  // string above. Computed from the same historyRaw entry as `date`, not a
  // separate lookup - the two can never drift apart or disagree on which
  // day a point belongs to.
  isoDate: string;
  netWorth: number;
}

export interface DashboardDelta {
  amount: number;
  percent: number | null;
}

// Same date/isoDate split as DashboardHistoryPoint above, plus one field per
// allocationRaw bucket - the stacked-area history chart extending the
// current-moment allocation pie (see "Historical asset-allocation chart" in
// CLAUDE.md). No `loan` field - LOAN accounts are excluded here exactly like
// they're excluded from allocationRaw itself (pure liability, no asset
// counterpart).
export interface DashboardAllocationHistoryPoint {
  date: string;
  isoDate: string;
  cash: number;
  savings: number;
  investments: number;
  crypto: number;
  realEstate: number;
  auto: number;
  companies: number;
  employeeSavings: number;
}

export interface DashboardResult {
  hasAccounts: boolean;
  netWorth: bigint;
  grossAssets: bigint;
  totalPassif: bigint;
  totalLiabilities: bigint;
  totalLatentTax: bigint;
  /** Tax owed on realised gains, not settled yet, included in totalPassif. */
  unsettledTaxDue: bigint;
  /** Unrealised gain on the holdings that have a cost basis, losses netted:
   *  what a company under corporate tax pays its latent tax on. */
  investmentGainCents: bigint;
  allocationRaw: Record<string, number>;
  institutions: DashboardInstitutionGroup[];
  history: DashboardHistoryPoint[];
  allocationHistory: DashboardAllocationHistoryPoint[];
  delta30: DashboardDelta | null;
}

// Same single-pass-over-accounts rationale as lib/analytics.ts's
// computeAnalytics - covered by __tests__/dashboard.test.ts.
// eslint-disable-next-line sonarjs/cognitive-complexity
export function computeDashboard(input: DashboardInput): DashboardResult {
  const { accounts, allBalances, intlLocale, now, companyShares = [], unsettledTaxDueCents = BigInt(0) } = input;

  let grossAssets = BigInt(0);
  let totalLiabilities = BigInt(0);
  let totalLatentTax = BigInt(0);
  let investmentGainCents = BigInt(0);

  const allocation: Record<string, bigint> = {
    cash: BigInt(0),
    savings: BigInt(0),
    investments: BigInt(0),
    crypto: BigInt(0),
    realEstate: BigInt(0),
    auto: BigInt(0),
    companies: BigInt(0),
    employeeSavings: BigInt(0),
  };

  const instMap = new Map<string, DashboardInstitutionGroup>();
  // Built from the same `accounts` list already fetched for the main loop
  // below - a second `prisma.account.findMany()` just for liabilityCents
  // (which every account already carries) was a fully redundant DB round
  // trip on every dashboard load.
  const liabMap = new Map<string, bigint>();
  // Account type, keyed the same way - used below to bucket the daily
  // running HistoricalBalance total by allocation category, the same way
  // the current-moment loop above buckets allocation[...].
  const typeMap = new Map<string, string>();

  for (const account of accounts) {
    // A bank-reported loan's history rows already carry what was owed each
    // day (negative balances) - historyLiabilityCents leaves it out.
    liabMap.set(account.id, historyLiabilityCents(account));
    typeMap.set(account.id, account.type);

    // Every branch below assigns a real value before use - the initializer
    // itself is redundant, but removing it risks a "used before assigned"
    // TS error since the if/else-if chain isn't a type-narrowable
    // discriminated union TS can prove is exhaustive.
    // eslint-disable-next-line sonarjs/no-dead-store
    let value = BigInt(0);

    if (account.type === "REAL_ESTATE" || account.type === "AUTOMOBILE") {
      value = depreciatedValueCents(account, now);
      const liability = account.liabilityCents ?? BigInt(0);
      totalLiabilities += liability;
      allocation[account.type === "AUTOMOBILE" ? "auto" : "realEstate"] += clampedEquity(value, liability);
      grossAssets += value;
    } else if (account.type === "INVESTMENT" || account.type === "CRYPTO") {
      let accountGain = BigInt(0);
      let hasBasis = false;
      value = account.holdings.reduce((sum, h) => {
        const mv = holdingMarketValue(h);
        if (h.costBasisCents != null) {
          hasBasis = true;
          accountGain += mv - h.costBasisCents;
        }
        return sum + mv;
      }, BigInt(0));
      if (hasBasis) investmentGainCents += accountGain;
      // Latent tax on net gain
      if (hasBasis) {
        const taxRate = getAccountTaxRate(account);
        if (taxRate !== null && accountGain > BigInt(0)) {
          totalLatentTax += BigInt(Math.round(Number(accountGain) * taxRate));
        }
      }
      allocation[account.type === "CRYPTO" ? "crypto" : "investments"] += value;
      grossAssets += value;
    } else if (account.type === "LOAN") {
      // Loan: pure liability - no asset counterpart
      // The bank's own figure when the bank reports the loan, never a
      // re-amortised estimate (isBankReportedLoan).
      const loanBalance = hasLoanParams(account) && !isBankReportedLoan(account)
        ? calcCurrentCapital(
            {
              loanAmountCents: account.loanAmountCents,
              loanTaeg: account.loanTaeg,
              loanDurationMonths: account.loanDurationMonths,
              loanDeferralMonths: account.loanDeferralMonths ?? 0,
              loanStartDate: account.loanStartDate,
            },
            now
          )
        : (account.liabilityCents ?? BigInt(0));
      totalLiabilities += loanBalance;
      value = -loanBalance; // displayed as negative in the account list
    } else {
      value = account.history[0]?.balanceCents ?? BigInt(0);
      if (account.type === "SAVINGS") allocation["savings"] += value;
      else if (account.type === "EMPLOYEE_SAVINGS") allocation["employeeSavings"] += value;
      else allocation["cash"] += value;
      grossAssets += value;
    }

    const instId = account.institutionId ?? "__personal__";
    if (!instMap.has(instId)) {
      const instName = account.institution?.name ?? null;
      instMap.set(instId, {
        name: instName,
        logoUrl: account.institution && instName
          ? (account.institution.logoUrl ?? getInstitutionLogoUrl(instName))
          : null,
        total: BigInt(0),
        accounts: [],
      });
    }
    const inst = instMap.get(instId)!;
    inst.total += value;
    inst.accounts.push({ id: account.id, name: account.name, value, type: account.type });
  }

  // Company shares: an asset when positive, a liability when the company owes
  // more than it holds - see shareTotals.
  const shares = shareTotals(companyShares);
  grossAssets += shares.assetsCents;
  totalLiabilities += shares.liabilitiesCents;
  allocation["companies"] += shares.assetsCents;

  // Same deduction as lib/domain/analytics.ts: the two net worths must agree.
  const netWorth = grossAssets - totalLiabilities - totalLatentTax - unsettledTaxDueCents;
  const totalPassif = totalLiabilities + totalLatentTax + unsettledTaxDueCents;
  const institutions = [...instMap.values()].sort((a, b) => Number(b.total - a.total));

  // ── Daily history ──────────────────────────────────────────────────────
  // The chart series and the 30-day delta - see lib/domain/dashboard-history.ts.
  const { history, allocationHistory, delta30 } = buildDashboardHistory(
    accounts, allBalances, liabMap, typeMap, intlLocale, now, companyShares,
  );

  return {
    hasAccounts: accounts.length > 0 || companyShares.length > 0,
    netWorth,
    grossAssets,
    totalPassif,
    totalLiabilities,
    totalLatentTax,
    unsettledTaxDue: unsettledTaxDueCents,
    investmentGainCents,
    allocationRaw: {
      cash: Number(allocation["cash"]),
      savings: Number(allocation["savings"]),
      investments: Number(allocation["investments"]),
      crypto: Number(allocation["crypto"]),
      realEstate: Number(allocation["realEstate"]),
      auto: Number(allocation["auto"]),
      companies: Number(allocation["companies"]),
      employeeSavings: Number(allocation["employeeSavings"]),
    },
    institutions,
    history,
    allocationHistory,
    delta30,
  };
}
