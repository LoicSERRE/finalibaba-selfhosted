/**
 * Checkers for the six v2.26 AlertRule kinds (dev-docs/alerts.md): each reads
 * what it needs, asks lib/domain/alert-rule-kinds.ts whether to fire, sends the
 * alert and stores the state that decision returned. Read-only towards the
 * user's money: an alert says what to look at, it never moves anything.
 */
import { prisma } from "@/lib/db/prisma";
import type { UserSettingsModel } from "@/app/generated/prisma/models";
import {
  countExecutedPurchases,
  drawdownFromPeak,
  evaluateBands,
  evaluateDrawdown,
  evaluateShare,
  previousPeriod,
  reminderDue,
  reminderOccurrence,
  shareState,
  type ReminderSpec,
} from "@/lib/domain/alert-rule-kinds";
import { evaluateAccountBalanceAlert, holdingMarketValueCents } from "@/lib/domain/alerts";
import { dispatchAlert } from "@/lib/services/notifications";
import { dailyCloses, fetchBtcMvrvZScore } from "@/lib/services/market-indicators";
import { baseSymbol } from "@/lib/utils/base-currency";
import type { AlertRuleWithTargets } from "@/lib/services/alerts/rule-query";

export interface RuleContext {
  settings: UserSettingsModel;
  /** The accounts this user's rules may read: never another user's. */
  accountIds: string[];
  now: Date;
  /** The dashboard's allocation and gross assets, computed at most once per run. */
  portfolio: () => Promise<{ allocation: Record<string, number>; grossCents: number }>;
}

export type PortfolioChecker = (rule: AlertRuleWithTargets, ctx: RuleContext) => Promise<string | null>;

const number = (value: number, digits = 1) => value.toLocaleString("fr-FR", { maximumFractionDigits: digits });
const money = (cents: number | bigint) => `${number(Number(cents) / 100, 0)} ${baseSymbol()}`;
const withMessage = (rule: AlertRuleWithTargets, base: string) => (rule.message ? `${base}\n\n${rule.message}` : base);
const ascending = (levels: readonly number[]) => [...levels].sort((a, b) => a - b);

const INDEX_LABELS = { MSCI_WORLD: "Le MSCI World", SP500: "Le S&P 500", CAC40: "Le CAC 40" } as const;

const CATEGORY_LABELS: Record<string, string> = {
  cash: "Les liquidités",
  savings: "L'épargne",
  investments: "Les investissements",
  crypto: "La crypto",
  realEstate: "L'immobilier",
  auto: "Les véhicules",
  employeeSavings: "L'épargne salariale",
  companies: "Les parts de sociétés",
};

const SHARE_STATES = { BELOW: "sous son minimum", WITHIN: "revenue dans sa plage", ABOVE: "au-dessus de son maximum" } as const;

async function saveState(rule: AlertRuleWithTargets, data: Parameters<typeof prisma.alertRule.update>[0]["data"]): Promise<void> {
  await prisma.alertRule.update({ where: { id: rule.id }, data });
}

// ── DRAWDOWN_FROM_PEAK ───────────────────────────────────────────────────────

function drawdownTarget(rule: AlertRuleWithTargets): { label: string; source: Parameters<typeof dailyCloses>[0] } | null {
  // Holding.ticker holds the ISIN, as everywhere a holding meets Yahoo.
  if (rule.holding) return { label: rule.holding.name ?? rule.holding.ticker, source: { isin: rule.holding.ticker } };
  if (rule.marketIndex) return { label: INDEX_LABELS[rule.marketIndex], source: { index: rule.marketIndex } };
  return null;
}

const checkDrawdown: PortfolioChecker = async (rule, { settings }) => {
  const target = drawdownTarget(rule);
  if (!target || rule.levelsPct.length === 0) return null;
  const measured = drawdownFromPeak(await dailyCloses(target.source));
  if (!measured) return null; // source unavailable: try again next run
  const { fire, band } = evaluateDrawdown(measured.drawdownPct, rule.levelsPct, rule.lastLevelIndex);
  if (fire) {
    const level = ascending(rule.levelsPct)[band - 1];
    const base = `${target.label} est à -${number(measured.drawdownPct)} % de son plus haut sur 10 ans : palier de -${number(level)} % franchi.`;
    await dispatchAlert(settings, "Alerte baisse depuis le plus haut", withMessage(rule, base));
  }
  if (band !== rule.lastLevelIndex) await saveState(rule, { lastLevelIndex: band });
  return fire ? `drawdown_rule:${rule.id}` : null;
};

// ── CATEGORY_SHARE ───────────────────────────────────────────────────────────

async function shareOf(rule: AlertRuleWithTargets, ctx: RuleContext): Promise<{ label: string; pct: number } | null> {
  const { allocation, grossCents } = await ctx.portfolio();
  if (grossCents <= 0) return null;
  if (rule.shareCategory) {
    const cents = allocation[rule.shareCategory];
    if (cents === undefined) return null;
    return { label: CATEGORY_LABELS[rule.shareCategory] ?? rule.shareCategory, pct: (cents / grossCents) * 100 };
  }
  // A basket: only holdings still in this user's accounts count.
  const owned = rule.basketHoldings.filter((h) => ctx.accountIds.includes(h.accountId));
  if (owned.length === 0) return null;
  const cents = owned.reduce((sum, h) => sum + Number(holdingMarketValueCents(h)), 0);
  return { label: "Le panier de positions", pct: (cents / grossCents) * 100 };
}

const checkCategoryShare: PortfolioChecker = async (rule, ctx) => {
  if (rule.minPct === null && rule.maxPct === null) return null;
  const share = await shareOf(rule, ctx);
  if (!share) return null;
  const state = shareState(share.pct, rule.minPct, rule.maxPct);
  const fire = evaluateShare(state, rule.lastShareState);
  if (fire) {
    const base = `${share.label} pèse ${number(share.pct)} % du patrimoine brut, ${SHARE_STATES[state]}.`;
    await dispatchAlert(ctx.settings, "Alerte part du patrimoine", withMessage(rule, base));
  }
  if (state !== rule.lastShareState) await saveState(rule, { lastShareState: state });
  return fire ? `category_share_rule:${rule.id}` : null;
};

// ── AGGREGATE_BALANCE ────────────────────────────────────────────────────────

type GroupedAccount = AlertRuleWithTargets["accounts"][number];

/** A fiat account's latest balance, or an investment account's holdings at market value. */
function accountValueCents(account: GroupedAccount): bigint {
  if (account.type === "INVESTMENT" || account.type === "CRYPTO") {
    return account.holdings.reduce((sum, h) => sum + holdingMarketValueCents(h), BigInt(0));
  }
  return account.history[0]?.balanceCents ?? BigInt(0);
}

const checkAggregateBalance: PortfolioChecker = async (rule, { settings, accountIds }) => {
  const accounts = rule.accounts.filter((a) => accountIds.includes(a.id));
  if (accounts.length === 0 || rule.balanceThresholdCents === null) return null;
  const total = accounts.reduce((sum, a) => sum + accountValueCents(a), BigInt(0));
  const { shouldFire, isAbove } = evaluateAccountBalanceAlert(total, rule.balanceThresholdCents, rule.balanceLastAbove);
  if (shouldFire) {
    const direction = isAbove ? "repassé au-dessus" : "passé en dessous";
    const names = accounts.map((a) => a.name).join(", ");
    const base = `Le total de ${names} est ${direction} de ${money(rule.balanceThresholdCents)} (actuellement ${money(total)}).`;
    await dispatchAlert(settings, "Alerte solde cumulé", withMessage(rule, base));
  }
  if (isAbove !== rule.balanceLastAbove) await saveState(rule, { balanceLastAbove: isAbove });
  return shouldFire ? `aggregate_balance_rule:${rule.id}` : null;
};

// ── SCHEDULED_REMINDER ───────────────────────────────────────────────────────

function reminderSpec(rule: AlertRuleWithTargets): ReminderSpec | null {
  if (rule.reminderSource === "PEA_FIFTH_ANNIVERSARY") {
    if (!rule.account) return null;
    return { source: "PEA_FIFTH_ANNIVERSARY", peaStart: rule.account.investmentStartDate };
  }
  if (rule.reminderMonth === null || rule.reminderDay === null) return null;
  return { source: "FIXED_DATE", month: rule.reminderMonth, day: rule.reminderDay };
}

const checkReminder: PortfolioChecker = async (rule, { settings, now }) => {
  const spec = reminderSpec(rule);
  const occurrence = spec && reminderOccurrence(spec, now);
  if (!occurrence || !reminderDue(now, occurrence, rule.leadDays ?? 0, rule.lastFiredOn)) return null;
  const day = occurrence.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const base =
    spec.source === "PEA_FIFTH_ANNIVERSARY"
      ? `Le PEA "${rule.account!.name}" a 5 ans le ${day} : ses gains ne supportent plus que les prélèvements sociaux.`
      : `Rappel pour le ${day}.`;
  await dispatchAlert(settings, "Rappel", withMessage(rule, base));
  await saveState(rule, { lastFiredOn: now });
  return `scheduled_reminder_rule:${rule.id}`;
};

// ── DCA_EXECUTION_COUNT ──────────────────────────────────────────────────────

const PERIOD_LABELS = { MONTH: "le mois", QUARTER: "le trimestre", YEAR: "l'année" } as const;

const checkDcaCount: PortfolioChecker = async (rule, { settings, accountIds, now }) => {
  const holding = rule.holding;
  if (!holding?.name || rule.minCount === null || rule.dcaPeriod === null) return null;
  if (!accountIds.includes(holding.accountId)) return null;
  const period = previousPeriod(now, rule.dcaPeriod);
  if (period.key === rule.lastCheckedPeriod) return null;
  const rows = await prisma.transaction.findMany({
    where: {
      accountId: { in: accountIds },
      date: { gte: period.start, lt: period.end },
      amountCents: { lt: 0 },
      label: { startsWith: `${holding.name} - `, mode: "insensitive" },
    },
    select: { label: true, amountCents: true, sourceEventType: true },
  });
  const count = countExecutedPurchases(rows, holding.name);
  // The period that was already running when the rule was created is only recorded.
  const fire = rule.lastCheckedPeriod !== null && count < rule.minCount;
  if (fire) {
    const base = `${holding.name} : ${count} achat(s) exécuté(s) sur ${PERIOD_LABELS[rule.dcaPeriod]} ${period.key}, ${rule.minCount} attendu(s) au moins.`;
    await dispatchAlert(settings, "Alerte investissement programmé", withMessage(rule, base));
  }
  await saveState(rule, { lastCheckedPeriod: period.key });
  return fire ? `dca_count_rule:${rule.id}` : null;
};

// ── EXTERNAL_INDICATOR ───────────────────────────────────────────────────────

const checkIndicator: PortfolioChecker = async (rule, { settings }) => {
  if (rule.indicator !== "BTC_MVRV_ZSCORE" || rule.levelsPct.length === 0) return null;
  const value = await fetchBtcMvrvZScore();
  if (value === null) return null; // source unavailable: try again next run
  const { fire, band } = evaluateBands(value, rule.levelsPct, rule.lastLevelIndex);
  if (fire) {
    const levels = ascending(rule.levelsPct);
    const range = band === 0 ? `sous ${number(levels[0])}` : `au-dessus de ${number(levels[band - 1])}`;
    const base = `Le MVRV Z-score du Bitcoin est à ${number(value, 2)}, ${range}.`;
    await dispatchAlert(settings, "Alerte indicateur de marché", withMessage(rule, base));
  }
  if (band !== rule.lastLevelIndex) await saveState(rule, { lastLevelIndex: band });
  return fire ? `external_indicator_rule:${rule.id}` : null;
};

export const PORTFOLIO_CHECKERS = {
  DRAWDOWN_FROM_PEAK: checkDrawdown,
  CATEGORY_SHARE: checkCategoryShare,
  AGGREGATE_BALANCE: checkAggregateBalance,
  SCHEDULED_REMINDER: checkReminder,
  DCA_EXECUTION_COUNT: checkDcaCount,
  EXTERNAL_INDICATOR: checkIndicator,
} as const satisfies Record<string, PortfolioChecker>;
