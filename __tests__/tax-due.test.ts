import { describe, expect, it } from "vitest";
import { computeTaxDue, type TaxDueAccount, type TaxDueSale } from "@/lib/domain/tax-due";

/**
 * Tax owed on realised gains. All figures are fictional; the rates are the
 * ones a French profile suggests (PFU 31.4 %, or the progressive scale at a
 * 0 % marginal rate, which leaves the 18.6 % social levies alone).
 */

const CTO: TaxDueAccount = { id: "cto", type: "INVESTMENT", investmentSubtype: "CTO", taxTreatment: "TAXABLE", taxRatePct: 0.314 };
// TAXABLE at the social levies rate, as a PEA is set up so its latent tax counts them.
const PEA: TaxDueAccount = { id: "pea", type: "INVESTMENT", investmentSubtype: "PEA", taxTreatment: "TAXABLE", taxRatePct: 0.186 };
const CRYPTO: TaxDueAccount = { id: "crypto", type: "CRYPTO", investmentSubtype: null, taxTreatment: "TAXABLE", taxRatePct: 0.314 };
const ACCOUNTS = [CTO, PEA, CRYPTO];

const sale = (accountId: string, date: string, proceeds: number, cost: number): TaxDueSale => ({
  accountId,
  date: new Date(`${date}T12:00:00.000Z`),
  proceedsCents: BigInt(proceeds * 100),
  costBasisCents: BigInt(cost * 100),
});

const FR = { country: "FR", paidYears: new Set<number>(), now: new Date("2026-12-17T12:00:00.000Z") };

describe("computeTaxDue", () => {
  it("taxes a CTO gain at the account's rate: 2 000 EUR at the 31.4 % flat tax is 628 EUR", () => {
    const { years, unsettledCents } = computeTaxDue([sale("cto", "2026-03-10", 10_000, 8_000)], ACCOUNTS, FR);
    expect(years).toHaveLength(1);
    expect(years[0].taxCents).toBe(BigInt(628_00));
    expect(unsettledCents).toBe(BigInt(628_00));
  });

  it("follows the rate the profile chose: the progressive scale at 0 % leaves 18.6 %, 372 EUR", () => {
    const scale = [{ ...CTO, taxRatePct: 0.186 }];
    expect(computeTaxDue([sale("cto", "2026-03-10", 10_000, 8_000)], scale, FR).unsettledCents).toBe(BigInt(372_00));
  });

  it("is due on 15 September of the next year, and no longer counts once that has passed", () => {
    const sales = [sale("cto", "2026-03-10", 10_000, 8_000)];
    const [year] = computeTaxDue(sales, ACCOUNTS, FR).years;
    expect(year.dueDate!.toISOString().slice(0, 10)).toBe("2027-09-15");
    expect(year.settled).toBe(false);
    const dueDay = computeTaxDue(sales, ACCOUNTS, { ...FR, now: new Date("2027-09-15T12:00:00.000Z") });
    expect(dueDay.years[0].settled).toBe(false);
    const later = computeTaxDue(sales, ACCOUNTS, { ...FR, now: new Date("2027-09-16T12:00:00.000Z") });
    expect(later.years[0].settled).toBe(true);
    expect(later.unsettledCents).toBe(BigInt(0));
  });

  it("stops counting a year the user marked paid", () => {
    const result = computeTaxDue([sale("cto", "2026-03-10", 10_000, 8_000)], ACCOUNTS, { ...FR, paidYears: new Set([2026]) });
    expect(result.years[0].taxCents).toBe(BigInt(628_00));
    expect(result.unsettledCents).toBe(BigInt(0));
  });

  it("never taxes a sale inside a PEA, even one set TAXABLE for its latent social levies", () => {
    expect(computeTaxDue([sale("pea", "2026-03-10", 10_000, 8_000)], ACCOUNTS, FR).years).toEqual([]);
  });

  it("nets a loss against a gain of the same year", () => {
    const { years } = computeTaxDue(
      [sale("cto", "2026-03-10", 10_000, 8_000), sale("cto", "2026-06-01", 1_500, 2_000)],
      ACCOUNTS,
      FR,
    );
    expect(years[0].realizedGainCents).toBe(BigInt(1_500_00));
    expect(years[0].taxCents).toBe(BigInt(471_00));
  });

  it("carries a French net loss forward to later gains, and not past 10 years", () => {
    const sales = [sale("cto", "2020-05-01", 1_000, 1_600), sale("cto", "2026-03-10", 10_000, 8_000)];
    const [, y2026] = computeTaxDue(sales, ACCOUNTS, FR).years;
    expect(y2026.lossUsedCents).toBe(BigInt(600_00));
    expect(y2026.taxCents).toBe(BigInt(439_60));

    const old = [sale("cto", "2015-05-01", 1_000, 1_600), sale("cto", "2026-03-10", 10_000, 8_000)];
    expect(computeTaxDue(old, ACCOUNTS, FR).years[1].lossUsedCents).toBe(BigInt(0));
  });

  it("does not carry losses forward outside France", () => {
    const sales = [sale("cto", "2025-05-01", 1_000, 1_600), sale("cto", "2026-03-10", 10_000, 8_000)];
    const result = computeTaxDue(sales, ACCOUNTS, { ...FR, country: "DE" });
    expect(result.years[1].taxCents).toBe(BigInt(628_00));
    expect(result.years[1].dueDate).toBeNull();
  });

  it("exempts a French year whose crypto disposals total 305 EUR or less, and taxes one above it", () => {
    const small = computeTaxDue([sale("crypto", "2026-04-01", 305, 100)], ACCOUNTS, FR).years[0];
    expect(small.cryptoExempt).toBe(true);
    expect(small.taxCents).toBe(BigInt(0));

    const large = computeTaxDue([sale("crypto", "2026-04-01", 306, 100)], ACCOUNTS, FR).years[0];
    expect(large.cryptoExempt).toBe(false);
    expect(large.taxCents).toBe(BigInt(Math.round(206_00 * 0.314)));
  });

  it("keeps crypto and securities apart: a crypto loss does not offset a CTO gain", () => {
    const { years } = computeTaxDue(
      [sale("cto", "2026-03-10", 10_000, 8_000), sale("crypto", "2026-04-01", 1_000, 2_000)],
      ACCOUNTS,
      FR,
    );
    expect(years[0].taxCents).toBe(BigInt(628_00));
  });

  it("flags a gain on a taxable account with no rate instead of inventing one", () => {
    const unrated = [{ ...CTO, taxRatePct: null }];
    const [year] = computeTaxDue([sale("cto", "2026-03-10", 10_000, 8_000)], unrated, FR).years;
    expect(year.taxCents).toBe(BigInt(0));
    expect(year.hasUnratedGain).toBe(true);
  });
});
