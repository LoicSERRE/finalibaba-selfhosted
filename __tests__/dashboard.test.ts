import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import { computeDashboard, clampedEquity, type DashboardAccount, type DashboardInput } from "@/lib/domain/dashboard";

const NOW = new Date("2026-07-28T12:00:00.000Z");

function account(overrides: Partial<DashboardAccount>): DashboardAccount {
  return {
    id: "acc-1",
    name: "Compte",
    type: "CHECKING",
    institutionId: null,
    institution: null,
    taxTreatment: "TAXABLE",
    taxRatePct: null,
    manualValueCents: null,
    liabilityCents: null,
    loanAmountCents: null,
    loanTaeg: null,
    loanDurationMonths: null,
    loanDeferralMonths: null,
    loanStartDate: null,
    holdings: [],
    history: [],
    ...overrides,
  };
}

function baseInput(overrides: Partial<DashboardInput>): DashboardInput {
  return {
    accounts: [],
    allBalances: [],
    intlLocale: "fr-FR",
    now: NOW,
    ...overrides,
  };
}

describe("clampedEquity", () => {
  it("returns value minus liability when positive", () => {
    expect(clampedEquity(BigInt(300_000_00), BigInt(200_000_00))).toBe(BigInt(100_000_00));
  });

  it("floors at 0 for an underwater property, instead of going negative", () => {
    expect(clampedEquity(BigInt(100_00), BigInt(150_00))).toBe(BigInt(0));
  });
});

describe("computeDashboard", () => {
  it("returns hasAccounts: false and zeroed totals for an empty portfolio", () => {
    const result = computeDashboard(baseInput({}));
    expect(result.hasAccounts).toBe(false);
    expect(result.netWorth).toBe(BigInt(0));
    expect(result.institutions).toEqual([]);
  });

  it("aggregates gross assets, liabilities, and net worth the same way as lib/analytics.ts's computeAnalytics", () => {
    const input = baseInput({
      accounts: [
        account({ id: "checking", history: [{ balanceCents: BigInt(500_00) }] }),
        account({
          id: "real-estate",
          type: "REAL_ESTATE",
          manualValueCents: BigInt(300_000_00),
          liabilityCents: BigInt(200_000_00),
        }),
        account({
          id: "loan",
          type: "LOAN",
          loanAmountCents: BigInt(50_000_00),
          loanTaeg: 3,
          loanDurationMonths: 240,
          loanDeferralMonths: 0,
          loanStartDate: new Date("2026-01-01T00:00:00.000Z"),
        }),
      ],
    });

    const result = computeDashboard(input);

    expect(result.hasAccounts).toBe(true);
    expect(result.grossAssets).toBe(BigInt(300_500_00));
    expect(result.totalLiabilities).toBeGreaterThan(BigInt(200_000_00));
    expect(result.totalLiabilities).toBeLessThan(BigInt(250_000_00));
    expect(result.netWorth).toBe(result.grossAssets - result.totalLiabilities - result.totalLatentTax);
  });

  it("floors real-estate/automobile equity in the allocation bucket instead of letting it go negative when underwater", () => {
    const result = computeDashboard(
      baseInput({
        accounts: [
          account({ type: "AUTOMOBILE", manualValueCents: BigInt(5_000_00), liabilityCents: BigInt(8_000_00) }),
        ],
      })
    );
    expect(result.allocationRaw.auto).toBe(0);
    // the excess liability still reduces net worth even though the allocation bucket floors at 0
    expect(result.totalLiabilities).toBe(BigInt(8_000_00));
  });

  it("taxes latent investment gains using the account's own tax rate, mirroring computeAnalytics", () => {
    const result = computeDashboard(
      baseInput({
        accounts: [
          account({
            type: "INVESTMENT",
            taxTreatment: "TAXABLE",
            taxRatePct: 0.3,
            holdings: [
              {
                quantity: new Decimal(10),
                lastPriceCents: BigInt(200_00),
                costBasisCents: BigInt(1000_00),
              },
            ],
          }),
        ],
      })
    );
    // value = 2000, gain = 1000, tax = 300
    expect(result.totalLatentTax).toBe(BigInt(300_00));
  });

  it("deducts the unsettled tax on realised gains from net worth, as a liability", () => {
    const input = baseInput({ accounts: [account({ id: "c", history: [{ balanceCents: BigInt(5_000_00) }] })] });
    const without = computeDashboard(input);
    const owed = computeDashboard({ ...input, unsettledTaxDueCents: BigInt(628_00) });
    expect(owed.unsettledTaxDue).toBe(BigInt(628_00));
    expect(owed.netWorth).toBe(without.netWorth - BigInt(628_00));
    expect(owed.totalPassif).toBe(without.totalPassif + BigInt(628_00));
    expect(owed.grossAssets).toBe(without.grossAssets);
  });

  it("groups accounts by institution and sums their value, sorted by total descending", () => {
    const result = computeDashboard(
      baseInput({
        accounts: [
          account({
            id: "a1",
            institutionId: "inst-a",
            institution: { name: "Bank A", logoUrl: null },
            history: [{ balanceCents: BigInt(100_00) }],
          }),
          account({
            id: "b1",
            institutionId: "inst-b",
            institution: { name: "Bank B", logoUrl: null },
            history: [{ balanceCents: BigInt(900_00) }],
          }),
        ],
      })
    );
    expect(result.institutions).toHaveLength(2);
    expect(result.institutions[0].name).toBe("Bank B");
    expect(result.institutions[0].total).toBe(BigInt(900_00));
    expect(result.institutions[1].name).toBe("Bank A");
  });

  it("groups accounts with no institution under a single null-name bucket", () => {
    const result = computeDashboard(
      baseInput({
        accounts: [
          account({ id: "a1", history: [{ balanceCents: BigInt(100_00) }] }),
          account({ id: "a2", history: [{ balanceCents: BigInt(200_00) }] }),
        ],
      })
    );
    expect(result.institutions).toHaveLength(1);
    expect(result.institutions[0].name).toBeNull();
    expect(result.institutions[0].accounts).toHaveLength(2);
  });

  it("computes a running daily net worth from HistoricalBalance rows across accounts", () => {
    const result = computeDashboard(
      baseInput({
        accounts: [account({ id: "a1" })],
        allBalances: [
          { accountId: "a1", recordedAt: new Date("2026-07-01T00:00:00.000Z"), balanceCents: BigInt(1000_00) },
          { accountId: "a1", recordedAt: new Date("2026-07-15T00:00:00.000Z"), balanceCents: BigInt(1200_00) },
        ],
      })
    );
    expect(result.history).toHaveLength(2);
    expect(result.history[0].netWorth).toBe(1000_00);
    expect(result.history[1].netWorth).toBe(1200_00);
    // isoDate (app/api/v1/net-worth/history/route.ts's data source) must
    // stay a real "YYYY-MM-DD" derived from the same day the formatted
    // `date` string represents - not a separate lookup that could drift.
    expect(result.history[0].isoDate).toBe("2026-07-01");
    expect(result.history[1].isoDate).toBe("2026-07-15");
  });

  it("computes delta30 against the closest day at or before 30 days ago", () => {
    const result = computeDashboard(
      baseInput({
        accounts: [account({ id: "a1" })],
        allBalances: [
          { accountId: "a1", recordedAt: new Date("2026-06-01T00:00:00.000Z"), balanceCents: BigInt(1000_00) },
          { accountId: "a1", recordedAt: NOW, balanceCents: BigInt(1300_00) },
        ],
      })
    );
    expect(result.delta30).not.toBeNull();
    expect(result.delta30!.amount).toBe(300_00);
    expect(result.delta30!.percent).toBeCloseTo(30, 5);
  });

  it("returns delta30: null when there's fewer than two days of history", () => {
    const result = computeDashboard(
      baseInput({
        accounts: [account({ id: "a1" })],
        allBalances: [{ accountId: "a1", recordedAt: NOW, balanceCents: BigInt(1000_00) }],
      })
    );
    expect(result.delta30).toBeNull();
  });

  describe("allocationHistory", () => {
    it("buckets the running daily balance by account type, matching allocationRaw's own categories", () => {
      const result = computeDashboard(
        baseInput({
          accounts: [
            account({ id: "checking", type: "CHECKING" }),
            account({ id: "savings", type: "SAVINGS" }),
          ],
          allBalances: [
            { accountId: "checking", recordedAt: new Date("2026-07-01T00:00:00.000Z"), balanceCents: BigInt(500_00) },
            { accountId: "savings", recordedAt: new Date("2026-07-01T00:00:00.000Z"), balanceCents: BigInt(1000_00) },
          ],
        })
      );
      expect(result.allocationHistory).toHaveLength(1);
      const point = result.allocationHistory[0];
      expect(point.cash).toBe(500_00);
      expect(point.savings).toBe(1000_00);
      expect(point.investments).toBe(0);
      expect(point.isoDate).toBe("2026-07-01");
    });

    it("stays in lockstep with the main history array (same days, same isoDate)", () => {
      const result = computeDashboard(
        baseInput({
          accounts: [account({ id: "a1" })],
          allBalances: [
            { accountId: "a1", recordedAt: new Date("2026-07-01T00:00:00.000Z"), balanceCents: BigInt(500_00) },
            { accountId: "a1", recordedAt: new Date("2026-07-15T00:00:00.000Z"), balanceCents: BigInt(700_00) },
          ],
        })
      );
      expect(result.allocationHistory.map((p) => p.isoDate)).toEqual(result.history.map((p) => p.isoDate));
    });

    it("clamps real-estate/automobile equity against today's liabilityCents, same as the current-moment allocationRaw bucket", () => {
      const result = computeDashboard(
        baseInput({
          accounts: [
            account({ id: "house", type: "REAL_ESTATE", liabilityCents: BigInt(180_000_00) }),
          ],
          allBalances: [
            { accountId: "house", recordedAt: new Date("2026-07-01T00:00:00.000Z"), balanceCents: BigInt(200_000_00) },
          ],
        })
      );
      // 200k value - 180k liability = 20k equity, same clampedEquity math as allocationRaw.
      expect(result.allocationHistory[0].realEstate).toBe(20_000_00);
    });

    it("excludes LOAN accounts entirely, matching allocationRaw's own exclusion", () => {
      const result = computeDashboard(
        baseInput({
          accounts: [account({ id: "loan", type: "LOAN" })],
          allBalances: [{ accountId: "loan", recordedAt: new Date("2026-07-01T00:00:00.000Z"), balanceCents: BigInt(0) }],
        })
      );
      const point = result.allocationHistory[0];
      expect(point.cash + point.savings + point.investments + point.crypto + point.realEstate + point.auto).toBe(0);
    });
  });
});

describe("computeDashboard - a loan amortizes across the history chart", () => {
  // The defect: Account.liabilityCents holds the ORIGINAL capital, written
  // once at creation and never updated, and every historical point deducted
  // it. The headline figure meanwhile used calcCurrentCapital. So the chart
  // sat permanently below the KPI above it, by a gap that widens every
  // month, and rendered the mortgage paydown - real wealth accumulating -
  // as a flat constant.
  function loanInput() {
    return baseInput({
      accounts: [
        account({ id: "checking", history: [{ balanceCents: BigInt(300_000_00) }] }),
        account({
          id: "loan",
          type: "LOAN",
          liabilityCents: BigInt(200_000_00), // the frozen original capital
          loanAmountCents: BigInt(200_000_00),
          loanTaeg: 3.5,
          loanDurationMonths: 300,
          loanDeferralMonths: 0,
          loanStartDate: new Date("2014-01-01T00:00:00.000Z"),
        }),
      ],
      allBalances: [
        { accountId: "checking", recordedAt: new Date("2026-01-15T12:00:00.000Z"), balanceCents: BigInt(300_000_00) },
        { accountId: "loan", recordedAt: new Date("2026-01-15T12:00:00.000Z"), balanceCents: BigInt(0) },
        { accountId: "checking", recordedAt: new Date("2026-07-15T12:00:00.000Z"), balanceCents: BigInt(300_000_00) },
        { accountId: "loan", recordedAt: new Date("2026-07-15T12:00:00.000Z"), balanceCents: BigInt(0) },
      ],
    });
  }

  it("deducts the capital still owed on each day, not the amount borrowed", () => {
    const result = computeDashboard(loanInput());
    const [first, last] = [result.history[0], result.history.at(-1)!];

    // Twelve years in, well under half the original 200 000 EUR is still owed.
    expect(first.netWorth).toBeGreaterThan(300_000_00 - 200_000_00);
    expect(last.netWorth).toBeGreaterThan(300_000_00 - 200_000_00);
  });

  it("shows the paydown as real growth, with assets held flat", () => {
    const result = computeDashboard(loanInput());
    const [first, last] = [result.history[0], result.history.at(-1)!];

    // Nothing but the loan moved between the two points, so the entire
    // difference is capital repaid - which the frozen figure rendered as 0.
    expect(last.netWorth).toBeGreaterThan(first.netWorth);
  });

  it("agrees with the headline figure the chart sits under", () => {
    const result = computeDashboard(loanInput());

    // Both now derive the loan from calcCurrentCapital; the last point is a
    // couple of weeks behind `now`, so allow one month of amortization.
    expect(Math.abs(result.history.at(-1)!.netWorth - Number(result.netWorth))).toBeLessThan(2_000_00);
  });
});

// v2.19.1: a loan the bank reports (a student loan synced from LCL showed up
// as a -5 099 € checking account). Its debt must count exactly once - now,
// and on every day of the history - and never as cash.
describe("computeDashboard - a loan the bank reports", () => {
  const checking = account({ id: "c", history: [{ balanceCents: BigInt(5922_00) }] });
  const loan = account({
    id: "l",
    type: "LOAN",
    syncId: "woob:inst:pret1",
    liabilityCents: BigInt(5099_00),
    history: [{ balanceCents: BigInt(-5099_00) }],
  });
  const result = computeDashboard(
    baseInput({
      accounts: [checking, loan],
      allBalances: [
        { accountId: "c", recordedAt: new Date("2026-07-01T00:00:00.000Z"), balanceCents: BigInt(922_00) },
        { accountId: "c", recordedAt: new Date("2026-07-15T00:00:00.000Z"), balanceCents: BigInt(5922_00) },
        { accountId: "l", recordedAt: new Date("2026-07-15T00:00:00.000Z"), balanceCents: BigInt(-5099_00) },
      ],
    }),
  );

  it("subtracts the bank's remaining capital once, as a liability, never from cash", () => {
    expect(result.netWorth).toBe(BigInt(5922_00 - 5099_00));
    expect(result.totalLiabilities).toBe(BigInt(5099_00));
  });

  it("draws the debt once on each day it existed, from its own balance rows", () => {
    expect(result.history.map((p) => p.netWorth)).toEqual([922_00, 5922_00 - 5099_00]);
  });

  it("is re-amortised from parameters only when nobody reports it", () => {
    const params = { loanAmountCents: BigInt(10_000_00), loanTaeg: 3, loanDurationMonths: 120, loanStartDate: new Date("2020-01-01") };
    const manual = computeDashboard(baseInput({ accounts: [account({ id: "m", type: "LOAN", liabilityCents: BigInt(10_000_00), ...params })] }));
    const synced = computeDashboard(
      baseInput({ accounts: [account({ id: "s", type: "LOAN", syncId: "woob:x:1", liabilityCents: BigInt(4_321_00), ...params })] }),
    );
    expect(manual.totalLiabilities).toBeLessThan(BigInt(10_000_00)); // schedule
    expect(synced.totalLiabilities).toBe(BigInt(4_321_00)); // the bank's figure
  });
});

describe("computeDashboard - v2.24 company savings plans and car depreciation", () => {
  it("puts a company savings plan in its own allocation bucket, not in cash", () => {
    const pee = account({ id: "pee", type: "EMPLOYEE_SAVINGS", history: [{ balanceCents: BigInt(4000_00) }] });
    const result = computeDashboard(baseInput({ accounts: [pee] }));
    expect(result.allocationRaw.employeeSavings).toBe(4000_00);
    expect(result.allocationRaw.cash).toBe(0);
    expect(result.netWorth).toBe(BigInt(4000_00));
  });

  it("values a car net of its yearly depreciation", () => {
    const car = account({
      id: "car", type: "AUTOMOBILE", manualValueCents: BigInt(20000_00),
      annualDepreciationPct: 0.15, manualValueDate: new Date(NOW.getTime() - 365.25 * 86_400_000),
    });
    expect(computeDashboard(baseInput({ accounts: [car] })).netWorth).toBe(BigInt(17000_00));
  });
});
