/**
 * How a stored AlertRule reads on screen, one sentence per kind.
 *
 * Split out of components/settings/alert-rules-section.tsx at v2.10.5. It was
 * 23 cyclomatic complexity sitting inside an 810-line client component, which
 * made a pure function reachable only by rendering one - the reason its eight
 * branches had never been tested. It takes the translator as an argument and
 * touches nothing else, so it belongs here.
 */
import { formatCurrency } from "@/lib/utils/format";

type AlertRuleKind =
  | "ACCOUNT_BALANCE"
  | "BUDGET_OVERRUN"
  | "ACCOUNT_OVERDRAFT"
  | "INVESTMENT_VALUE"
  | "HOLDING_PRICE"
  | "UNREALIZED_GAIN"
  | "REBALANCING_DRIFT"
  | "NEW_TRANSACTION"
  | "DRAWDOWN_FROM_PEAK"
  | "CATEGORY_SHARE"
  | "AGGREGATE_BALANCE"
  | "SCHEDULED_REMINDER"
  | "DCA_EXECUTION_COUNT"
  | "EXTERNAL_INDICATOR";

type AlertRuleRow = {
  id: string;
  kind: AlertRuleKind;
  active: boolean;
  message: string | null;
  account: { id: string; name: string } | null;
  balanceThresholdCents: bigint | null;
  category: { id: string; name: string; budgetCents: bigint | null } | null;
  holding: { id: string; ticker: string; name: string | null; account: { id: string; name: string } } | null;
  gainUnit: "PERCENT" | "AMOUNT" | null;
  gainThresholdPct: number | null;
  transactionDirection: "DEBIT" | "CREDIT" | null;
  // The v2.26 kinds' fields (optional: the rows of the earlier kinds in tests
  // and fixtures predate them).
  marketIndex?: "MSCI_WORLD" | "SP500" | "CAC40" | null;
  levelsPct?: number[];
  indicator?: "BTC_MVRV_ZSCORE" | null;
  shareCategory?: string | null;
  minPct?: number | null;
  maxPct?: number | null;
  reminderSource?: "FIXED_DATE" | "PEA_FIFTH_ANNIVERSARY" | null;
  reminderMonth?: number | null;
  reminderDay?: number | null;
  leadDays?: number | null;
  minCount?: number | null;
  dcaPeriod?: "MONTH" | "QUARTER" | "YEAR" | null;
  accounts?: { id: string; name: string }[];
  basketHoldings?: { id: string; ticker: string; name: string | null }[];
};

type Translate = (key: string, vars?: Record<string, string | number>) => string;


export type { AlertRuleKind, AlertRuleRow };

/**
 * A NEW_TRANSACTION rule's direction, where null means both. A lookup rather
 * than a chained ternary so the null case is written down beside the other
 * two instead of being whatever is left over.
 */
const DIRECTION_KEYS = {
  DEBIT: "directionDebit",
  CREDIT: "directionCredit",
  BOTH: "directionBoth",
} as const;


// The same three fallbacks were spelled out inline at every case below, which
// is most of what made this function's measured complexity outweigh its length:
// each `??` is a branch. Naming them reads better than repeating them and drops
// roughly a third of the branches. "?" is the placeholder for a target whose row
// was deleted out from under the rule - the FK is onDelete: Cascade, so this is
// defensive rather than expected.
const accountName = (rule: AlertRuleRow) => rule.account?.name ?? "?";
const holdingName = (rule: AlertRuleRow) => rule.holding?.name ?? rule.holding?.ticker ?? "?";
const thresholdAmount = (rule: AlertRuleRow) => formatCurrency(rule.balanceThresholdCents ?? BigInt(0));

const INDEX_KEYS = { MSCI_WORLD: "indexMsciWorld", SP500: "indexSp500", CAC40: "indexCac40" } as const;
const PERIOD_KEYS = { MONTH: "periodMonth", QUARTER: "periodQuarter", YEAR: "periodYear" } as const;
const levels = (rule: AlertRuleRow) => (rule.levelsPct ?? []).join(" / ");

function shareTarget(rule: AlertRuleRow, t: Translate): string {
  if (rule.shareCategory) return t("shareCategories." + rule.shareCategory);
  const names = (rule.basketHoldings ?? []).map((h) => h.name ?? h.ticker);
  return names.length > 0 ? names.join(", ") : "?";
}

function shareLabel(rule: AlertRuleRow, t: Translate): string {
  const target = shareTarget(rule, t);
  const min = rule.minPct ?? null;
  const max = rule.maxPct ?? null;
  if (min !== null && max !== null) return t("ruleShareRange", { target, min, max });
  return min !== null ? t("ruleShareMin", { target, min }) : t("ruleShareMax", { target, max: max ?? 0 });
}

const twoDigits = (n: number) => String(n).padStart(2, "0");

function reminderLabel(rule: AlertRuleRow, t: Translate): string {
  const lead = rule.leadDays ? t("reminderLead", { days: rule.leadDays }) : "";
  if (rule.reminderSource === "PEA_FIFTH_ANNIVERSARY") return t("ruleReminderPea", { account: accountName(rule), lead });
  const date = twoDigits(rule.reminderDay ?? 1) + "/" + twoDigits(rule.reminderMonth ?? 1);
  return t("ruleReminderDate", { date, lead });
}

function drawdownLabel(rule: AlertRuleRow, t: Translate): string {
  const target = rule.marketIndex ? t(INDEX_KEYS[rule.marketIndex]) : holdingName(rule);
  return t("ruleDrawdown", { target, levels: levels(rule) });
}

function aggregateLabel(rule: AlertRuleRow, t: Translate): string {
  const names = (rule.accounts ?? []).map((a) => a.name);
  return t("ruleAggregateBalance", { accounts: names.length > 0 ? names.join(", ") : "?", threshold: thresholdAmount(rule) });
}

function dcaLabel(rule: AlertRuleRow, t: Translate): string {
  return t("ruleDcaCount", { ticker: holdingName(rule), count: rule.minCount ?? 0, period: t(PERIOD_KEYS[rule.dcaPeriod ?? "MONTH"]) });
}

function indicatorLabel(rule: AlertRuleRow, t: Translate): string {
  return t("ruleIndicator", { levels: levels(rule) });
}

function accountBalanceLabel(rule: AlertRuleRow, t: Translate): string {
  return t("ruleAccountBalance", { account: accountName(rule), threshold: thresholdAmount(rule) });
}

function overdraftLabel(rule: AlertRuleRow, t: Translate): string {
  return t("ruleAccountOverdraft", { account: accountName(rule) });
}

function investmentValueLabel(rule: AlertRuleRow, t: Translate): string {
  return t("ruleInvestmentValue", { account: accountName(rule), threshold: thresholdAmount(rule) });
}

function holdingPriceLabel(rule: AlertRuleRow, t: Translate): string {
  return t("ruleHoldingPrice", { ticker: holdingName(rule), threshold: thresholdAmount(rule) });
}

function driftLabel(rule: AlertRuleRow, t: Translate): string {
  return t("ruleRebalancingDrift", { ticker: holdingName(rule), threshold: (rule.gainThresholdPct ?? 0) + " pts" });
}

function unrealizedGainLabel(rule: AlertRuleRow, t: Translate): string {
  const threshold = rule.gainUnit === "PERCENT" ? (rule.gainThresholdPct ?? 0) + " %" : thresholdAmount(rule);
  return t("ruleUnrealizedGain", { scope: rule.account?.name ?? t("gainAllAccounts"), threshold });
}

function newTransactionLabel(rule: AlertRuleRow, t: Translate): string {
  const scope = rule.account?.name ?? t("newTransactionAllAccounts");
  const direction = t(DIRECTION_KEYS[rule.transactionDirection ?? "BOTH"]);
  if (rule.balanceThresholdCents === null) return t("ruleNewTransaction", { scope, direction });
  return t("ruleNewTransactionWithMinimum", { scope, direction, minimum: formatCurrency(rule.balanceThresholdCents) });
}

function budgetOverrunLabel(rule: AlertRuleRow, t: Translate): string {
  return t("ruleBudgetOverrun", { category: rule.category?.name ?? "?" });
}

// One function per kind, looked up rather than switched on: a switch over 14
// kinds was a function whose complexity grew with every kind added.
const LABELS: Record<AlertRuleKind, (rule: AlertRuleRow, t: Translate) => string> = {
  ACCOUNT_BALANCE: accountBalanceLabel,
  ACCOUNT_OVERDRAFT: overdraftLabel,
  INVESTMENT_VALUE: investmentValueLabel,
  HOLDING_PRICE: holdingPriceLabel,
  REBALANCING_DRIFT: driftLabel,
  UNREALIZED_GAIN: unrealizedGainLabel,
  NEW_TRANSACTION: newTransactionLabel,
  BUDGET_OVERRUN: budgetOverrunLabel,
  DRAWDOWN_FROM_PEAK: drawdownLabel,
  CATEGORY_SHARE: shareLabel,
  AGGREGATE_BALANCE: aggregateLabel,
  SCHEDULED_REMINDER: reminderLabel,
  DCA_EXECUTION_COUNT: dcaLabel,
  EXTERNAL_INDICATOR: indicatorLabel,
};

/** The sentence a rule shows in the list; an unknown kind reads as a budget rule, as before. */
export function ruleLabel(rule: AlertRuleRow, t: Translate): string {
  return (LABELS[rule.kind] ?? budgetOverrunLabel)(rule, t);
}
