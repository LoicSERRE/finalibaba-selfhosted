import { describe, expect, it } from "vitest";
import { peaFifthAnniversary, peaRate, suggestedAccountRate, suggestedRates, type TaxProfile } from "@/lib/domain/tax-profile";

const PFU: TaxProfile = { incomeTaxOption: "PFU", marginalIncomeTaxRate: 0.11, socialLeviesRate: 0.186 };
// The progressive scale at a 0 % marginal rate: a student or an apprentice.
const SCALE_0: TaxProfile = { incomeTaxOption: "BAREME", marginalIncomeTaxRate: 0, socialLeviesRate: 0.186 };
const NOW = new Date("2026-12-17T12:00:00.000Z");

describe("the tax profile's suggested rates", () => {
  it("suggests the 31.4 % flat tax on CTO and crypto under the PFU, 18.6 % on a PEA", () => {
    expect(suggestedRates(PFU)).toEqual({ cto: 0.314, crypto: 0.314, pea: 0.186 });
  });

  it("suggests the social levies alone under the progressive scale at 0 %", () => {
    expect(suggestedRates(SCALE_0)).toEqual({ cto: 0.186, crypto: 0.186, pea: 0.186 });
  });

  it("adds the marginal rate under the progressive scale", () => {
    expect(suggestedRates({ ...SCALE_0, marginalIncomeTaxRate: 0.3 }).cto).toBeCloseTo(0.486, 6);
  });

  it("taxes a PEA under 5 years like a CTO, and at the social levies from its fifth anniversary", () => {
    expect(peaRate(PFU, new Date("2025-12-22T12:00:00.000Z"), NOW)).toBeCloseTo(0.314, 6);
    expect(peaRate(PFU, new Date("2021-12-17T12:00:00.000Z"), NOW)).toBeCloseTo(0.186, 6);
    expect(peaRate(PFU, new Date("2021-12-18T12:00:00.000Z"), NOW)).toBeCloseTo(0.314, 6);
    expect(peaRate(PFU, null, NOW)).toBeCloseTo(0.186, 6);
  });

  it("has no say on an account that is not taxed on gains, or a wrapper it does not model", () => {
    const base = { type: "INVESTMENT", investmentSubtype: "CTO", taxTreatment: "TAXABLE", investmentStartDate: null };
    expect(suggestedAccountRate(PFU, base, NOW)).toBeCloseTo(0.314, 6);
    expect(suggestedAccountRate(PFU, { ...base, taxTreatment: "EXEMPT" }, NOW)).toBeNull();
    expect(suggestedAccountRate(PFU, { ...base, investmentSubtype: "Assurance-vie" }, NOW)).toBeNull();
    expect(suggestedAccountRate(PFU, { ...base, type: "SAVINGS" }, NOW)).toBeNull();
    expect(suggestedAccountRate(PFU, { ...base, type: "CRYPTO", investmentSubtype: null }, NOW)).toBeCloseTo(0.314, 6);
  });
});

// v2.25.1: a PEA its owner means to keep past 5 years. Its latent tax is "what
// closing it would cost", and closing it after 5 years costs the social levies.
describe("a PEA kept past its fifth anniversary", () => {
  const SCALE_11: TaxProfile = { ...SCALE_0, marginalIncomeTaxRate: 0.11 };
  const young = new Date("2025-01-15T12:00:00.000Z");
  const pea = { type: "INVESTMENT", investmentSubtype: "PEA", taxTreatment: "TAXABLE", investmentStartDate: young };

  it("is taxed at the social levies alone, before 5 years, when its owner keeps it", () => {
    expect(peaRate(SCALE_11, young, NOW)).toBeCloseTo(0.296, 6);
    expect(peaRate(SCALE_11, young, NOW, true)).toBeCloseTo(0.186, 6);
    expect(suggestedAccountRate(SCALE_11, pea, NOW)).toBeCloseTo(0.296, 6);
    expect(suggestedAccountRate(SCALE_11, { ...pea, peaKeptPastFiveYears: true }, NOW)).toBeCloseTo(0.186, 6);
  });

  it("changes nothing on a CTO", () => {
    const cto = { ...pea, investmentSubtype: "CTO", peaKeptPastFiveYears: true };
    expect(suggestedAccountRate(SCALE_11, cto, NOW)).toBeCloseTo(0.296, 6);
  });

  it("names the day the 5 years are reached: the fifth anniversary of the first pay-in", () => {
    expect(peaFifthAnniversary(young).toISOString().slice(0, 10)).toBe("2030-01-15");
    // A 29 February start reaches it on 1 March, like peaPastFiveYears counts.
    expect(peaFifthAnniversary(new Date("2024-02-29T12:00:00.000Z")).toISOString().slice(0, 10)).toBe("2029-03-01");
  });
});
