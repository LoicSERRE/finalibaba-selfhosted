/**
 * Reading the create and edit forms of the six v2.26 AlertRule kinds, with no
 * I/O: lib/actions/alert-rules.ts checks the targets belong to the viewer and
 * writes. Everything here is untrusted input (a Server Action is a public
 * endpoint), so every number is bounded and every enum checked against its
 * list, whatever the form offered.
 */

export const PORTFOLIO_RULE_KINDS = [
  "DRAWDOWN_FROM_PEAK",
  "CATEGORY_SHARE",
  "AGGREGATE_BALANCE",
  "SCHEDULED_REMINDER",
  "DCA_EXECUTION_COUNT",
  "EXTERNAL_INDICATOR",
] as const;
export type PortfolioRuleKind = (typeof PORTFOLIO_RULE_KINDS)[number];

export const MARKET_INDICES = ["MSCI_WORLD", "SP500", "CAC40"] as const;
/** The dashboard's allocation keys a CATEGORY_SHARE rule can watch. */
export const SHARE_CATEGORIES = ["cash", "savings", "investments", "crypto", "realEstate", "auto", "employeeSavings", "companies"] as const;
export const DCA_PERIODS = ["MONTH", "QUARTER", "YEAR"] as const;
export const DEFAULT_DRAWDOWN_LEVELS = [10, 20, 30];
export const DEFAULT_MVRV_LEVELS = [0, 3, 5, 7];

const MAX_LEVELS = 10;
const MAX_GROUPED = 50;

export function isPortfolioRuleKind(kind: string): kind is PortfolioRuleKind {
  return (PORTFOLIO_RULE_KINDS as readonly string[]).includes(kind);
}

const text = (formData: FormData, name: string) => ((formData.get(name) as string | null) ?? "").trim();
const ids = (formData: FormData, name: string) => [...new Set(formData.getAll(name).map(String).filter(Boolean))];

// Not generic on purpose: lizard drops a `<T extends ...>` function from its
// count (scripts/lizard-blind-spots.py), so callers narrow the result.
function oneOf(value: string, list: readonly string[]): string | null {
  return list.includes(value) ? value : null;
}

function integer(raw: string, min: number, max: number, error: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(error);
  return value;
}

/** A percentage field: null when blank, else a number within [0, 100]. */
function optionalPct(raw: string): number | null {
  if (!raw) return null;
  const value = Number(raw.replace(",", "."));
  if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error("Pourcentage entre 0 et 100 attendu.");
  return value;
}

/**
 * "10, 20, 30" to a sorted, deduplicated list: commas, semicolons or spaces
 * separate, a dot marks decimals ("2.5"). Drawdown levels are % between 0 and
 * 100 excluded; an indicator's are any finite numbers.
 */
export function parseLevels(raw: string, kind: "DRAWDOWN_FROM_PEAK" | "EXTERNAL_INDICATOR"): number[] {
  const parts = raw.split(/[,;\s]+/).filter(Boolean);
  const levels = [...new Set(parts.map(Number))].sort((a, b) => a - b);
  const valid = levels.every((l) => Number.isFinite(l) && (kind === "EXTERNAL_INDICATOR" || (l > 0 && l < 100)));
  if (levels.length === 0 || levels.length > MAX_LEVELS || !valid) {
    throw new Error(kind === "DRAWDOWN_FROM_PEAK" ? "Paliers en % entre 0 et 100 attendus." : "Niveaux numériques attendus.");
  }
  return levels;
}

function minMax(formData: FormData): { minPct: number | null; maxPct: number | null } {
  const minPct = optionalPct(text(formData, "minPct"));
  const maxPct = optionalPct(text(formData, "maxPct"));
  if (minPct === null && maxPct === null) throw new Error("Minimum ou maximum requis.");
  if (minPct !== null && maxPct !== null && minPct > maxPct) throw new Error("Le minimum dépasse le maximum.");
  return { minPct, maxPct };
}

/** What createAlertRule writes, plus the grouped targets to check and connect. */
export interface ParsedPortfolioRule {
  data: {
    kind: PortfolioRuleKind;
    message: string | null;
    accountId?: string;
    holdingId?: string;
    balanceThresholdCents?: bigint;
    marketIndex?: (typeof MARKET_INDICES)[number];
    levelsPct?: number[];
    indicator?: "BTC_MVRV_ZSCORE";
    shareCategory?: string;
    minPct?: number | null;
    maxPct?: number | null;
    reminderSource?: "FIXED_DATE" | "PEA_FIFTH_ANNIVERSARY";
    reminderMonth?: number;
    reminderDay?: number;
    leadDays?: number;
    minCount?: number;
    dcaPeriod?: (typeof DCA_PERIODS)[number];
  };
  accountIds: string[];
  basketHoldingIds: string[];
}

type Parser = (formData: FormData, message: string | null, parseCents: (raw: string) => bigint) => ParsedPortfolioRule;

const single = (data: ParsedPortfolioRule["data"]): ParsedPortfolioRule => ({ data, accountIds: [], basketHoldingIds: [] });

const parseDrawdown: Parser = (formData, message) => {
  const holdingId = text(formData, "holdingId");
  const marketIndex = oneOf(text(formData, "marketIndex"), MARKET_INDICES) as (typeof MARKET_INDICES)[number] | null;
  if (!holdingId && !marketIndex) throw new Error("Position ou indice requis.");
  const levelsPct = parseLevels(text(formData, "levels"), "DRAWDOWN_FROM_PEAK");
  return single({ kind: "DRAWDOWN_FROM_PEAK", message, levelsPct, ...(holdingId ? { holdingId } : { marketIndex: marketIndex! }) });
};

const parseCategoryShare: Parser = (formData, message) => {
  const shareCategory = oneOf(text(formData, "shareCategory"), SHARE_CATEGORIES);
  const basketHoldingIds = shareCategory ? [] : ids(formData, "basketHoldingIds");
  if (!shareCategory && basketHoldingIds.length === 0) throw new Error("Catégorie ou positions requises.");
  if (basketHoldingIds.length > MAX_GROUPED) throw new Error("Trop de positions.");
  return { data: { kind: "CATEGORY_SHARE", message, shareCategory: shareCategory ?? undefined, ...minMax(formData) }, accountIds: [], basketHoldingIds };
};

const parseAggregate: Parser = (formData, message, parseCents) => {
  const accountIds = ids(formData, "accountIds");
  const thresholdRaw = text(formData, "balanceThreshold");
  if (accountIds.length === 0 || !thresholdRaw) throw new Error("Comptes et seuil requis.");
  if (accountIds.length > MAX_GROUPED) throw new Error("Trop de comptes.");
  return { data: { kind: "AGGREGATE_BALANCE", message, balanceThresholdCents: parseCents(thresholdRaw) }, accountIds, basketHoldingIds: [] };
};

function leadDays(formData: FormData): number {
  const raw = text(formData, "leadDays");
  return raw ? integer(raw, 0, 90, "Délai entre 0 et 90 jours attendu.") : 0;
}

const parseReminder: Parser = (formData, message) => {
  if (text(formData, "reminderSource") === "PEA_FIFTH_ANNIVERSARY") {
    const accountId = text(formData, "accountId");
    if (!accountId) throw new Error("PEA requis.");
    return single({ kind: "SCHEDULED_REMINDER", message, reminderSource: "PEA_FIFTH_ANNIVERSARY", accountId, leadDays: leadDays(formData) });
  }
  const reminderMonth = integer(text(formData, "reminderMonth"), 1, 12, "Mois entre 1 et 12 attendu.");
  const reminderDay = integer(text(formData, "reminderDay"), 1, 31, "Jour entre 1 et 31 attendu.");
  return single({ kind: "SCHEDULED_REMINDER", message, reminderSource: "FIXED_DATE", reminderMonth, reminderDay, leadDays: leadDays(formData) });
};

const parseDca: Parser = (formData, message) => {
  const holdingId = text(formData, "holdingId");
  const dcaPeriod = oneOf(text(formData, "dcaPeriod"), DCA_PERIODS) as (typeof DCA_PERIODS)[number] | null;
  if (!holdingId || !dcaPeriod) throw new Error("Position et période requises.");
  const minCount = integer(text(formData, "minCount"), 1, 400, "Nombre d'achats entre 1 et 400 attendu.");
  return single({ kind: "DCA_EXECUTION_COUNT", message, holdingId, dcaPeriod, minCount });
};

const parseIndicator: Parser = (formData, message) => {
  if (text(formData, "indicator") !== "BTC_MVRV_ZSCORE") throw new Error("Indicateur inconnu.");
  return single({ kind: "EXTERNAL_INDICATOR", message, indicator: "BTC_MVRV_ZSCORE", levelsPct: parseLevels(text(formData, "levels"), "EXTERNAL_INDICATOR") });
};

const PARSERS: Record<PortfolioRuleKind, Parser> = {
  DRAWDOWN_FROM_PEAK: parseDrawdown,
  CATEGORY_SHARE: parseCategoryShare,
  AGGREGATE_BALANCE: parseAggregate,
  SCHEDULED_REMINDER: parseReminder,
  DCA_EXECUTION_COUNT: parseDca,
  EXTERNAL_INDICATOR: parseIndicator,
};

export function parsePortfolioRule(
  kind: PortfolioRuleKind,
  formData: FormData,
  message: string | null,
  parseCents: (raw: string) => bigint,
): ParsedPortfolioRule {
  return PARSERS[kind](formData, message, parseCents);
}

/** The stored fields an edit compares against. */
export interface PortfolioRuleCurrent {
  kind: string;
  levelsPct: number[];
  minPct: number | null;
  maxPct: number | null;
  balanceThresholdCents: bigint | null;
  reminderMonth: number | null;
  reminderDay: number | null;
  reminderSource: string | null;
  leadDays: number | null;
  minCount: number | null;
  dcaPeriod: string | null;
}

const sameLevels = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((l, i) => l === b[i]);

/**
 * An edit keeps the target (account, holding, index, category, basket) and
 * changes the figures; a figure that changed drops the rule's stored state,
 * so its next check records the new situation instead of firing on a level
 * or a range the user never saw it reach.
 */
export function portfolioRuleUpdate(
  current: PortfolioRuleCurrent,
  formData: FormData,
  parseCents: (raw: string) => bigint,
): Record<string, unknown> {
  switch (current.kind) {
    case "DRAWDOWN_FROM_PEAK":
    case "EXTERNAL_INDICATOR": {
      const levelsPct = parseLevels(text(formData, "levels"), current.kind);
      return sameLevels(levelsPct, current.levelsPct) ? {} : { levelsPct, lastLevelIndex: null };
    }
    case "CATEGORY_SHARE": {
      const { minPct, maxPct } = minMax(formData);
      return minPct === current.minPct && maxPct === current.maxPct ? {} : { minPct, maxPct, lastShareState: null };
    }
    case "AGGREGATE_BALANCE": {
      const raw = text(formData, "balanceThreshold");
      const cents = raw ? parseCents(raw) : null;
      return cents === null || cents === current.balanceThresholdCents ? {} : { balanceThresholdCents: cents, balanceLastAbove: null };
    }
    case "SCHEDULED_REMINDER":
      return reminderUpdate(current, formData);
    case "DCA_EXECUTION_COUNT":
      return dcaUpdate(current, formData);
    default:
      return {};
  }
}

// lastFiredOn is kept: a reminder already sent for this occurrence is not
// sent again, and a moved date is a new occurrence it was never sent for.
function reminderUpdate(current: PortfolioRuleCurrent, formData: FormData): Record<string, unknown> {
  const update: Record<string, unknown> = { leadDays: leadDays(formData) };
  if (current.reminderSource === "FIXED_DATE") {
    update.reminderMonth = integer(text(formData, "reminderMonth"), 1, 12, "Mois entre 1 et 12 attendu.");
    update.reminderDay = integer(text(formData, "reminderDay"), 1, 31, "Jour entre 1 et 31 attendu.");
  }
  return update;
}

function dcaUpdate(current: PortfolioRuleCurrent, formData: FormData): Record<string, unknown> {
  const minCount = integer(text(formData, "minCount"), 1, 400, "Nombre d'achats entre 1 et 400 attendu.");
  const dcaPeriod = oneOf(text(formData, "dcaPeriod"), DCA_PERIODS) ?? current.dcaPeriod;
  // A new period length starts over from the period that is running now.
  return dcaPeriod === current.dcaPeriod ? { minCount } : { minCount, dcaPeriod, lastCheckedPeriod: null };
}
