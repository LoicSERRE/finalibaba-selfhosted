import { describe, expect, it } from "vitest";
import { externalInvestmentFlows, type FlowTransaction } from "@/lib/domain/investment-flows";
import {
  dailyPortfolioValues,
  openingBasis,
  portfolioXirr,
  simulateIndex,
  timeWeightedReturn,
  xirr,
} from "@/lib/domain/investment-returns";

const day = (iso: string, hour = 12) => new Date(`${iso}T${String(hour).padStart(2, "0")}:00:00.000Z`);
const PORTFOLIO = new Set(["cto", "pea"]);

function tx(overrides: Partial<FlowTransaction> & { id: string; amountCents: bigint }): FlowTransaction {
  return {
    accountId: "cash",
    date: day("2026-03-02"),
    label: "Fund - Kauforder",
    isSecuritiesMovement: true,
    isInternalTransfer: false,
    internalTransferPairId: null,
    sourceEventType: null,
    ...overrides,
  };
}

const amounts = (rows: FlowTransaction[]) => externalInvestmentFlows(rows, PORTFOLIO).map((f) => f.amountCents);

describe("externalInvestmentFlows", () => {
  it("turns a purchase paid from cash into money in, and a sale credited to it into money out", () => {
    expect(amounts([tx({ id: "buy", amountCents: BigInt(-500_00) }), tx({ id: "sell", amountCents: BigInt(200_00) })]))
      .toEqual([BigInt(500_00), BigInt(-200_00)]);
  });

  it("ignores spending, and securities movements booked inside the portfolio itself", () => {
    expect(amounts([
      tx({ id: "card", amountCents: BigInt(-30_00), isSecuritiesMovement: false }),
      tx({ id: "inside", accountId: "pea", amountCents: BigInt(-100_00) }),
    ])).toEqual([]);
  });

  it("never counts a savings plan's pending row, typed or not", () => {
    expect(amounts([
      tx({ id: "p1", amountCents: BigInt(-10_00), sourceEventType: "TRADING_SAVINGSPLAN_EXECUTION_PENDING" }),
      tx({ id: "p2", amountCents: BigInt(-10_00), label: "ETF - Sparplan ausstehend" }),
    ])).toEqual([]);
  });

  it("counts a PEA pay-in and the plan execution it funded once", () => {
    const typed = [
      tx({ id: "in", amountCents: BigInt(-50_00), sourceEventType: "PEA_SAVINGS_PLAN_PAY_IN", label: "ETF - PEA" }),
      tx({ id: "ex", amountCents: BigInt(-50_00), sourceEventType: "TRADING_SAVINGSPLAN_EXECUTED", label: "ETF - Sparplan ausgeführt" }),
    ];
    const legacy = [
      tx({ id: "in", amountCents: BigInt(-50_00), label: "ETF - PEA" }),
      tx({ id: "ex", amountCents: BigInt(-50_00), label: "ETF - Sparplan ausgeführt" }),
    ];
    expect(amounts(typed)).toEqual([BigInt(50_00)]);
    expect(amounts(legacy)).toEqual([BigInt(50_00)]);
  });

  it("keeps both when the amounts or the days differ: they are two orders", () => {
    expect(amounts([
      tx({ id: "in", amountCents: BigInt(-50_00), label: "ETF - PEA" }),
      tx({ id: "ex", amountCents: BigInt(-40_00), label: "ETF - Sparplan ausgeführt" }),
      tx({ id: "ex2", amountCents: BigInt(-50_00), label: "ETF - Sparplan ausgeführt", date: day("2026-03-03") }),
    ])).toEqual([BigInt(50_00), BigInt(40_00), BigInt(50_00)]);
  });

  it("nets a sale reinvested the same day in another wrapper to nothing", () => {
    const flows = externalInvestmentFlows([
      tx({ id: "sell", amountCents: BigInt(10_000_00), label: "A - Verkaufsorder", sourceEventType: "TRADING_TRADE_EXECUTED" }),
      tx({ id: "pea", amountCents: BigInt(-10_000_00), label: "D - PEA", sourceEventType: "PEA_DEPOSIT_DEBIT" }),
    ], PORTFOLIO);
    expect(flows.reduce((s, f) => s + f.amountCents, BigInt(0))).toBe(BigInt(0));
  });

  it("counts a transfer into a portfolio account holding its own cash, but never both legs", () => {
    const leg = tx({ id: "credit", accountId: "pea", amountCents: BigInt(300_00), isSecuritiesMovement: false, isInternalTransfer: true });
    expect(amounts([leg])).toEqual([BigInt(300_00)]);
    const paired = { ...leg, internalTransferPairId: "debit" };
    const cashSide = tx({ id: "debit", amountCents: BigInt(-300_00), label: "ETF - PEA", isInternalTransfer: true });
    expect(amounts([paired, cashSide])).toEqual([BigInt(300_00)]);
  });
});

describe("dailyPortfolioValues", () => {
  it("starts once every account has a snapshot and carries the last value forward", () => {
    const values = dailyPortfolioValues([
      { accountId: "cto", recordedAt: day("2026-01-01"), balanceCents: BigInt(100_00) },
      { accountId: "pea", recordedAt: day("2026-01-02"), balanceCents: BigInt(50_00) },
      { accountId: "cto", recordedAt: day("2026-01-04", 9), balanceCents: BigInt(110_00) },
      { accountId: "cto", recordedAt: day("2026-01-04", 18), balanceCents: BigInt(120_00) },
      { accountId: "other", recordedAt: day("2025-01-01"), balanceCents: BigInt(9_999_00) },
    ], PORTFOLIO, day("2026-01-05"));
    expect(values.map((v) => v.day.toISOString().slice(0, 10))).toEqual(["2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05"]);
    expect(values.map((v) => v.valueCents)).toEqual([BigInt(150_00), BigInt(150_00), BigInt(170_00), BigInt(170_00)]);
  });
});

describe("timeWeightedReturn", () => {
  const series = (...cents: number[]) => cents.map((c, i) => ({ day: new Date(Date.UTC(2026, 0, 1 + i)), valueCents: BigInt(c) }));

  it("is not moved by a deposit: only the market counts", () => {
    // +10 % on day 1, then 1 000 deposited on day 2 with no market move.
    const twr = timeWeightedReturn(series(1_000_00, 1_100_00, 2_100_00), [{ date: day("2026-01-03"), amountCents: BigInt(1_000_00) }]);
    expect(twr!.cumulativePct).toBeCloseTo(10, 9);
    const ignoringTheFlow = timeWeightedReturn(series(1_000_00, 1_100_00, 2_100_00), []);
    expect(ignoringTheFlow!.cumulativePct).toBeCloseTo(110, 9);
  });

  it("gives no annual rate under a year, and the compounded one over two", () => {
    expect(timeWeightedReturn(series(100, 110), [])!.annualizedPct).toBeNull();
    const twoYears = [
      { day: new Date(Date.UTC(2024, 0, 1)), valueCents: BigInt(100_00) },
      { day: new Date(Date.UTC(2026, 0, 1)), valueCents: BigInt(121_00) },
    ];
    expect(timeWeightedReturn(twoYears, [])!.annualizedPct!).toBeCloseTo(10, 1);
  });

  it("needs two days", () => {
    expect(timeWeightedReturn(series(100), [])).toBeNull();
  });
});

describe("xirr", () => {
  it("finds 10 % for 1 000 that became 1 100 a year later", () => {
    const rate = xirr([
      { date: day("2025-01-01"), amount: -1_000 },
      { date: new Date(day("2025-01-01").getTime() + 365.25 * 86_400_000), amount: 1_100 },
    ]);
    expect(rate!).toBeCloseTo(10, 6);
  });

  it("weighs each payment by how long it was invested", () => {
    // 1 000 at the start and 1 000 half-way, 2 200 at the end: between 6.7 and 10 %.
    const start = day("2025-01-01").getTime();
    const rate = xirr([
      { date: new Date(start), amount: -1_000 },
      { date: new Date(start + 0.5 * 365.25 * 86_400_000), amount: -1_000 },
      { date: new Date(start + 365.25 * 86_400_000), amount: 2_200 },
    ])!;
    expect(rate).toBeGreaterThan(10);
    expect(rate).toBeLessThan(15);
  });

  it("has no answer without money both ways", () => {
    expect(xirr([{ date: day("2025-01-01"), amount: -1 }, { date: day("2026-01-01"), amount: -1 }])).toBeNull();
  });
});

// v2.25: the history starts with what the portfolio already held on the
// first tracked day, so neither the money invested nor the XIRR needs every
// flow since the first purchase.
const window = (since: string, startEuros: number) => ({
  since: day(since, 0), days: 0, cumulativePct: 0, annualizedPct: null, startValueCents: BigInt(startEuros * 100),
});

describe("openingBasis", () => {
  it("is the value on the first tracked day plus the external flows after it", () => {
    const flows = [
      { date: day("2026-04-01"), amountCents: BigInt(700_00) }, // day one: the opening value holds it
      { date: day("2026-06-01"), amountCents: BigInt(2_000_00) },
      { date: day("2026-09-01"), amountCents: BigInt(-500_00) },
    ];
    expect(openingBasis(window("2026-04-01", 10_000), flows)).toEqual({
      since: day("2026-04-01", 0), openingValueCents: BigInt(10_000_00), netFlowsCents: BigInt(1_500_00), investedCents: BigInt(11_500_00),
    });
  });

  it("does not move when a sale is reinvested in another wrapper", () => {
    // Fictional: a CTO sale credited to the broker's cash, then paid into the PEA.
    const rows = [
      tx({ id: "sell", amountCents: BigInt(3_000_00), label: "Fund A - Verkaufsorder", date: day("2026-06-10") }),
      tx({ id: "payin", amountCents: BigInt(-3_000_00), label: "Fund B - PEA", sourceEventType: "PEA_DEPOSIT_DEBIT", date: day("2026-06-10") }),
      tx({ id: "buy", accountId: "pea", amountCents: BigInt(3_000_00), label: "Fund B - PEA", isSecuritiesMovement: false, date: day("2026-06-10") }),
    ];
    const flows = externalInvestmentFlows(rows, PORTFOLIO);
    expect(openingBasis(window("2026-04-01", 10_000), flows).investedCents).toBe(BigInt(10_000_00));
  });
});

describe("portfolioXirr", () => {
  const now = day("2026-01-01");

  it("starts from the opening value: 10 000 grown to 11 000 in a year is 10 %", () => {
    const basis = openingBasis(window("2025-01-01", 10_000), []);
    const result = portfolioXirr(basis, [], BigInt(11_000_00), now);
    expect(result.status === "ok" && result.pct).toBeCloseTo(10, 0);
  });

  it("weighs a later deposit by the time it was invested", () => {
    // 10 000 on day one, 10 000 six months later, 20 500 after a year:
    // 10 000 (1 + r) + 10 000 (1 + r)^0.5 = 20 500 gives r = 3.3 %.
    const flows = [{ date: day("2025-07-02"), amountCents: BigInt(10_000_00) }];
    const result = portfolioXirr(openingBasis(window("2025-01-01", 10_000), flows), flows, BigInt(20_500_00), now);
    expect(result.status === "ok" && result.pct).toBeCloseTo(3.3, 1);
  });

  it("is given under a year, saying over how many days it was annualised", () => {
    const basis = openingBasis(window("2025-04-01", 10_000), []);
    expect(portfolioXirr(basis, [], BigInt(10_500_00), now)).toMatchObject({ status: "ok", days: 275 });
  });

  it("is not given without an opening value or over less than a month", () => {
    expect(portfolioXirr(null, [], BigInt(11_000_00), now).status).toBe("none");
    expect(portfolioXirr(openingBasis(window("2025-12-10", 10_000), []), [], BigInt(11_000_00), now).status).toBe("none");
  });
});

describe("simulateIndex", () => {
  const twr = { since: day("2025-01-01", 0), days: 365, cumulativePct: 0, annualizedPct: null, startValueCents: BigInt(1_000_00) };
  const series = [
    { date: day("2024-12-31", 0), close: 100 },
    { date: day("2025-06-01", 0), close: 200 },
    { date: day("2026-01-01", 0), close: 200 },
  ];

  it("buys the index with the starting value and each later flow, at that day's close", () => {
    const sim = simulateIndex(series, twr, [
      { date: day("2025-01-01"), amountCents: BigInt(999_00) }, // already in the starting value
      { date: day("2025-06-02"), amountCents: BigInt(1_000_00) },
    ], day("2026-01-01"));
    // 10 units on day one, 5 more in June, all worth 200 now.
    expect(sim!.valueCents).toBe(BigInt(3_000_00));
    expect(sim!.cumulativePct).toBeCloseTo(100, 9);
  });

  it("is not given when the index does not reach back to the window's start", () => {
    expect(simulateIndex(series.slice(1), twr, [], day("2026-01-01"))).toBeNull();
  });
});
