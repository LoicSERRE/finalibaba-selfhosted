import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import {
  computeAnalytics,
  type AnalyticsAccount,
  type AnalyticsInput,
} from "@/lib/domain/analytics";
import { externalInvestmentFlows, type FlowTransaction } from "@/lib/domain/investment-flows";

const NOW = new Date("2026-07-28T12:00:00.000Z");

const BASE_SETTINGS: AnalyticsInput["settings"] = {
  salaryNetCents: BigInt(0),
  monthlyExpensesCents: BigInt(0),
  monthlySavedCents: BigInt(0),
  taxRatePea: 0.172,
  taxRateCto: 0.314,
};

function account(overrides: Partial<AnalyticsAccount>): AnalyticsAccount {
  return {
    id: "acc-1",
    name: "Compte",
    type: "CHECKING",
    investmentSubtype: null,
    investmentStartDate: null,
    taxTreatment: "TAXABLE",
    taxRatePct: null,
    dividendsAlreadyNet: false,
    interestRatePct: null,
    manualValueCents: null,
    liabilityCents: null,
    syncId: null,
    loanAmountCents: null,
    loanTaeg: null,
    loanDurationMonths: null,
    loanDeferralMonths: null,
    loanStartDate: null,
    institution: null,
    holdings: [],
    history: [],
    ...overrides,
  };
}

function baseInput(overrides: Partial<AnalyticsInput>): AnalyticsInput {
  return {
    accounts: [],
    allBalances: [],
    settings: BASE_SETTINGS,
    goals: [],
    yfData: {},
    incomeEventsYtd: [],
    msciWorldHistory: [],
    sp500History: [],
    cac40History: [],
    intlLocale: "fr-FR",
    now: NOW,
    ...overrides,
  };
}

describe("computeAnalytics", () => {
  it("returns hasData: false and all-zero totals for an empty portfolio", () => {
    const result = computeAnalytics(baseInput({}));

    expect(result.hasData).toBe(false);
    expect(result.netWorth).toBe(BigInt(0));
    expect(result.grossAssets).toBe(BigInt(0));
    expect(result.totalLiabilities).toBe(BigInt(0));
    expect(result.investPerfRows).toEqual([]);
    expect(result.allocationSlices).toEqual([]);
  });

  it("aggregates gross assets, liabilities and net worth across account types", () => {
    const input = baseInput({
      accounts: [
        account({
          id: "checking",
          type: "CHECKING",
          history: [{ balanceCents: BigInt(500_00) }],
        }),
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

    const result = computeAnalytics(input);

    expect(result.hasData).toBe(true);
    // grossAssets = checking (500) + real estate (300_000)
    expect(result.grossAssets).toBe(BigInt(300_500_00));
    // totalLiabilities = real estate mortgage (200_000) + loan's own remaining capital
    // (< loanAmountCents since a few months have elapsed since loanStartDate)
    expect(result.totalLiabilities).toBeGreaterThan(BigInt(200_000_00));
    expect(result.totalLiabilities).toBeLessThan(BigInt(250_000_00));
    expect(result.netWorth).toBe(result.grossAssets - result.totalLiabilities);
  });

  it("respects per-account tax treatment: EXEMPT accounts are never taxed, TAXABLE ones are", () => {
    const holding = {
      ticker: "US0000000000",
      name: "Test Stock",
      quantity: new Decimal(10),
      lastPriceCents: BigInt(200_00), // value = 2000€
      costBasisCents: BigInt(1000_00), // gain = 1000€
    };

    const exempt = computeAnalytics(
      baseInput({
        accounts: [
          account({
            id: "isa",
            type: "INVESTMENT",
            taxTreatment: "EXEMPT",
            taxRatePct: null,
            interestRatePct: null,
            holdings: [holding],
          }),
        ],
      })
    );
    expect(exempt.investPerfRows[0].tax).toBe(BigInt(0));
    expect(exempt.totalLatentTax).toBe(BigInt(0));

    const taxable = computeAnalytics(
      baseInput({
        accounts: [
          account({
            id: "cto",
            type: "INVESTMENT",
            taxTreatment: "TAXABLE",
            taxRatePct: 0.3,
            interestRatePct: null, // 30%
            holdings: [holding],
          }),
        ],
      })
    );
    expect(taxable.investPerfRows[0].tax).toBe(BigInt(Math.round(1000_00 * 0.3)));
    expect(taxable.totalLatentTax).toBe(BigInt(Math.round(1000_00 * 0.3)));
  });

  it("computes per-row CAGR from investmentStartDate using the injected `now`, not the real clock", () => {
    const twoYearsAgo = new Date(NOW.getTime() - 2 * 365.25 * 86_400_000);
    const input = baseInput({
      accounts: [
        account({
          id: "cto",
          type: "INVESTMENT",
          taxTreatment: "TAXABLE",
          taxRatePct: 0,
          interestRatePct: null,
          investmentStartDate: twoYearsAgo,
          holdings: [
            {
              ticker: "US0000000000",
              name: null,
              quantity: new Decimal(1),
              lastPriceCents: BigInt(121_00), // value 121, cost 100 -> x1.21 over 2y = 10%/yr
              costBasisCents: BigInt(100_00),
            },
          ],
        }),
      ],
      // The portfolio-wide rate is a TWR since v2.24: it reads balance snapshots.
      allBalances: [
        { accountId: "cto", recordedAt: twoYearsAgo, balanceCents: BigInt(100_00) },
        { accountId: "cto", recordedAt: NOW, balanceCents: BigInt(121_00) },
      ],
    });

    const result = computeAnalytics(input);

    expect(result.investAllHaveDates).toBe(true);
    expect(result.investCAGR).not.toBeNull();
    expect(result.investCAGR!).toBeCloseTo(10, 0);
    expect(result.investPerfRows[0].cagr).not.toBeNull();
    expect(result.investPerfRows[0].cagr!).toBeCloseTo(10, 0);
  });

  it("compares portfolio CAGR against benchmark indices over the same lookback window", () => {
    const oneYearAgo = new Date(NOW.getTime() - 365.25 * 86_400_000);
    const input = baseInput({
      accounts: [
        account({
          id: "cto",
          type: "INVESTMENT",
          taxTreatment: "TAXABLE",
          taxRatePct: 0,
          interestRatePct: null,
          investmentStartDate: oneYearAgo,
          holdings: [
            {
              ticker: "US0000000000",
              name: null,
              quantity: new Decimal(1),
              lastPriceCents: BigInt(110_00), // +10% over 1 year
              costBasisCents: BigInt(100_00),
            },
          ],
        }),
      ],
      allBalances: [
        { accountId: "cto", recordedAt: oneYearAgo, balanceCents: BigInt(100_00) },
        { accountId: "cto", recordedAt: NOW, balanceCents: BigInt(110_00) },
      ],
      // Benchmark index up only 5% over the same window -> portfolio should beat it
      msciWorldHistory: [
        { date: oneYearAgo, close: 100 },
        { date: NOW, close: 105 },
      ],
    });

    const result = computeAnalytics(input);

    const index = result.investReturns.benchmarks!.msciWorld!;
    expect(index.annualizedPct!).toBeCloseTo(5, 0);
    // The same measure on both sides: the portfolio's TWR against the index's.
    expect(result.investReturns.twr!.annualizedPct!).toBeGreaterThan(index.annualizedPct!);
  });

  it("prioritizes declared monthly savings over the month-over-month delta for savings rate", () => {
    const input = baseInput({
      settings: {
        ...BASE_SETTINGS,
        salaryNetCents: BigInt(3000_00),
        monthlySavedCents: BigInt(900_00), // 30% declared
      },
      accounts: [account({ history: [{ balanceCents: BigInt(1000_00) }] })],
    });

    const result = computeAnalytics(input);

    expect(result.hasDeclaredSavings).toBe(true);
    expect(result.savingsRate).toBeCloseTo(30, 5);
  });

  it("falls back to the month-over-month net worth delta for savings rate when no monthly amount is declared", () => {
    const input = baseInput({
      settings: {
        ...BASE_SETTINGS,
        salaryNetCents: BigInt(3000_00),
        monthlySavedCents: BigInt(0), // no declared amount -> falls back to the MOM delta
      },
      accounts: [account({ id: "acc-1", history: [{ balanceCents: BigInt(1200_00) }] })],
      allBalances: [
        { accountId: "acc-1", recordedAt: new Date("2026-06-15T12:00:00.000Z"), balanceCents: BigInt(1000_00) },
        { accountId: "acc-1", recordedAt: new Date("2026-07-15T12:00:00.000Z"), balanceCents: BigInt(1200_00) },
      ],
    });

    const result = computeAnalytics(input);

    expect(result.hasDeclaredSavings).toBe(false);
    // momDelta = 1200€ - 1000€ = 200€
    expect(result.savingsRate).toBeCloseTo((200_00 / 3000_00) * 100, 5);
  });

  it("flags a dividend calendar row as isSoon only within a 30-day window and never both isPast and isSoon", () => {
    const soonDate = new Date(NOW.getTime() + 10 * 86_400_000);
    const input = baseInput({
      accounts: [
        account({
          id: "cto",
          type: "INVESTMENT",
          taxTreatment: "TAXABLE",
          taxRatePct: 0.3,
          interestRatePct: null,
          holdings: [
            {
              ticker: "FR0000120073", // Air Liquide - has a DIVIDEND_YIELDS fallback rate
              name: "Air Liquide",
              quantity: new Decimal(10),
              lastPriceCents: BigInt(100_00),
              costBasisCents: BigInt(80_00),
            },
          ],
        }),
      ],
      yfData: {
        "AI.PA": { exDividendDate: soonDate, annualYield: 0.02, annualRatePerShare: 2.5 },
      },
    });

    const result = computeAnalytics(input);

    expect(result.dividendCalendar).toHaveLength(1);
    const row = result.dividendCalendar[0];
    expect(row.isSoon).toBe(true);
    expect(row.isPast).toBe(false);
    expect(row.daysLeft).toBe(10);
  });

  it("skips the tax deduction entirely for an account whose broker already withholds everything", () => {
    const input = baseInput({
      accounts: [
        account({
          id: "tr-cto",
          type: "INVESTMENT",
          taxTreatment: "TAXABLE",
          taxRatePct: 0.314,
          dividendsAlreadyNet: true,
          interestRatePct: null,
          holdings: [
            {
              ticker: "FR0000120073",
              name: "Air Liquide",
              quantity: new Decimal(10),
              lastPriceCents: BigInt(100_00),
              costBasisCents: BigInt(80_00),
            },
          ],
        }),
      ],
      yfData: {
        "AI.PA": { exDividendDate: null, annualYield: 0.02, annualRatePerShare: 2.5 },
      },
    });

    const result = computeAnalytics(input);

    expect(result.dividendCalendar).toHaveLength(1);
    const row = result.dividendCalendar[0];
    expect(row.alreadyNet).toBe(true);
    expect(row.taxRate).toBe(0);
    // Net must equal gross - nothing left for this app to deduct.
    expect(row.annualNetCents).toBe(row.annualEstCents);
    expect(result.annualDividendsNetCents).toBe(result.annualDividendsCents);
  });

  it("still applies the normal FR PFU deduction when dividendsAlreadyNet is false (the default)", () => {
    const input = baseInput({
      accounts: [
        account({
          id: "cto",
          type: "INVESTMENT",
          taxTreatment: "TAXABLE",
          taxRatePct: 0.314,
          dividendsAlreadyNet: false,
          interestRatePct: null,
          holdings: [
            {
              ticker: "FR0000120073",
              name: "Air Liquide",
              quantity: new Decimal(10),
              lastPriceCents: BigInt(100_00),
              costBasisCents: BigInt(80_00),
            },
          ],
        }),
      ],
      yfData: {
        "AI.PA": { exDividendDate: null, annualYield: 0.02, annualRatePerShare: 2.5 },
      },
    });

    const result = computeAnalytics(input);

    const row = result.dividendCalendar[0];
    expect(row.alreadyNet).toBe(false);
    expect(row.taxRate).toBeCloseTo(0.314, 5); // FR_PFU_TOTAL_RATE
    expect(row.annualNetCents).toBeLessThan(row.annualEstCents);
  });
});

describe("computeAnalytics - weighted average savings rate", () => {
  it("weights by balance, not a plain average across accounts", () => {
    // 15,000€ at 1.5% + 5,000€ at 3.0% - a plain average would be 2.25%,
    // but the bigger balance should dominate: weighted = 1.875%.
    const input = baseInput({
      accounts: [
        account({ id: "livret-a", type: "SAVINGS", interestRatePct: 0.015, history: [{ balanceCents: BigInt(15_000_00) }] }),
        account({ id: "ldds", type: "SAVINGS", interestRatePct: 0.03, history: [{ balanceCents: BigInt(5_000_00) }] }),
      ],
    });

    const result = computeAnalytics(input);

    expect(result.weightedSavingsRatePct).toBeCloseTo(0.01875, 6);
  });

  it("excludes an account with no rate set, rather than treating it as 0%", () => {
    const input = baseInput({
      accounts: [
        account({ id: "livret-a", type: "SAVINGS", interestRatePct: 0.015, history: [{ balanceCents: BigInt(10_000_00) }] }),
        account({ id: "unknown", type: "SAVINGS", interestRatePct: null, history: [{ balanceCents: BigInt(50_000_00) }] }),
      ],
    });

    const result = computeAnalytics(input);

    // If the unknown-rate account were wrongly averaged in at 0%, this would
    // be nowhere near 1.5% - it must equal the one known-rate account alone.
    expect(result.weightedSavingsRatePct).toBeCloseTo(0.015, 6);
  });

  it("is null when no SAVINGS account has a known rate", () => {
    const input = baseInput({
      accounts: [account({ id: "unknown", type: "SAVINGS", interestRatePct: null, history: [{ balanceCents: BigInt(1_000_00) }] })],
    });

    const result = computeAnalytics(input);

    expect(result.weightedSavingsRatePct).toBeNull();
  });

  it("includes a genuine 0% account in the weighting, unlike a null one", () => {
    const input = baseInput({
      accounts: [
        account({ id: "livret-a", type: "SAVINGS", interestRatePct: 0.015, history: [{ balanceCents: BigInt(10_000_00) }] }),
        account({ id: "zero-rate", type: "SAVINGS", interestRatePct: 0, history: [{ balanceCents: BigInt(10_000_00) }] }),
      ],
    });

    const result = computeAnalytics(input);

    // Equal balances, one at 1.5% and one at 0% -> average is 0.75%.
    expect(result.weightedSavingsRatePct).toBeCloseTo(0.0075, 6);
  });
});

describe("computeAnalytics - what net worth means", () => {
  /** An account holding a real unrealized gain, so latent tax is non-zero. */
  function taxableGainInput() {
    return baseInput({
      accounts: [
        account({
          id: "cto",
          type: "INVESTMENT",
          taxTreatment: "TAXABLE",
          taxRatePct: 0.3,
          holdings: [{ ticker: "US0378331005", name: "Apple", quantity: new Decimal(100), lastPriceCents: BigInt(2_000_00), costBasisCents: BigInt(100_000_00) }],
        }),
      ],
      goals: [{ id: "g1", name: "Patrimoine", targetCents: BigInt(200_000_00), targetDate: null, accountId: null }],
    });
  }

  it("nets latent tax out of netWorth, and keeps the pre-tax figure separate", () => {
    const result = computeAnalytics(taxableGainInput());

    // 100 x 2 000€ = 200 000€ of value, 100 000€ of gain, taxed at 30% = 30 000€.
    expect(result.totalLatentTax).toBe(BigInt(30_000_00));
    expect(result.netWorthBeforeTax).toBe(BigInt(200_000_00));
    expect(result.netWorth).toBe(BigInt(170_000_00));
  });

  it("measures a net-worth goal against the after-tax figure, like the card above it", () => {
    // The defect: goals were fed the pre-tax figure while the KPI card on the
    // same page displayed the after-tax one, so a 200 000€ goal read as
    // complete against a number the page itself said you did not have.
    const result = computeAnalytics(taxableGainInput());

    expect(result.goals[0].currentCents).toBe(BigInt(170_000_00));
    expect(result.goals[0].pct).toBe(85);
  });
});

describe("computeAnalytics - year-end savings interest projection", () => {
  it("wires estimateYearEndInterestCents through for every SAVINGS account with a known rate", () => {
    const input = baseInput({
      accounts: [
        account({ id: "livret-a", type: "SAVINGS", interestRatePct: 0.015, history: [{ balanceCents: BigInt(10_000_00) }] }),
        account({ id: "cto", type: "INVESTMENT", interestRatePct: null, history: [] }), // must be ignored - not SAVINGS
      ],
      allBalances: [
        { accountId: "livret-a", recordedAt: new Date("2025-01-01T00:00:00.000Z"), balanceCents: BigInt(10_000_00) },
      ],
    });

    const result = computeAnalytics(input);

    // Constant 10,000€ all year at 1.5% -> exactly 150€, same closed-form
    // check as the pure function's own test.
    expect(result.estimatedYearEndSavingsInterestCents).toBe(BigInt(150_00));
  });

  it("is 0 when no SAVINGS account has a positive rate", () => {
    const input = baseInput({
      accounts: [account({ id: "livret-a", type: "SAVINGS", interestRatePct: null, history: [{ balanceCents: BigInt(10_000_00) }] })],
    });

    expect(computeAnalytics(input).estimatedYearEndSavingsInterestCents).toBe(BigInt(0));
  });

  it("also returns a history series showing how the estimate has moved through the year", () => {
    const input = baseInput({
      accounts: [account({ id: "livret-a", type: "SAVINGS", interestRatePct: 0.015, history: [{ balanceCents: BigInt(10_000_00) }] })],
      allBalances: [
        { accountId: "livret-a", recordedAt: new Date("2025-01-01T00:00:00.000Z"), balanceCents: BigInt(10_000_00) },
      ],
    });

    const result = computeAnalytics(input);

    expect(result.estimatedYearEndInterestHistory.length).toBeGreaterThan(0);
    // Every point is dated at or before NOW (2026-07-28) and carries a
    // non-negative estimate - a constant balance all year means every
    // point should equal the same final 150€ figure.
    for (const point of result.estimatedYearEndInterestHistory) {
      expect(new Date(point.isoDate).getTime()).toBeLessThanOrEqual(NOW.getTime());
      expect(point.estimatedCents).toBe(150_00);
    }
  });

  it("does not step up as a second account's sync history begins", () => {
    // The reported regression: a Livret A synced since January plus a second savings account
    // synced only from June produced a curve reading 150€ until June, then
    // jumping to 400€ - the second account's unsynced months being counted as a 0€
    // balance, the exact bug the single-value path had already fixed. Both
    // balances are flat all year, so every point must read the same 400€.
    const input = baseInput({
      accounts: [
        account({ id: "livret-a", type: "SAVINGS", interestRatePct: 0.015, history: [{ balanceCents: BigInt(10_000_00) }] }),
        account({ id: "lep", type: "SAVINGS", interestRatePct: 0.025, history: [{ balanceCents: BigInt(10_000_00) }] }),
      ],
      allBalances: [
        { accountId: "livret-a", recordedAt: new Date("2026-01-02T00:00:00.000Z"), balanceCents: BigInt(10_000_00) },
        { accountId: "lep", recordedAt: new Date("2026-06-20T00:00:00.000Z"), balanceCents: BigInt(10_000_00) },
      ],
    });

    const result = computeAnalytics(input);
    const values = result.estimatedYearEndInterestHistory.map((p) => p.estimatedCents);

    expect(values.length).toBeGreaterThan(1);
    // 10 000€ @1.5% + 10 000€ @2.5% = 400€, flat across every point.
    expect(new Set(values)).toEqual(new Set([400_00]));
    expect(result.estimatedYearEndSavingsInterestCents).toBe(BigInt(400_00));
  });

  it("history series is empty when no SAVINGS account has any balance history yet", () => {
    const input = baseInput({
      accounts: [account({ id: "livret-a", type: "SAVINGS", interestRatePct: 0.015, history: [{ balanceCents: BigInt(10_000_00) }] })],
      allBalances: [],
    });

    expect(computeAnalytics(input).estimatedYearEndInterestHistory).toEqual([]);
  });
});

describe("computeAnalytics - goals (v1.14)", () => {
  it("returns an empty goals array when no goal is configured", () => {
    const result = computeAnalytics(baseInput({}));
    expect(result.goals).toEqual([]);
  });

  it("a net-worth-tracking goal (accountId: null) tracks total net worth", () => {
    const input = baseInput({
      accounts: [
        account({ id: "checking", type: "CHECKING", history: [{ balanceCents: BigInt(10_000_00) }] }),
      ],
      goals: [{ id: "goal-1", name: "Patrimoine", targetCents: BigInt(20_000_00), targetDate: null, accountId: null }],
    });

    const result = computeAnalytics(input);

    expect(result.goals).toHaveLength(1);
    expect(result.goals[0].currentCents).toBe(result.netWorth);
    expect(result.goals[0].currentCents).toBe(BigInt(10_000_00));
    expect(result.goals[0].pct).toBe(50);
    expect(result.goals[0].accountName).toBeNull();
  });

  it("an account-linked goal tracks that account's own current value, not net worth", () => {
    const input = baseInput({
      accounts: [
        account({ id: "checking", name: "Compte courant", type: "CHECKING", history: [{ balanceCents: BigInt(1_000_00) }] }),
        account({ id: "savings", name: "Livret A", type: "SAVINGS", history: [{ balanceCents: BigInt(4_000_00) }] }),
      ],
      goals: [{ id: "goal-1", name: "Fonds d'urgence", targetCents: BigInt(8_000_00), targetDate: null, accountId: "savings" }],
    });

    const result = computeAnalytics(input);

    expect(result.goals[0].currentCents).toBe(BigInt(4_000_00));
    expect(result.goals[0].currentCents).not.toBe(result.netWorth);
    expect(result.goals[0].pct).toBe(50);
    expect(result.goals[0].accountName).toBe("Livret A");
  });
});

// v2.19.3: a loan its bank reports already counts through its own negative
// balance rows - the monthly series subtracted its liabilityCents on top,
// so taking out a 5 000 € loan showed as a ~10 000 € drop.
describe("computeAnalytics - monthly history with a bank-reported loan", () => {
  it("counts the loan once", () => {
    const savings = account({ id: "livret", type: "SAVINGS", history: [{ balanceCents: BigInt(16812_00) }] });
    const loan = account({ id: "pret", type: "LOAN", syncId: "woob:lcl:pret1", liabilityCents: BigInt(5099_00), loanAmountCents: BigInt(5000_00) });
    const result = computeAnalytics(
      baseInput({
        accounts: [savings, loan],
        allBalances: [
          { accountId: "livret", recordedAt: new Date("2026-09-15T12:00:00.000Z"), balanceCents: BigInt(11812_00) },
          { accountId: "livret", recordedAt: new Date("2026-10-15T12:00:00.000Z"), balanceCents: BigInt(16812_00) },
          { accountId: "pret", recordedAt: new Date("2026-10-15T12:00:00.000Z"), balanceCents: BigInt(-5099_00) },
        ],
      }),
    );
    const [september, october] = result.performanceRows;
    expect(september.netWorth).toBe(11812_00);
    expect(october.netWorth).toBe(16812_00 - 5099_00);
    // The loan's effect on net worth: +5 000 € in, 5 099 € owed.
    expect(october.delta).toBe(-99_00);
  });
});

// v2.20: the runway on the user's own money - savings once the loans whose
// money still sits on their accounts are repaid.
describe("computeAnalytics - own-funds runway", () => {
  const settings = { ...BASE_SETTINGS, monthlyExpensesCents: BigInt(1000_00) };
  const livret = account({ id: "livret", type: "SAVINGS", history: [{ balanceCents: BigInt(16812_00) }] });
  const studentLoan = account({ id: "pret", type: "LOAN", syncId: "woob:lcl:pret1", liabilityCents: BigInt(5099_00), loanFundsOnAccounts: true });
  const mortgage = account({ id: "immo", type: "LOAN", liabilityCents: BigInt(150000_00) });

  it("takes only the flagged loans out of savings", () => {
    const result = computeAnalytics(baseInput({ settings, accounts: [livret, studentLoan, mortgage] }));
    expect(result.runwayMonths).toBeCloseTo(16.812, 3);
    expect(result.borrowedFundsHeldCents).toBe(BigInt(5099_00));
    expect(result.ownFundsRunwayMonths).toBeCloseTo(11.713, 3);
  });

  it("says nothing without a flagged loan - a mortgage's money is spent", () => {
    const result = computeAnalytics(baseInput({ settings, accounts: [livret, mortgage] }));
    expect(result.ownFundsRunwayMonths).toBeNull();
  });

  it("never goes below zero", () => {
    const big = account({ ...studentLoan, liabilityCents: BigInt(30000_00) });
    expect(computeAnalytics(baseInput({ settings, accounts: [livret, big] })).ownFundsRunwayMonths).toBe(0);
  });
});

// v2.20: net worth since the start of the year, both ends from the history.
describe("computeAnalytics - year change", () => {
  const livret = account({ id: "livret", type: "SAVINGS", history: [{ balanceCents: BigInt(16812_00) }] });
  const at = (iso: string, cents: number) => ({ accountId: "livret", recordedAt: new Date(`${iso}T12:00:00.000Z`), balanceCents: BigInt(cents) });

  it("starts from December when the history reaches back that far", () => {
    const result = computeAnalytics(baseInput({ accounts: [livret], allBalances: [at("2025-11-15", 9000_00), at("2025-12-20", 10000_00), at("2026-03-10", 12000_00), at("2026-07-10", 16812_00)] }));
    expect(result.yearChange).toEqual({ startMonth: "2025-12", startCents: 10000_00, endCents: 16812_00 });
  });

  it("starts from the first month of the year when the history begins there", () => {
    const result = computeAnalytics(baseInput({ accounts: [livret], allBalances: [at("2026-03-10", 12000_00), at("2026-07-10", 16812_00)] }));
    expect(result.yearChange?.startMonth).toBe("2026-03");
  });

  it("says nothing with a single month", () => {
    expect(computeAnalytics(baseInput({ accounts: [livret], allBalances: [at("2026-07-10", 16812_00)] })).yearChange).toBeNull();
  });
});

describe("computeAnalytics with company shares", () => {
  // Same rule as the dashboard (lib/domain/company.ts): the share counts once,
  // as its own bucket, in the KPIs, the goals and the month-end history.
  const companyShares = [
    {
      companyId: "co-1",
      name: "SCI",
      parts: 600,
      totalParts: 1000,
      companyValueCents: BigInt(180_000_00),
      currentAccountCents: BigInt(0),
      valueCents: BigInt(108_000_00),
      history: [
        { isoDate: "2026-05-20", valueCents: 100_000_00 },
        { isoDate: "2026-06-30", valueCents: 108_000_00 },
      ],
    },
  ];

  it("adds the share to net worth and gross assets, in the companies slice", () => {
    const r = computeAnalytics(baseInput({ companyShares }));
    expect(r.hasData).toBe(true);
    expect(r.netWorth).toBe(BigInt(108_000_00));
    expect(r.grossAssets).toBe(BigInt(108_000_00));
    expect(r.allocationSlices).toEqual([expect.objectContaining({ key: "companies", value: 108_000_00 })]);
  });

  it("puts the share in the month-end history, last point of each month", () => {
    const r = computeAnalytics(baseInput({ companyShares }));
    // Exposed through the month-on-month rows and the delta built on them.
    expect(r.performanceRows.map((p) => [p.month, p.netWorth])).toEqual([
      ["2026-05", 100_000_00],
      ["2026-06", 108_000_00],
    ]);
    expect(r.momDelta).toBe(8_000_00);
  });
});

/**
 * Selling at a gain in one wrapper and reinvesting the proceeds in another,
 * with no market move at all, must not change how the portfolio performed.
 * Fictional figures shaped like a real Trade Republic day: the CTO sells A
 * (10 000 for a cost basis of 8 000), the proceeds land on the cash account
 * and go straight into the PEA, which buys D. Prices are identical before and
 * after - only the money moved between the user's own accounts.
 */
describe("computeAnalytics - sale at a gain reinvested in another wrapper", () => {
  const DAY = new Date("2026-03-10T12:00:00.000Z");
  const price = BigInt(100_00);

  function holding(ticker: string, quantity: number, costBasisCents: bigint) {
    return { ticker, name: ticker, quantity: new Decimal(quantity), lastPriceCents: price, costBasisCents };
  }

  /** An index rising 0.6% a month, so the comparison window matters. */
  const index = Array.from({ length: 39 }, (_, i) => ({
    date: new Date(Date.UTC(2023, i, 1, 12)),
    close: 100 * 1.006 ** i,
  }));

  /** Balance snapshots: a year and a half of market gains, then the day itself. */
  function snapshots(after: boolean) {
    const at = (iso: string) => new Date(`${iso}T12:00:00.000Z`);
    return [
      { accountId: "cto", recordedAt: at("2024-06-01"), balanceCents: BigInt(12_000_00) },
      { accountId: "pea", recordedAt: at("2024-06-01"), balanceCents: BigInt(2_500_00) },
      { accountId: "cto", recordedAt: at("2026-03-09"), balanceCents: BigInt(15_000_00) },
      { accountId: "pea", recordedAt: at("2026-03-09"), balanceCents: BigInt(3_000_00) },
      { accountId: "cto", recordedAt: DAY, balanceCents: BigInt(after ? 5_000_00 : 15_000_00) },
      { accountId: "pea", recordedAt: DAY, balanceCents: BigInt(after ? 13_000_00 : 3_000_00) },
    ];
  }

  /** The cash account's side of the day: the sale is credited, then paid into the PEA. */
  function ledger(after: boolean): FlowTransaction[] {
    const tx = (id: string, label: string, amount: number, sourceEventType: string): FlowTransaction => ({
      id, accountId: "cash", date: DAY, label, amountCents: BigInt(amount), isSecuritiesMovement: true,
      isInternalTransfer: true, internalTransferPairId: null, sourceEventType,
    });
    return after
      ? [tx("sell", "A - Verkaufsorder", 10_000_00, "TRADING_TRADE_EXECUTED"), tx("pay-in", "D - PEA", -10_000_00, "PEA_DEPOSIT_DEBIT")]
      : [];
  }

  function scenario(after: boolean): AnalyticsInput {
    return baseInput({
      now: DAY,
      msciWorldHistory: index,
      allBalances: snapshots(after),
      investmentFlows: externalInvestmentFlows(ledger(after), new Set(["cto", "pea"])),
      // What the sync records when the CTO's position A disappears (lot 2).
      sales: after
        ? [{ accountId: "cto", date: DAY, proceedsCents: BigInt(10_000_00), costBasisCents: BigInt(8_000_00) }]
        : [],
      accounts: [
        account({ id: "cash", type: "CHECKING", history: [{ balanceCents: BigInt(1_000_00) }] }),
        account({
          id: "cto",
          type: "INVESTMENT",
          investmentSubtype: "CTO",
          investmentStartDate: new Date("2024-01-15T12:00:00.000Z"),
          taxRatePct: 0.314,
          holdings: after
            ? [holding("B", 50, BigInt(4_000_00))]
            : [holding("A", 100, BigInt(8_000_00)), holding("B", 50, BigInt(4_000_00))],
        }),
        account({
          id: "pea",
          type: "INVESTMENT",
          investmentSubtype: "PEA",
          investmentStartDate: new Date("2025-06-01T12:00:00.000Z"),
          taxRatePct: 0.314,
          holdings: after
            ? [holding("C", 30, BigInt(2_500_00)), holding("D", 100, BigInt(10_000_00))]
            : [holding("C", 30, BigInt(2_500_00))],
        }),
      ],
    });
  }

  const before = computeAnalytics(scenario(false));
  const after = computeAnalytics(scenario(true));

  it("leaves gross assets untouched (sanity check: no market move)", () => {
    expect(after.grossAssets).toBe(before.grossAssets);
  });

  it("keeps the money invested unchanged: a reinvested gain is not a new contribution", () => {
    expect(before.investTotalInvested).toBe(BigInt(14_500_00));
    expect(after.investTotalInvested).toBe(before.investTotalInvested);
  });

  it("shows the realised gain, all years and for the current year", () => {
    expect(before.investTotalRealizedGain).toBe(BigInt(0));
    expect(after.investTotalRealizedGain).toBe(BigInt(2_000_00));
    expect(after.investRealizedGainThisYear).toBe(BigInt(2_000_00));
  });

  it("keeps the total gain (latent + realised) unchanged", () => {
    expect(after.investTotalGain + after.investTotalRealizedGain).toBe(before.investTotalGain + before.investTotalRealizedGain);
  });

  it("keeps the selling account's own return unchanged", () => {
    const cto = (r: typeof before) => r.investPerfRows.find((row) => row.id === "cto")!;
    expect(cto(before).returnPct).toBeCloseTo(25, 6);
    expect(cto(after).returnPct).toBeCloseTo(cto(before).returnPct, 6);
  });

  it("keeps the portfolio return unchanged", () => {
    expect(after.investReturnPct).toBeCloseTo(before.investReturnPct, 6);
  });

  it("keeps the annualised return unchanged", () => {
    expect(after.investCAGR).not.toBeNull();
    expect(after.investCAGR!).toBeCloseTo(before.investCAGR!, 6);
    // 14 500 -> 18 000 with no money added: +24.14 % over the window.
    expect(after.investReturns.twr!.cumulativePct).toBeCloseTo((18_000 / 14_500 - 1) * 100, 6);
  });

  it("keeps the benchmark comparison unchanged", () => {
    expect(after.investReturns.benchmarks!.msciWorld!.cumulativePct).toBeCloseTo(before.investReturns.benchmarks!.msciWorld!.cumulativePct, 6);
    expect(after.investReturns.benchmarks!.msciWorld!.valueCents).toBe(before.investReturns.benchmarks!.msciWorld!.valueCents);
  });

  it("keeps net worth after tax unchanged: the realised gain's tax is now due, not gone", () => {
    expect(after.netWorth).toBe(before.netWorth);
  });

  it("counts that tax as due until the year is marked paid", () => {
    expect(after.unsettledTaxDue).toBe(BigInt(628_00));
    expect(after.taxYears.map((y) => y.year)).toEqual([2026]);
    const paid = computeAnalytics({ ...scenario(true), taxContext: { country: "FR", paidYears: new Set([2026]) } });
    expect(paid.unsettledTaxDue).toBe(BigInt(0));
    // Paid means the cash has left a bank account: the balances carry it from then on.
    expect(paid.netWorth).toBe(after.netWorth + BigInt(628_00));
  });
});

// v2.24, lot 5: runway, company savings plans, cars and the financial net worth.
describe("computeAnalytics - runway counts current accounts", () => {
  const settings = { ...BASE_SETTINGS, monthlyExpensesCents: BigInt(1000_00) };
  const courant = account({ id: "cc", type: "CHECKING", history: [{ balanceCents: BigInt(2500_00) }] });
  const livret = account({ id: "livret", type: "SAVINGS", history: [{ balanceCents: BigInt(6000_00) }] });
  const tickets = account({ id: "tr", type: "MEAL_VOUCHER", history: [{ balanceCents: BigInt(300_00) }] });

  it("divides current + savings accounts by the monthly expenses, meal vouchers left out", () => {
    const result = computeAnalytics(baseInput({ settings, accounts: [courant, livret, tickets] }));
    expect(result.liquidCents).toBe(BigInt(8500_00));
    expect(result.runwayMonths).toBeCloseTo(8.5, 6);
    // The savings-only figure is still there for what reads it.
    expect(result.savingsCents).toBe(BigInt(6000_00));
  });

  // v2.25: the meal voucher type also holds holiday vouchers, and a company
  // savings plan is locked in: neither is cash the runway can spend.
  it("leaves holiday vouchers and a company savings plan out of the cash and the runway", () => {
    const holiday = account({ id: "cv", type: "MEAL_VOUCHER", history: [{ balanceCents: BigInt(400_00) }] });
    const pee = account({ id: "pee", type: "EMPLOYEE_SAVINGS", history: [{ balanceCents: BigInt(3000_00) }] });
    const result = computeAnalytics(baseInput({ settings, accounts: [courant, livret, holiday, pee] }));
    expect(result.liquidCents).toBe(BigInt(8500_00));
    expect(result.runwayMonths).toBeCloseTo(8.5, 6);
    expect(result.grossAssets).toBe(BigInt(11900_00));
  });

  it("takes a flagged loan out of the same liquid total", () => {
    const studentLoan = account({ id: "pret", type: "LOAN", syncId: "woob:x:p", liabilityCents: BigInt(2000_00), loanFundsOnAccounts: true });
    const result = computeAnalytics(baseInput({ settings, accounts: [courant, livret, studentLoan] }));
    expect(result.ownFundsRunwayMonths).toBeCloseTo(6.5, 6);
  });
});

describe("computeAnalytics - company savings plans", () => {
  const pee = account({ id: "pee", type: "EMPLOYEE_SAVINGS", history: [{ balanceCents: BigInt(4000_00) }] });
  const livret = account({ id: "livret", type: "SAVINGS", history: [{ balanceCents: BigInt(6000_00) }] });

  it("is invested, never guaranteed, and has its own allocation bucket", () => {
    const result = computeAnalytics(baseInput({ accounts: [pee, livret] }));
    expect(result.garantis).toBe(BigInt(6000_00));
    expect(result.risques).toBe(BigInt(4000_00));
    expect(result.allocationSlices.map((sl) => [sl.key, sl.value]).sort()).toEqual([["employeeSavings", 4000_00], ["savings", 6000_00]]);
    expect(result.investedPct).toBe(40);
    expect(result.grossAssets).toBe(BigInt(10000_00));
  });

  it("does not pay the bills: out of the runway", () => {
    const settings = { ...BASE_SETTINGS, monthlyExpensesCents: BigInt(1000_00) };
    expect(computeAnalytics(baseInput({ settings, accounts: [pee, livret] })).runwayMonths).toBeCloseTo(6, 6);
  });
});

describe("computeAnalytics - cars and the financial net worth", () => {
  const livret = account({ id: "livret", type: "SAVINGS", history: [{ balanceCents: BigInt(10000_00) }] });
  // Typed a year (365.25 days) before NOW, 15 % a year: worth 17 000 today.
  const typedAt = new Date(NOW.getTime() - 365.25 * 86_400_000);
  const car = account({
    id: "car", type: "AUTOMOBILE", manualValueCents: BigInt(20000_00), liabilityCents: BigInt(5000_00),
    annualDepreciationPct: 0.15, manualValueDate: typedAt,
  });

  it("values a car net of its yearly depreciation", () => {
    const result = computeAnalytics(baseInput({ accounts: [livret, car] }));
    expect(result.grossAssets).toBe(BigInt(27000_00));
    expect(result.netWorth).toBe(BigInt(22000_00));
    expect(result.debtAccounts[0].value).toBe(BigInt(17000_00));
  });

  it("gives the projection each car's value and its yearly rate, and the crypto apart", () => {
    const coins = account({
      id: "coins", type: "CRYPTO",
      holdings: [{ ticker: "COIN", name: "Coin", quantity: new Decimal(2), lastPriceCents: BigInt(1500_00), costBasisCents: BigInt(2000_00) }],
    });
    const plain = account({ id: "plain", type: "AUTOMOBILE", manualValueCents: BigInt(8000_00) });
    const result = computeAnalytics(baseInput({ accounts: [livret, car, plain, coins] }));
    expect(result.projectionInputs.vehicles).toEqual([
      { valueCents: 17000_00, annualDepreciationRate: 0.15 },
      { valueCents: 8000_00, annualDepreciationRate: 0 },
    ]);
    expect(result.projectionInputs.cryptoCents).toBe(3000_00);
  });

  it("leaves the car and its own loan out of the financial net worth", () => {
    const result = computeAnalytics(baseInput({ accounts: [livret, car] }));
    expect(result.hasVehicles).toBe(true);
    expect(result.financialNetWorth).toBe(BigInt(10000_00));
  });

  it("equals the net worth when there is no car", () => {
    const result = computeAnalytics(baseInput({ accounts: [livret] }));
    expect(result.hasVehicles).toBe(false);
    expect(result.financialNetWorth).toBe(result.netWorth);
  });

  it("measures a goal on the financial net worth when asked to", () => {
    const goals = [
      { id: "g1", name: "Total", targetCents: BigInt(44000_00), targetDate: null, accountId: null },
      { id: "g2", name: "Financier", targetCents: BigInt(20000_00), targetDate: null, accountId: null, basis: "FINANCIAL" },
    ];
    const result = computeAnalytics(baseInput({ accounts: [livret, car], goals }));
    expect(result.goals.map((g) => [g.basis, g.currentCents, g.pct])).toEqual([
      ["NET_WORTH", BigInt(22000_00), 50],
      ["FINANCIAL", BigInt(10000_00), 50],
    ]);
  });
});
