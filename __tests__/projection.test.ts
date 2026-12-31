import { describe, expect, it } from "vitest";
import { timeWeightedReturn, type TwrResult } from "@/lib/domain/investment-returns";
import {
  annualizedTwr,
  blendedReturnRate,
  contributionInvestedShare,
  projectNetWorth,
  projectNetWorthSplit,
  projectScenarios,
  projectionReturnBasis,
  scenarioRatesAround,
  type ScenarioParams,
} from "@/lib/domain/projection";

describe("projectNetWorth", () => {
  it("year 0 always equals the current net worth exactly", () => {
    const points = projectNetWorth({
      currentCents: 123_456_00,
      annualContributionCents: 5_000_00,
      annualReturnRate: 0.07,
      horizonYears: 30,
    });
    expect(points[0]).toEqual({ year: 0, netWorthCents: 123_456_00, netWorthAfterTaxCents: 123_456_00 });
  });

  it("stays flat with zero contribution and zero return", () => {
    const points = projectNetWorth({
      currentCents: 10_000_00,
      annualContributionCents: 0,
      annualReturnRate: 0,
      horizonYears: 5,
    });
    expect(points.map((p) => p.netWorthCents)).toEqual([10_000_00, 10_000_00, 10_000_00, 10_000_00, 10_000_00, 10_000_00]);
  });

  it("compounds correctly with no contribution (pure growth)", () => {
    const points = projectNetWorth({
      currentCents: 10_000_00,
      annualContributionCents: 0,
      annualReturnRate: 0.1,
      horizonYears: 2,
    });
    // 10_000 * 1.1^2 = 12_100
    expect(points[2].netWorthCents).toBe(Math.round(10_000_00 * 1.1 ** 2));
  });

  it("adds contributions linearly with zero return", () => {
    const points = projectNetWorth({
      currentCents: 10_000_00,
      annualContributionCents: 2_000_00,
      annualReturnRate: 0,
      horizonYears: 3,
    });
    expect(points[3].netWorthCents).toBe(10_000_00 + 2_000_00 * 3);
  });

  it("matches the closed-form lump-sum + annuity formula at year 10", () => {
    const currentCents = 50_000_00;
    const annualContributionCents = 6_000_00;
    const r = 0.06;
    const points = projectNetWorth({
      currentCents,
      annualContributionCents,
      annualReturnRate: r,
      horizonYears: 10,
    });
    const expected = currentCents * (1 + r) ** 10 + (annualContributionCents * ((1 + r) ** 10 - 1)) / r;
    expect(points[10].netWorthCents).toBe(Math.round(expected));
  });

  it("defaults to no tax applied (netWorthAfterTaxCents equals netWorthCents)", () => {
    const points = projectNetWorth({
      currentCents: 10_000_00,
      annualContributionCents: 2_000_00,
      annualReturnRate: 0.07,
      horizonYears: 5,
    });
    for (const p of points) {
      expect(p.netWorthAfterTaxCents).toBe(p.netWorthCents);
    }
  });

  it("taxes only the projected gain, never the contributions (hand-computed)", () => {
    const currentCents = 10_000_00;
    const annualContributionCents = 1_000_00;
    const r = 0.05;
    const effectiveTaxRate = 0.3;
    const points = projectNetWorth({
      currentCents,
      annualContributionCents,
      annualReturnRate: r,
      horizonYears: 3,
      effectiveTaxRate,
    });
    // year 3: NW = 10_000*1.05^3 + 1_000*((1.05^3-1)/0.05)
    const netWorthCents = currentCents * 1.05 ** 3 + (annualContributionCents * (1.05 ** 3 - 1)) / 0.05;
    const cumulativeContributions = annualContributionCents * 3;
    const gainCents = netWorthCents - currentCents - cumulativeContributions;
    const expectedAfterTax = netWorthCents - gainCents * effectiveTaxRate;
    expect(points[3].netWorthCents).toBe(Math.round(netWorthCents));
    expect(points[3].netWorthAfterTaxCents).toBe(Math.round(expectedAfterTax));
    // Sanity: after-tax must be strictly less than pre-tax once there's a real gain.
    expect(points[3].netWorthAfterTaxCents).toBeLessThan(points[3].netWorthCents);
  });

  it("never taxes a loss (negative return, zero contribution)", () => {
    const points = projectNetWorth({
      currentCents: 10_000_00,
      annualContributionCents: 0,
      annualReturnRate: -0.1,
      horizonYears: 2,
      effectiveTaxRate: 0.3,
    });
    // NW(2) = 10_000 * 0.9^2 = 8_100 - a loss, gain(t) < 0, so no tax is
    // applied and after-tax must equal pre-tax exactly (mirrors
    // totalLatentTax's own "only positive gains are taxed" rule).
    expect(points[2].netWorthCents).toBeLessThan(1_000_000);
    expect(points[2].netWorthAfterTaxCents).toBe(points[2].netWorthCents);
  });

  it("year 0 is never taxed even with a nonzero rate (no gain yet)", () => {
    const points = projectNetWorth({
      currentCents: 50_000_00,
      annualContributionCents: 0,
      annualReturnRate: 0.08,
      horizonYears: 1,
      effectiveTaxRate: 0.3,
    });
    expect(points[0].netWorthAfterTaxCents).toBe(50_000_00);
  });
});

describe("projectNetWorthSplit", () => {
  it("year 0 equals liquid + invested + fixed exactly", () => {
    const points = projectNetWorthSplit({
      liquidCurrentCents: 20_000_00,
      investedCurrentCents: 50_000_00,
      fixedCurrentCents: 100_000_00,
      annualContributionCents: 6_000_00,
      liquidReturnRate: 0.02,
      investedReturnRate: 0.07,
      horizonYears: 10,
    });
    expect(points[0].netWorthCents).toBe(170_000_00);
    expect(points[0].netWorthAfterTaxCents).toBe(170_000_00);
  });

  it("fixedCurrentCents never grows - a fixed offset with 0/0 growing balance stays flat", () => {
    const points = projectNetWorthSplit({
      liquidCurrentCents: 0,
      investedCurrentCents: 0,
      fixedCurrentCents: 250_000_00,
      annualContributionCents: 0,
      liquidReturnRate: 0.02,
      investedReturnRate: 0.07,
      horizonYears: 20,
    });
    for (const p of points) {
      expect(p.netWorthCents).toBe(250_000_00);
    }
  });

  it("splits both the current balance and the contribution proportionally to today's real split (hand-computed)", () => {
    // 25% liquid / 75% invested today - the contribution should follow the
    // exact same proportions, not an even 50/50 or all-invested default.
    const liquidCurrentCents = 25_000_00;
    const investedCurrentCents = 75_000_00;
    const annualContributionCents = 4_000_00;
    const liquidReturnRate = 0.02;
    const investedReturnRate = 0.08;
    const horizonYears = 5;

    const points = projectNetWorthSplit({
      liquidCurrentCents,
      investedCurrentCents,
      fixedCurrentCents: 0,
      annualContributionCents,
      liquidReturnRate,
      investedReturnRate,
      horizonYears,
    });

    const investedContribution = annualContributionCents * 0.75;
    const liquidContribution = annualContributionCents * 0.25;
    const expectedInvested =
      investedCurrentCents * (1 + investedReturnRate) ** horizonYears +
      (investedContribution * ((1 + investedReturnRate) ** horizonYears - 1)) / investedReturnRate;
    const expectedLiquid =
      liquidCurrentCents * (1 + liquidReturnRate) ** horizonYears +
      (liquidContribution * ((1 + liquidReturnRate) ** horizonYears - 1)) / liquidReturnRate;

    expect(points[horizonYears].netWorthCents).toBe(Math.round(expectedInvested + expectedLiquid));
  });

  it("puts 100% of fresh contributions into the liquid bucket when there's no current liquid/invested balance", () => {
    const points = projectNetWorthSplit({
      liquidCurrentCents: 0,
      investedCurrentCents: 0,
      fixedCurrentCents: 0,
      annualContributionCents: 1_000_00,
      liquidReturnRate: 0,
      investedReturnRate: 0.1,
      horizonYears: 3,
    });
    // With 0 growing balance, only liquidReturnRate=0 applies - invested at
    // 10% never gets a share, so the total is exactly the linear sum of
    // contributions, not compounded at the higher rate.
    expect(points[3].netWorthCents).toBe(3_000_00);
  });

  it("applies effectiveTaxRate to the invested bucket's gain only, never to the liquid bucket", () => {
    const points = projectNetWorthSplit({
      liquidCurrentCents: 50_000_00,
      investedCurrentCents: 50_000_00,
      fixedCurrentCents: 0,
      annualContributionCents: 0,
      liquidReturnRate: 0.03,
      investedReturnRate: 0.08,
      horizonYears: 5,
      effectiveTaxRate: 0.3,
    });

    const investedOnly = projectNetWorth({
      currentCents: 50_000_00,
      annualContributionCents: 0,
      annualReturnRate: 0.08,
      horizonYears: 5,
      effectiveTaxRate: 0.3,
    });
    const liquidOnly = projectNetWorth({
      currentCents: 50_000_00,
      annualContributionCents: 0,
      annualReturnRate: 0.03,
      horizonYears: 5,
    });

    expect(points[5].netWorthAfterTaxCents).toBe(investedOnly[5].netWorthAfterTaxCents + liquidOnly[5].netWorthAfterTaxCents);
    // Sanity: the split's after-tax figure reflects only the invested
    // bucket being taxed, so it must be strictly less than its own pre-tax
    // total (both buckets have positive gain here).
    expect(points[5].netWorthAfterTaxCents).toBeLessThan(points[5].netWorthCents);
  });

  it("deducts tax already owed today from year 0, so the chart opens on the figure every other screen shows", () => {
    // The defect: only FUTURE gains were taxed, so year 0 came out equal to
    // the pre-tax total - the chart opened on a number the KPI card above it
    // had already reduced by exactly this amount.
    const points = projectNetWorthSplit({
      liquidCurrentCents: 0,
      investedCurrentCents: 200_000_00,
      fixedCurrentCents: 0,
      annualContributionCents: 0,
      liquidReturnRate: 0,
      investedReturnRate: 0.05,
      horizonYears: 10,
      effectiveTaxRate: 0.3,
      currentLatentTaxCents: 30_000_00,
    });

    expect(points[0].netWorthCents).toBe(200_000_00);
    expect(points[0].netWorthAfterTaxCents).toBe(170_000_00);
    // And it stays deducted - holding the position longer does not make an
    // already-owed liability disappear.
    expect(points[10].netWorthCents - points[10].netWorthAfterTaxCents).toBeGreaterThanOrEqual(30_000_00);
  });

  it("leaves both series identical when nothing is owed and nothing is taxable", () => {
    const points = projectNetWorthSplit({
      liquidCurrentCents: 10_000_00,
      investedCurrentCents: 0,
      fixedCurrentCents: 0,
      annualContributionCents: 0,
      liquidReturnRate: 0.02,
      investedReturnRate: 0.07,
      horizonYears: 5,
    });

    for (const p of points) expect(p.netWorthAfterTaxCents).toBe(p.netWorthCents);
  });
});

// v2.26: three scenarios on the invested return, crypto and cars apart, and
// a choice between current and constant euros. Fictional figures throughout.
// 2 500 in savings accounts and 7 500 invested today: a habit of 75 %.
describe("contributionInvestedShare", () => {
  const TODAY = { liquidCurrentCents: 2_500_00, investedCurrentCents: 7_500_00 };

  it("follows today's split until the user chooses", () => {
    expect(contributionInvestedShare({ ...TODAY, chosenInvestedShare: null })).toBe(0.75);
    expect(contributionInvestedShare({ liquidCurrentCents: 0, investedCurrentCents: 0, chosenInvestedShare: null })).toBe(0);
  });

  it("is the user's choice, 0 included, even with nothing saved yet", () => {
    expect(contributionInvestedShare({ ...TODAY, chosenInvestedShare: 0 })).toBe(0);
    expect(contributionInvestedShare({ ...TODAY, chosenInvestedShare: 1 })).toBe(1);
    expect(contributionInvestedShare({ liquidCurrentCents: 0, investedCurrentCents: 0, chosenInvestedShare: 0.6 })).toBeCloseTo(0.6, 10);
  });
});

describe("projectScenarios", () => {
  const BASE: ScenarioParams = {
    liquidCurrentCents: 0,
    investedCurrentCents: 0,
    cryptoCurrentCents: 0,
    vehicles: [],
    fixedCurrentCents: 0,
    annualContributionCents: 0,
    liquidReturnRate: 0,
    investedReturnRates: { pessimistic: 0.04, central: 0.07, optimistic: 0.09 },
    horizonYears: 10,
    inflationRate: 0.02,
    realTerms: false,
  };

  it("differs between scenarios by the invested return alone", () => {
    const s = projectScenarios({ ...BASE, investedCurrentCents: 100_000_00, liquidCurrentCents: 10_000_00, liquidReturnRate: 0.03 });
    const livret = 10_000_00 * 1.03 ** 10;
    expect(s.pessimistic[10].netWorthCents).toBe(Math.round(100_000_00 * 1.04 ** 10 + livret));
    expect(s.central[10].netWorthCents).toBe(Math.round(100_000_00 * 1.07 ** 10 + livret));
    expect(s.optimistic[10].netWorthCents).toBe(Math.round(100_000_00 * 1.09 ** 10 + livret));
    expect(s.pessimistic[0].netWorthCents).toBe(110_000_00);
  });

  it("keeps crypto at its value today in every scenario", () => {
    const s = projectScenarios({ ...BASE, cryptoCurrentCents: 5_000_00 });
    for (const points of [s.pessimistic, s.central, s.optimistic]) {
      expect(points.map((p) => p.netWorthCents)).toEqual(Array(11).fill(5_000_00));
    }
  });

  it("depreciates each car at its own rate, a car without one keeping its value", () => {
    const s = projectScenarios({
      ...BASE,
      horizonYears: 2,
      vehicles: [
        { valueCents: 20_000_00, annualDepreciationRate: 0.1 },
        { valueCents: 5_000_00, annualDepreciationRate: 0 },
      ],
      fixedCurrentCents: -3_000_00, // a car loan, held constant
    });
    expect(s.central.map((p) => p.netWorthCents)).toEqual([22_000_00, 20_000_00, 18_200_00]);
  });

  it("deflates every point in constant euros, year 0 unchanged", () => {
    const nominal = projectScenarios({ ...BASE, investedCurrentCents: 100_000_00 });
    const real = projectScenarios({ ...BASE, investedCurrentCents: 100_000_00, realTerms: true });
    expect(real.central[0].netWorthCents).toBe(100_000_00);
    expect(real.central[10].netWorthCents).toBe(Math.round((100_000_00 * 1.07 ** 10) / 1.02 ** 10));
    expect(real.central[10].netWorthCents).toBeLessThan(nominal.central[10].netWorthCents);
  });

  it("sends the contributions where the user chose, today's balances untouched (hand-computed)", () => {
    // 1 000 a year for two years, 80 % at 10 % and 20 % at 0 %.
    const s = projectScenarios({
      ...BASE,
      horizonYears: 2,
      liquidCurrentCents: 10_000_00,
      investedCurrentCents: 10_000_00,
      annualContributionCents: 1_000_00,
      chosenInvestedShare: 0.8,
      investedReturnRates: { pessimistic: 0, central: 0.1, optimistic: 0.1 },
    });
    // Invested 12 100 + 800 * 2.1 = 13 780, savings 10 000 + 200 * 2 = 10 400.
    expect(s.central[2].netWorthCents).toBe(24_180_00);
    expect(s.pessimistic[2].netWorthCents).toBe(22_000_00);
    expect(s.central[0].netWorthCents).toBe(20_000_00);
  });

  it("gives crypto no share of future contributions", () => {
    // Half invested, half livret once crypto is left out: 500 a year each.
    const s = projectScenarios({
      ...BASE,
      horizonYears: 2,
      liquidCurrentCents: 10_000_00,
      investedCurrentCents: 10_000_00,
      cryptoCurrentCents: 80_000_00,
      annualContributionCents: 1_000_00,
      investedReturnRates: { pessimistic: 0.1, central: 0.1, optimistic: 0.1 },
    });
    const invested = 10_000_00 * 1.1 ** 2 + 500_00 * 2.1;
    const livret = 10_000_00 + 500_00 * 2;
    expect(s.central[2].netWorthCents).toBe(Math.round(invested + livret + 80_000_00));
  });

  it("deducts the latent tax in constant euros as well", () => {
    const s = projectScenarios({
      ...BASE,
      investedCurrentCents: 100_000_00,
      effectiveTaxRate: 0.3,
      currentLatentTaxCents: 10_000_00,
      realTerms: true,
    });
    expect(s.central[0].netWorthAfterTaxCents).toBe(90_000_00);
    const gain = 100_000_00 * 1.07 ** 10 - 100_000_00;
    expect(s.central[10].netWorthAfterTaxCents).toBe(
      Math.round((100_000_00 + gain * 0.7 - 10_000_00) / 1.02 ** 10),
    );
  });
});

// The central rate of the projection, from the portfolio's own history.
// Fictional figures throughout.
describe("blendedReturnRate", () => {
  const REFERENCE = { referenceRate: 0.07, referenceYears: 10 };

  it("is the reference without any history", () => {
    expect(blendedReturnRate({ historyYears: 0, measuredRate: 0.2, ...REFERENCE })).toBeCloseTo(0.07, 10);
    expect(blendedReturnRate({ historyYears: 0, measuredRate: 0.2, referenceRate: 0.05, referenceYears: 0 })).toBeCloseTo(0.05, 10);
  });

  it("weighs two years at 20 % against ten years at 7 %", () => {
    // (2 * 20 + 10 * 7) / 12
    expect(blendedReturnRate({ historyYears: 2, measuredRate: 0.2, ...REFERENCE })).toBeCloseTo(0.0917, 4);
  });

  it("lets a negative return pull the rate down, below zero if it lasted", () => {
    // (3 * -10 + 10 * 7) / 13, then (10 * -20 + 10 * 7) / 20
    expect(blendedReturnRate({ historyYears: 3, measuredRate: -0.1, ...REFERENCE })).toBeCloseTo(0.4 / 13, 10);
    expect(blendedReturnRate({ historyYears: 10, measuredRate: -0.2, ...REFERENCE })).toBeCloseTo(-0.065, 10);
  });

  it("is the measured return alone when the reference weighs nothing", () => {
    expect(blendedReturnRate({ historyYears: 2, measuredRate: 0.2, referenceRate: 0.07, referenceYears: 0 })).toBeCloseTo(0.2, 10);
  });
});

const twr = (days: number, cumulativePct: number): TwrResult => ({
  since: new Date("2026-01-01T00:00:00.000Z"),
  days,
  cumulativePct,
  annualizedPct: null,
  startValueCents: BigInt(10_000_00),
});

describe("annualizedTwr", () => {
  it("annualises under a year, where the performance section gives no annual rate", () => {
    const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
    const halfYear = timeWeightedReturn(
      [
        { day: day("2026-01-01"), valueCents: BigInt(1_000_00) },
        { day: day("2026-07-02"), valueCents: BigInt(1_050_00) },
      ],
      [],
    )!;
    expect(halfYear.annualizedPct).toBeNull();
    // 182 days at +5 %: 1.05^(365.25 / 182) - 1
    expect(annualizedTwr(halfYear)).toBeCloseTo(1.05 ** (365.25 / 182) - 1, 10);
  });

  it("has nothing to say under 30 days, or without a usable series", () => {
    expect(annualizedTwr(null)).toBeNull();
    expect(annualizedTwr(twr(0, 0))).toBeNull();
    expect(annualizedTwr(twr(29, 5))).toBeNull();
    expect(annualizedTwr(twr(30, 5))).not.toBeNull();
    // A flow larger than the day's value turns the growth factor negative.
    expect(annualizedTwr(twr(90, -120))).toBeNull();
    expect(annualizedTwr(twr(90, Number.NaN))).toBeNull();
  });
});

describe("projectionReturnBasis", () => {
  const REFERENCE = { referenceRate: 0.07, referenceYears: 10 };

  it("keeps the reference, and no measured figure, on a very short history", () => {
    // Unfloored, +5 % in two days annualises to a central rate above 400 %.
    expect(projectionReturnBasis(twr(2, 5), REFERENCE)).toEqual({ measured: null, referencePct: 7, centralPct: 7 });
    expect(projectionReturnBasis(null, REFERENCE)).toEqual({ measured: null, referencePct: 7, centralPct: 7 });
  });

  it("stays close to the reference on a short one", () => {
    const basis = projectionReturnBasis(twr(60, 5), REFERENCE);
    expect(basis.measured?.months).toBe(2);
    expect(basis.centralPct).toBeCloseTo(7.45, 10);
  });

  it("gives percentages rounded to two decimals and the history in months", () => {
    // Two years at 20 % a year.
    expect(projectionReturnBasis(twr(730.5, 44), REFERENCE)).toEqual({
      measured: { pct: 20, months: 24 },
      referencePct: 7,
      centralPct: 9.17,
    });
  });
});

describe("scenarioRatesAround", () => {
  it("puts the pessimistic scenario 3 points under the central one, the optimistic 2 above", () => {
    expect(scenarioRatesAround(7)).toEqual({ pessimistic: 4, central: 7, optimistic: 9 });
    expect(scenarioRatesAround(9.17)).toEqual({ pessimistic: 6.17, central: 9.17, optimistic: 11.17 });
    expect(scenarioRatesAround(1.1)).toEqual({ pessimistic: -1.9, central: 1.1, optimistic: 3.1 });
  });
});
