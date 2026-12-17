import { describe, expect, it } from "vitest";
import { peaRate, suggestedAccountRate, suggestedRates, type TaxProfile } from "@/lib/domain/tax-profile";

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
