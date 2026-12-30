import { beforeEach, describe, expect, it, vi } from "vitest";

// v2.26 kinds through checkCustomAlertRules: what each reads, when it notifies
// and what state it stores. The decisions themselves are covered in
// alert-rule-kinds.test.ts; these pin the wiring. Fictional figures only.
const { findManyMock, updateMock, dispatchMock, txFindManyMock, closesMock, mvrvMock, portfolioMock } = vi.hoisted(() => ({
  findManyMock: vi.fn(),
  updateMock: vi.fn(),
  dispatchMock: vi.fn(),
  txFindManyMock: vi.fn(),
  closesMock: vi.fn(),
  mvrvMock: vi.fn(),
  portfolioMock: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  prisma: { alertRule: { findMany: findManyMock, update: updateMock }, transaction: { findMany: txFindManyMock } },
}));
vi.mock("@/lib/auth-context", () => ({ writableAccountIds: async () => ["acc-1", "acc-2", "acc-company"] }));
vi.mock("@/lib/services/notifications", () => ({ dispatchAlert: dispatchMock }));
vi.mock("@/lib/services/market-indicators", () => ({ dailyCloses: closesMock, fetchBtcMvrvZScore: mvrvMock }));
vi.mock("@/lib/services/net-worth", () => ({ computePortfolio: portfolioMock }));

import { checkCustomAlertRules } from "@/lib/services/alerts/custom-rules";

const SETTINGS = { userId: "user-a" } as never;
const Decimal = (n: number) => ({ toString: () => String(n) });

function rule(over: Record<string, unknown>) {
  return {
    id: "r1", message: null, account: null, holding: null, category: null, accounts: [], basketHoldings: [],
    balanceThresholdCents: null, balanceLastAbove: null, levelsPct: [], lastLevelIndex: null, marketIndex: null,
    indicator: null, shareCategory: null, minPct: null, maxPct: null, lastShareState: null, reminderSource: null,
    reminderMonth: null, reminderDay: null, leadDays: null, lastFiredOn: null, minCount: null, dcaPeriod: null,
    lastCheckedPeriod: null, ...over,
  };
}

const run = (...rules: Record<string, unknown>[]) => {
  findManyMock.mockResolvedValue(rules);
  return checkCustomAlertRules(SETTINGS, ["acc-1", "acc-2"]);
};
const stored = () => updateMock.mock.calls.map((c) => c[0].data);
const body = () => dispatchMock.mock.calls[0]?.[2] as string;

beforeEach(() => {
  vi.useRealTimers();
  for (const m of [findManyMock, updateMock, dispatchMock, txFindManyMock, closesMock, mvrvMock, portfolioMock]) m.mockReset();
  updateMock.mockResolvedValue({});
  dispatchMock.mockResolvedValue(undefined);
  txFindManyMock.mockResolvedValue([]);
  portfolioMock.mockResolvedValue({ result: { allocationRaw: { crypto: 12_000, savings: 38_000 }, grossAssets: BigInt(100_000) } });
});

describe("DRAWDOWN_FROM_PEAK", () => {
  const drawdown = (over: Record<string, unknown> = {}) =>
    rule({ kind: "DRAWDOWN_FROM_PEAK", marketIndex: "SP500", levelsPct: [10, 20, 30], ...over });

  it("notifies on a deeper level and stores it", async () => {
    closesMock.mockResolvedValue([{ close: 100 }, { close: 78 }]);
    await expect(run(drawdown({ lastLevelIndex: 1 }))).resolves.toEqual(["drawdown_rule:r1"]);
    expect(closesMock).toHaveBeenCalledWith({ index: "SP500" });
    expect(body()).toContain("-22 %");
    expect(body()).toContain("-20 %");
    expect(stored()).toEqual([{ lastLevelIndex: 2 }]);
  });

  it("reads a holding's own series from its ISIN", async () => {
    closesMock.mockResolvedValue([{ close: 50 }]);
    await run(drawdown({ marketIndex: null, holding: { name: "World Fund", ticker: "XX0000000001", accountId: "acc-1" }, lastLevelIndex: 0 }));
    expect(closesMock).toHaveBeenCalledWith({ isin: "XX0000000001" });
  });

  it("records the first state silently, and does nothing when the source is down", async () => {
    closesMock.mockResolvedValue([{ close: 100 }, { close: 85 }]);
    await expect(run(drawdown())).resolves.toEqual([]);
    expect(stored()).toEqual([{ lastLevelIndex: 1 }]);
    updateMock.mockClear();
    closesMock.mockResolvedValue([]);
    await expect(run(drawdown({ lastLevelIndex: 0 }))).resolves.toEqual([]);
    expect(updateMock).not.toHaveBeenCalled();
  });
});

describe("CATEGORY_SHARE", () => {
  it("compares a category to gross assets and notifies on leaving the range", async () => {
    await expect(run(rule({ kind: "CATEGORY_SHARE", shareCategory: "crypto", maxPct: 10, lastShareState: "WITHIN" }))).resolves.toEqual(["category_share_rule:r1"]);
    expect(body()).toContain("12 %");
    expect(stored()).toEqual([{ lastShareState: "ABOVE" }]);
  });

  it("values a basket from its holdings, leaving out one that left the user's accounts", async () => {
    const basketHoldings = [
      { accountId: "acc-1", quantity: Decimal(2), lastPriceCents: BigInt(2_500) },
      { accountId: "someone-else", quantity: Decimal(100), lastPriceCents: BigInt(100_000) },
    ];
    await run(rule({ kind: "CATEGORY_SHARE", basketHoldings, minPct: 10, lastShareState: "WITHIN" }));
    // 2 x 25.00 = 50.00 of 1 000.00: 5 %, under the 10 % minimum.
    expect(body()).toContain("5 %");
    expect(stored()).toEqual([{ lastShareState: "BELOW" }]);
  });

  it("computes the portfolio once for several rules", async () => {
    await run(
      rule({ id: "a", kind: "CATEGORY_SHARE", shareCategory: "crypto", maxPct: 50 }),
      rule({ id: "b", kind: "CATEGORY_SHARE", shareCategory: "savings", minPct: 10 }),
    );
    expect(portfolioMock).toHaveBeenCalledTimes(1);
    expect(portfolioMock.mock.calls[0][0]).toMatchObject({ accountIds: ["acc-1", "acc-2"], shareholderId: "user-a" });
  });
});

describe("AGGREGATE_BALANCE", () => {
  const accounts = [
    { id: "acc-1", name: "Livret A", type: "SAVINGS", history: [{ balanceCents: BigInt(30_000) }], holdings: [] },
    { id: "acc-2", name: "PEA", type: "INVESTMENT", history: [], holdings: [{ quantity: Decimal(4), lastPriceCents: BigInt(5_000) }] },
    { id: "elsewhere", name: "Foreign", type: "SAVINGS", history: [{ balanceCents: BigInt(9_999_999) }], holdings: [] },
  ];

  it("sums fiat balances and holdings, only over the user's accounts", async () => {
    // 300.00 + 4 x 50.00 = 500.00, under 600.00.
    await expect(run(rule({ kind: "AGGREGATE_BALANCE", accounts, balanceThresholdCents: BigInt(60_000), balanceLastAbove: true }))).resolves.toEqual([
      "aggregate_balance_rule:r1",
    ]);
    expect(body()).toContain("Livret A, PEA");
    expect(body()).not.toContain("Foreign");
    expect(stored()).toEqual([{ balanceLastAbove: false }]);
  });
});

describe("SCHEDULED_REMINDER", () => {
  it("fires once per occurrence", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-05-02T08:00:00.000Z"));
    const reminder = rule({ kind: "SCHEDULED_REMINDER", reminderSource: "FIXED_DATE", reminderMonth: 5, reminderDay: 2, message: "Déclarer" });
    await expect(run(reminder)).resolves.toEqual(["scheduled_reminder_rule:r1"]);
    expect(body()).toContain("Déclarer");
    expect(stored()[0].lastFiredOn).toEqual(new Date("2026-05-02T08:00:00.000Z"));
    dispatchMock.mockClear();
    await expect(run({ ...reminder, lastFiredOn: new Date("2026-05-02T08:00:00.000Z") })).resolves.toEqual([]);
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it("dates a PEA reminder from the account's first pay-in", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-10T08:00:00.000Z"));
    const account = { name: "Mon PEA", investmentStartDate: new Date("2021-03-15T00:00:00.000Z") };
    await expect(run(rule({ kind: "SCHEDULED_REMINDER", reminderSource: "PEA_FIFTH_ANNIVERSARY", account, leadDays: 7 }))).resolves.toHaveLength(1);
    expect(body()).toContain("15 mars 2026");
  });
});

describe("DCA_EXECUTION_COUNT", () => {
  const dca = (over: Record<string, unknown> = {}) =>
    rule({ kind: "DCA_EXECUTION_COUNT", holding: { name: "World Fund", accountId: "acc-1" }, minCount: 2, dcaPeriod: "MONTH", lastCheckedPeriod: "2026-09", ...over });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T08:00:00.000Z"));
  });

  it("counts the closed month's executed purchases in the user's accounts", async () => {
    txFindManyMock.mockResolvedValue([
      { label: "World Fund - Sparplan ausgeführt", amountCents: BigInt(-5_000), sourceEventType: null },
      { label: "World Fund - Sparplan", amountCents: BigInt(-5_000), sourceEventType: "TRADING_SAVINGSPLAN_EXECUTION_PENDING" },
    ]);
    await expect(run(dca())).resolves.toEqual(["dca_count_rule:r1"]);
    const where = txFindManyMock.mock.calls[0][0].where;
    expect(where).toMatchObject({
      accountId: { in: ["acc-1", "acc-2"] },
      date: { gte: new Date("2026-10-01T00:00:00.000Z"), lt: new Date("2026-11-01T00:00:00.000Z") },
    });
    expect(body()).toContain("1 achat(s)");
    expect(stored()).toEqual([{ lastCheckedPeriod: "2026-10" }]);
  });

  it("checks a period only once, and only records the first one", async () => {
    await expect(run(dca({ lastCheckedPeriod: "2026-10" }))).resolves.toEqual([]);
    expect(txFindManyMock).not.toHaveBeenCalled();
    await expect(run(dca({ lastCheckedPeriod: null }))).resolves.toEqual([]);
    expect(dispatchMock).not.toHaveBeenCalled();
    expect(stored()).toEqual([{ lastCheckedPeriod: "2026-10" }]);
  });

  it("ignores a holding no longer in the user's accounts", async () => {
    await expect(run(dca({ holding: { name: "World Fund", accountId: "someone-else" } }))).resolves.toEqual([]);
    expect(txFindManyMock).not.toHaveBeenCalled();
  });
});

describe("EXTERNAL_INDICATOR", () => {
  const indicator = (over: Record<string, unknown> = {}) =>
    rule({ kind: "EXTERNAL_INDICATOR", indicator: "BTC_MVRV_ZSCORE", levelsPct: [0, 3, 5, 7], lastLevelIndex: 2, ...over });

  it("notifies when the value moves to another band, down as well as up", async () => {
    mvrvMock.mockResolvedValue(-0.4);
    await expect(run(indicator())).resolves.toEqual(["external_indicator_rule:r1"]);
    expect(body()).toContain("sous 0");
    expect(stored()).toEqual([{ lastLevelIndex: 0 }]);
  });

  it("waits when the source does not answer", async () => {
    mvrvMock.mockResolvedValue(null);
    await expect(run(indicator())).resolves.toEqual([]);
    expect(updateMock).not.toHaveBeenCalled();
  });
});
