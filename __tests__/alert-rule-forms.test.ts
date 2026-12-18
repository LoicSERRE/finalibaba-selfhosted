import { describe, expect, it } from "vitest";
import { parseLevels, parsePortfolioRule, portfolioRuleUpdate, type PortfolioRuleCurrent } from "@/lib/domain/alert-rule-forms";

// v2.26: reading the six new kinds' forms. A Server Action is a public
// endpoint, so what matters is what gets refused. Fictional values only.
const cents = (raw: string) => BigInt(Math.round(Number(raw) * 100));

function form(fields: Record<string, string | string[]>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const v of Array.isArray(value) ? value : [value]) fd.append(key, v);
  }
  return fd;
}

const parse = (kind: Parameters<typeof parsePortfolioRule>[0], fields: Record<string, string | string[]>) =>
  parsePortfolioRule(kind, form(fields), null, cents);

describe("parseLevels", () => {
  it("sorts and deduplicates, whatever the separator", () => {
    expect(parseLevels("30, 10;20 10", "DRAWDOWN_FROM_PEAK")).toEqual([10, 20, 30]);
    expect(parseLevels("-0.5, 2.5", "EXTERNAL_INDICATOR")).toEqual([-0.5, 2.5]);
  });

  it("refuses a drawdown outside ]0, 100[, an empty list and text", () => {
    expect(() => parseLevels("0, 10", "DRAWDOWN_FROM_PEAK")).toThrow();
    expect(() => parseLevels("100", "DRAWDOWN_FROM_PEAK")).toThrow();
    expect(() => parseLevels("", "EXTERNAL_INDICATOR")).toThrow();
    expect(() => parseLevels("abc", "EXTERNAL_INDICATOR")).toThrow();
  });

  it("caps the number of levels", () => {
    expect(() => parseLevels("1 2 3 4 5 6 7 8 9 10 11", "DRAWDOWN_FROM_PEAK")).toThrow();
  });
});

describe("parsePortfolioRule", () => {
  it("reads a drawdown on an index, and refuses an unknown index", () => {
    expect(parse("DRAWDOWN_FROM_PEAK", { marketIndex: "SP500", levels: "10, 20" }).data).toMatchObject({ marketIndex: "SP500", levelsPct: [10, 20] });
    expect(() => parse("DRAWDOWN_FROM_PEAK", { marketIndex: "NIKKEI", levels: "10" })).toThrow();
  });

  it("prefers the holding when one is given", () => {
    const { data } = parse("DRAWDOWN_FROM_PEAK", { holdingId: "h1", marketIndex: "SP500", levels: "10" });
    expect(data.holdingId).toBe("h1");
    expect(data.marketIndex).toBeUndefined();
  });

  it("reads a category share, and a basket only when no category is picked", () => {
    expect(parse("CATEGORY_SHARE", { shareCategory: "crypto", maxPct: "5", basketHoldingIds: ["h1"] })).toMatchObject({
      data: { shareCategory: "crypto", minPct: null, maxPct: 5 },
      basketHoldingIds: [],
    });
    expect(parse("CATEGORY_SHARE", { shareCategory: "", minPct: "2", basketHoldingIds: ["h1", "h2", "h1"] }).basketHoldingIds).toEqual(["h1", "h2"]);
  });

  it("refuses a share with no bound, an inverted range or a value past 100 %", () => {
    expect(() => parse("CATEGORY_SHARE", { shareCategory: "crypto" })).toThrow();
    expect(() => parse("CATEGORY_SHARE", { shareCategory: "crypto", minPct: "8", maxPct: "3" })).toThrow();
    expect(() => parse("CATEGORY_SHARE", { shareCategory: "crypto", maxPct: "120" })).toThrow();
  });

  it("treats an unknown category as no category, so it needs a basket", () => {
    expect(() => parse("CATEGORY_SHARE", { shareCategory: "lottery", maxPct: "5" })).toThrow();
  });

  it("reads a combined balance over several accounts", () => {
    expect(parse("AGGREGATE_BALANCE", { accountIds: ["a1", "a2"], balanceThreshold: "1000" })).toMatchObject({
      data: { balanceThresholdCents: BigInt(100_000) },
      accountIds: ["a1", "a2"],
    });
    expect(() => parse("AGGREGATE_BALANCE", { balanceThreshold: "1000" })).toThrow();
  });

  it("reads a dated reminder and bounds its day, month and lead", () => {
    expect(parse("SCHEDULED_REMINDER", { reminderSource: "FIXED_DATE", reminderMonth: "5", reminderDay: "2", leadDays: "7" }).data).toMatchObject({
      reminderSource: "FIXED_DATE", reminderMonth: 5, reminderDay: 2, leadDays: 7,
    });
    expect(() => parse("SCHEDULED_REMINDER", { reminderMonth: "13", reminderDay: "2" })).toThrow();
    expect(() => parse("SCHEDULED_REMINDER", { reminderMonth: "5", reminderDay: "0" })).toThrow();
    expect(() => parse("SCHEDULED_REMINDER", { reminderMonth: "5", reminderDay: "2", leadDays: "365" })).toThrow();
  });

  it("reads a PEA reminder from its account alone", () => {
    expect(parse("SCHEDULED_REMINDER", { reminderSource: "PEA_FIFTH_ANNIVERSARY", accountId: "pea" }).data).toMatchObject({
      reminderSource: "PEA_FIFTH_ANNIVERSARY", accountId: "pea", leadDays: 0,
    });
  });

  it("reads a purchase count and refuses a fractional or unknown period", () => {
    expect(parse("DCA_EXECUTION_COUNT", { holdingId: "h1", minCount: "4", dcaPeriod: "QUARTER" }).data).toMatchObject({ minCount: 4, dcaPeriod: "QUARTER" });
    expect(() => parse("DCA_EXECUTION_COUNT", { holdingId: "h1", minCount: "1.5", dcaPeriod: "MONTH" })).toThrow();
    expect(() => parse("DCA_EXECUTION_COUNT", { holdingId: "h1", minCount: "1", dcaPeriod: "WEEK" })).toThrow();
  });

  it("knows only the MVRV Z-score as an indicator", () => {
    expect(parse("EXTERNAL_INDICATOR", { indicator: "BTC_MVRV_ZSCORE", levels: "0, 3" }).data.levelsPct).toEqual([0, 3]);
    expect(() => parse("EXTERNAL_INDICATOR", { indicator: "FEAR_GREED", levels: "0" })).toThrow();
  });
});

describe("portfolioRuleUpdate", () => {
  const current = (over: Partial<PortfolioRuleCurrent>): PortfolioRuleCurrent => ({
    kind: "DRAWDOWN_FROM_PEAK", levelsPct: [10, 20], minPct: null, maxPct: null, balanceThresholdCents: null,
    reminderMonth: null, reminderDay: null, reminderSource: null, leadDays: null, minCount: null, dcaPeriod: null, ...over,
  });

  it("drops the stored band only when the levels changed", () => {
    expect(portfolioRuleUpdate(current({}), form({ levels: "20, 10" }), cents)).toEqual({});
    expect(portfolioRuleUpdate(current({}), form({ levels: "15" }), cents)).toEqual({ levelsPct: [15], lastLevelIndex: null });
  });

  it("drops the share state when the range moved", () => {
    const share = current({ kind: "CATEGORY_SHARE", maxPct: 5 });
    expect(portfolioRuleUpdate(share, form({ maxPct: "5" }), cents)).toEqual({});
    expect(portfolioRuleUpdate(share, form({ maxPct: "6" }), cents)).toEqual({ minPct: null, maxPct: 6, lastShareState: null });
  });

  it("re-baselines a combined balance on a new threshold", () => {
    const aggregate = current({ kind: "AGGREGATE_BALANCE", balanceThresholdCents: BigInt(100_000) });
    expect(portfolioRuleUpdate(aggregate, form({ balanceThreshold: "1500" }), cents)).toEqual({ balanceThresholdCents: BigInt(150_000), balanceLastAbove: null });
  });

  it("moves a dated reminder but leaves a PEA's date alone", () => {
    const fixed = current({ kind: "SCHEDULED_REMINDER", reminderSource: "FIXED_DATE", reminderMonth: 1, reminderDay: 2 });
    expect(portfolioRuleUpdate(fixed, form({ reminderMonth: "9", reminderDay: "15", leadDays: "3" }), cents)).toEqual({ leadDays: 3, reminderMonth: 9, reminderDay: 15 });
    const pea = current({ kind: "SCHEDULED_REMINDER", reminderSource: "PEA_FIFTH_ANNIVERSARY" });
    expect(portfolioRuleUpdate(pea, form({ reminderMonth: "9", reminderDay: "15" }), cents)).toEqual({ leadDays: 0 });
  });

  it("restarts the period count when the period length changes", () => {
    const dca = current({ kind: "DCA_EXECUTION_COUNT", minCount: 1, dcaPeriod: "MONTH" });
    expect(portfolioRuleUpdate(dca, form({ minCount: "2", dcaPeriod: "MONTH" }), cents)).toEqual({ minCount: 2 });
    expect(portfolioRuleUpdate(dca, form({ minCount: "3", dcaPeriod: "QUARTER" }), cents)).toEqual({ minCount: 3, dcaPeriod: "QUARTER", lastCheckedPeriod: null });
  });
});
