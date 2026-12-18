// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

// v2.26: the six new kinds' form fields. What is pinned is the contract with
// lib/domain/alert-rule-forms.ts: the field names it reads, the defaults, and
// that an edit shows the fixed target and only the editable figures.
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, vars?: Record<string, unknown>) =>
    vars ? `${key}(${Object.values(vars).join("|")})` : key,
}));

import { useTranslations } from "next-intl";
import { PortfolioRuleFields } from "@/components/settings/portfolio-rule-fields";
import type { AlertRuleRow } from "@/lib/domain/alert-rule-labels";

const HOLDINGS = [
  { id: "h1", ticker: "XX0000000001", name: "World Fund", accountName: "PEA", targetPct: null },
  { id: "h2", ticker: "XX0000000002", name: null, accountName: "CTO", targetPct: null },
];
const ACCOUNTS = [{ id: "a1", name: "Livret A" }, { id: "a2", name: "LDDS" }];
const INVESTMENT = [
  { id: "pea", name: "Mon PEA", investmentSubtype: "PEA", holdings: [] },
  { id: "cto", name: "Mon CTO", investmentSubtype: "CTO", holdings: [] },
];

function show(kind: Parameters<typeof PortfolioRuleFields>[0]["kind"], rule?: Partial<AlertRuleRow>) {
  function Harness() {
    const t = useTranslations("settings.alertRules");
    return (
      <form>
        <PortfolioRuleFields
          kind={kind}
          isEdit={!!rule}
          rule={rule as AlertRuleRow | undefined}
          allAccounts={ACCOUNTS}
          investmentAccounts={INVESTMENT}
          holdings={HOLDINGS}
          t={t}
        />
        <input name="message" defaultValue="" />
      </form>
    );
  }
  const { container } = render(<Harness />);
  const form = container.querySelector("form")!;
  return { form, field: (name: string) => form.querySelector(`[name="${name}"]`) as HTMLInputElement | HTMLSelectElement | null };
}

afterEach(cleanup);

describe("creating", () => {
  it("a drawdown starts on an index with 10, 20, 30", () => {
    const { field, form } = show("DRAWDOWN_FROM_PEAK");
    expect(field("marketIndex")?.value).toBe("MSCI_WORLD");
    expect(field("levels")?.value).toBe("10, 20, 30");
    expect(field("holdingId")).toBeNull();
    fireEvent.change(form.querySelector("select")!, { target: { value: "holding" } });
    expect(field("marketIndex")).toBeNull();
    expect(field("holdingId")).not.toBeNull();
  });

  it("a share offers a basket of holdings only once picked", () => {
    const { field, form } = show("CATEGORY_SHARE");
    expect(field("shareCategory")?.value).toBe("crypto");
    expect(form.querySelectorAll('input[name="basketHoldingIds"]')).toHaveLength(0);
    fireEvent.change(field("shareCategory")!, { target: { value: "" } });
    expect(form.querySelectorAll('input[name="basketHoldingIds"]')).toHaveLength(2);
  });

  it("a combined balance lists every account as a checkbox", () => {
    const { form } = show("AGGREGATE_BALANCE");
    const boxes = [...form.querySelectorAll<HTMLInputElement>('input[name="accountIds"]')].map((b) => b.value);
    expect(boxes).toEqual(["a1", "a2"]);
  });

  it("a reminder template fills the date and an empty message", () => {
    const { field, form } = show("SCHEDULED_REMINDER");
    const template = [...form.querySelectorAll("select")].find((s) => !s.name && s.querySelector('option[value="taxBalance"]'))!;
    fireEvent.change(template, { target: { value: "taxBalance" } });
    expect(field("reminderMonth")?.value).toBe("9");
    expect(field("reminderDay")?.value).toBe("15");
    expect(field("message")?.value).toBe("reminderTemplates.taxBalanceMessage");
  });

  it("a PEA reminder offers PEAs only", () => {
    const { field } = show("SCHEDULED_REMINDER");
    fireEvent.change(field("reminderSource")!, { target: { value: "PEA_FIFTH_ANNIVERSARY" } });
    const options = [...(field("accountId") as HTMLSelectElement).options].map((o) => o.value);
    expect(options).toEqual(["", "pea"]);
  });

  it("a purchase count offers only holdings with a name to match", () => {
    const { field } = show("DCA_EXECUTION_COUNT");
    const options = [...(field("holdingId") as HTMLSelectElement).options].map((o) => o.value);
    expect(options).toEqual(["", "h1"]);
    expect(field("dcaPeriod")?.value).toBe("MONTH");
  });

  it("an indicator sends the MVRV Z-score with 0, 3, 5, 7", () => {
    const { field } = show("EXTERNAL_INDICATOR");
    expect(field("indicator")?.value).toBe("BTC_MVRV_ZSCORE");
    expect(field("levels")?.value).toBe("0, 3, 5, 7");
  });
});

describe("editing keeps the target and shows the stored figures", () => {
  it("a drawdown on a holding", () => {
    const { field, form } = show("DRAWDOWN_FROM_PEAK", { holding: { id: "h1", ticker: "XX0000000001", name: "World Fund", account: { id: "x", name: "PEA" } }, levelsPct: [12, 24] });
    expect(form.textContent).toContain("World Fund");
    expect(field("levels")?.value).toBe("12, 24");
    expect(field("holdingId")).toBeNull();
  });

  it("a share's bounds", () => {
    const { field } = show("CATEGORY_SHARE", { shareCategory: "crypto", minPct: null, maxPct: 7 });
    expect(field("maxPct")?.value).toBe("7");
    expect(field("minPct")?.value).toBe("");
    expect(field("shareCategory")).toBeNull();
  });

  it("a combined balance's threshold", () => {
    const { field, form } = show("AGGREGATE_BALANCE", { accounts: ACCOUNTS, balanceThresholdCents: BigInt(123_400) });
    expect(form.textContent).toContain("Livret A, LDDS");
    expect(field("balanceThreshold")?.value).toBe("1234.00");
  });

  it("a dated reminder's day, month and lead", () => {
    const { field } = show("SCHEDULED_REMINDER", { reminderSource: "FIXED_DATE", reminderMonth: 5, reminderDay: 20, leadDays: 4 });
    expect(field("reminderMonth")?.value).toBe("5");
    expect(field("reminderDay")?.value).toBe("20");
    expect(field("leadDays")?.value).toBe("4");
  });

  it("a purchase count's figures", () => {
    const { field } = show("DCA_EXECUTION_COUNT", { holding: { id: "h1", ticker: "XX0000000001", name: "World Fund", account: { id: "x", name: "PEA" } }, minCount: 3, dcaPeriod: "YEAR" });
    expect(field("minCount")?.value).toBe("3");
    expect(field("dcaPeriod")?.value).toBe("YEAR");
  });
});
