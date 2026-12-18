import { describe, expect, it } from "vitest";
import { ruleLabel, type AlertRuleRow } from "@/lib/domain/alert-rule-labels";

/**
 * The sentence each alert rule shows on screen - eight kinds, 23 cyclomatic
 * complexity, and until v2.10.5 untestable without rendering an 810-line
 * client component around it. Moving it here is what makes these plain unit
 * tests rather than a DOM.
 *
 * What they pin is what the function is actually for: putting the right NOUN
 * in the sentence. Each kind reads a different field - one an account, one a
 * holding, one a category - and a rule pointing at the wrong one looks
 * entirely normal on screen while describing something else. That is not
 * hypothetical: a deliberate swap of exactly that shape was what proved the
 * rendering harness worth having a few hours earlier.
 */

/** Echoes the key and its values, so an assertion sees both. */
function t(key: string, vars?: Record<string, string | number>): string {
  if (!vars) return key;
  const pairs = Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(",");
  return `${key}(${pairs})`;
}

const ACCOUNT = { id: "acc-1", name: "Courant" };
const HOLDING = { id: "h1", ticker: "IE00B4L5Y983", name: "MSCI World", account: { id: "acc-2", name: "PEA" } };
const CATEGORY = { id: "c1", name: "Alimentation", budgetCents: BigInt(40000) };

function rule(over: Partial<AlertRuleRow> = {}): AlertRuleRow {
  return {
    id: "r1",
    kind: "ACCOUNT_BALANCE",
    active: true,
    message: null,
    balanceThresholdCents: BigInt(50000),
    gainThresholdPct: null,
    gainUnit: null,
    transactionDirection: null,
    account: ACCOUNT,
    holding: null,
    category: null,
    ...over,
  } as AlertRuleRow;
}

describe("each kind names the thing it actually watches", () => {
  it("an account balance names the account and quotes the threshold", () => {
    const label = ruleLabel(rule(), t);
    expect(label).toContain("account=Courant");
    expect(label).toContain("threshold=");
  });

  it("an overdraft names the account and quotes no threshold", () => {
    // The threshold is fixed at 0 and never typed by anyone, so repeating it
    // back would be noise dressed as information.
    const label = ruleLabel(rule({ kind: "ACCOUNT_OVERDRAFT", balanceThresholdCents: BigInt(0) }), t);
    expect(label).toContain("account=Courant");
    expect(label).not.toContain("threshold=");
  });

  it("a holding price names the holding, not the account it sits in", () => {
    const label = ruleLabel(rule({ kind: "HOLDING_PRICE", account: null, holding: HOLDING }), t);
    expect(label).toContain("MSCI World");
    expect(label).not.toContain("Courant");
  });

  it("a budget overrun names the category, not an account", () => {
    const label = ruleLabel(rule({ kind: "BUDGET_OVERRUN", account: null, category: CATEGORY }), t);
    expect(label).toContain("category=Alimentation");
  });

  it("a rebalancing drift names the holding and its tolerance in points", () => {
    const label = ruleLabel(
      rule({ kind: "REBALANCING_DRIFT", account: null, holding: HOLDING, gainThresholdPct: 5 }),
      t
    );
    expect(label).toContain("MSCI World");
    expect(label).toContain("5");
  });
});

describe("an unrealized-gain rule reads its own unit", () => {
  it("quotes a percentage when the threshold is one", () => {
    const label = ruleLabel(
      rule({ kind: "UNREALIZED_GAIN", gainUnit: "PERCENT", gainThresholdPct: 12, balanceThresholdCents: null }),
      t
    );
    expect(label).toContain("12");
  });

  it("quotes an amount when the threshold is one", () => {
    const label = ruleLabel(
      rule({ kind: "UNREALIZED_GAIN", gainUnit: "AMOUNT", gainThresholdPct: null, balanceThresholdCents: BigInt(100000) }),
      t
    );
    expect(label).toContain("1");
  });

  it("says the whole portfolio when no account is attached", () => {
    // accountId null is valid input for this kind alone - it means every
    // investment and crypto account - so the sentence must not fall back to
    // the "?" every other kind uses for a deleted row.
    const whole = ruleLabel(
      rule({ kind: "UNREALIZED_GAIN", account: null, gainUnit: "AMOUNT", balanceThresholdCents: BigInt(100000) }),
      t
    );
    const scoped = ruleLabel(
      rule({ kind: "UNREALIZED_GAIN", gainUnit: "AMOUNT", balanceThresholdCents: BigInt(100000) }),
      t
    );
    expect(whole).not.toEqual(scoped);
  });
});

describe("a row whose target was deleted out from under it", () => {
  it("prints a placeholder rather than crashing or printing undefined", () => {
    // Every FK here is onDelete: Cascade, so this is defensive rather than
    // expected - but "undefined" reaching a notification would be worse than
    // a question mark.
    for (const kind of ["ACCOUNT_BALANCE", "HOLDING_PRICE", "BUDGET_OVERRUN"] as const) {
      const label = ruleLabel(rule({ kind, account: null, holding: null, category: null }), t);
      expect(label).toContain("?");
      expect(label).not.toContain("undefined");
    }
  });
});

describe("the v2.26 kinds name their own target", () => {
  it("a drawdown names the index, or the holding, and its levels", () => {
    expect(ruleLabel(rule({ kind: "DRAWDOWN_FROM_PEAK", marketIndex: "CAC40", levelsPct: [10, 20] }), t)).toBe("ruleDrawdown(target=indexCac40,levels=10 / 20)");
    expect(ruleLabel(rule({ kind: "DRAWDOWN_FROM_PEAK", holding: HOLDING, levelsPct: [15] }), t)).toContain("target=MSCI World");
  });

  it("a share names its category or its basket, and the bounds it has", () => {
    expect(ruleLabel(rule({ kind: "CATEGORY_SHARE", shareCategory: "crypto", minPct: 2, maxPct: 8 }), t)).toBe("ruleShareRange(target=shareCategories.crypto,min=2,max=8)");
    const basket = [{ id: "h1", ticker: "XX0000000001", name: "Gold Fund" }, { id: "h2", ticker: "XX0000000002", name: null }];
    expect(ruleLabel(rule({ kind: "CATEGORY_SHARE", basketHoldings: basket, maxPct: 10 }), t)).toBe("ruleShareMax(target=Gold Fund, XX0000000002,max=10)");
    expect(ruleLabel(rule({ kind: "CATEGORY_SHARE", shareCategory: "savings", minPct: 20, maxPct: null }), t)).toContain("ruleShareMin(");
  });

  it("a combined balance lists its accounts", () => {
    const label = ruleLabel(rule({ kind: "AGGREGATE_BALANCE", accounts: [{ id: "a", name: "Livret A" }, { id: "b", name: "LDDS" }] }), t);
    expect(label).toContain("accounts=Livret A, LDDS");
  });

  it("a reminder gives its day and month, or the PEA, and its lead", () => {
    expect(ruleLabel(rule({ kind: "SCHEDULED_REMINDER", reminderSource: "FIXED_DATE", reminderMonth: 9, reminderDay: 5, leadDays: 3 }), t)).toBe(
      "ruleReminderDate(date=05/09,lead=reminderLead(days=3))",
    );
    expect(ruleLabel(rule({ kind: "SCHEDULED_REMINDER", reminderSource: "PEA_FIFTH_ANNIVERSARY", leadDays: 0 }), t)).toBe("ruleReminderPea(account=Courant,lead=)");
  });

  it("a purchase count names the holding, the count and the period", () => {
    expect(ruleLabel(rule({ kind: "DCA_EXECUTION_COUNT", holding: HOLDING, minCount: 3, dcaPeriod: "QUARTER" }), t)).toBe(
      "ruleDcaCount(ticker=MSCI World,count=3,period=periodQuarter)",
    );
  });

  it("an indicator lists its levels", () => {
    expect(ruleLabel(rule({ kind: "EXTERNAL_INDICATOR", levelsPct: [0, 3, 5, 7] }), t)).toBe("ruleIndicator(levels=0 / 3 / 5 / 7)");
  });
});
