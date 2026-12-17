import { describe, expect, it } from "vitest";
import { depreciatedValueCents } from "@/lib/domain/depreciation";

const ENTERED = new Date("2025-07-28T12:00:00.000Z");
const car = (overrides: Partial<Parameters<typeof depreciatedValueCents>[0]> = {}) => ({
  type: "AUTOMOBILE",
  manualValueCents: BigInt(20000_00),
  annualDepreciationPct: 0.15,
  manualValueDate: ENTERED,
  ...overrides,
});

describe("depreciatedValueCents", () => {
  it("takes the yearly rate off, compounded, from the day the value was typed", () => {
    // 365.25 days = one year: 20 000 x 0.85.
    const oneYear = new Date(ENTERED.getTime() + 365.25 * 86_400_000);
    expect(depreciatedValueCents(car(), oneYear)).toBe(BigInt(17000_00));
    const twoYears = new Date(ENTERED.getTime() + 2 * 365.25 * 86_400_000);
    expect(depreciatedValueCents(car(), twoYears)).toBe(BigInt(14450_00));
  });

  it("slides within the year instead of dropping once", () => {
    const halfYear = new Date(ENTERED.getTime() + (365.25 / 2) * 86_400_000);
    // 20 000 x 0.85^0.5 = 18 439.088...
    expect(depreciatedValueCents(car(), halfYear)).toBe(BigInt(1843909));
  });

  it("keeps the typed value without a rate, without a date, or for a property", () => {
    const later = new Date("2027-07-28T12:00:00.000Z");
    expect(depreciatedValueCents(car({ annualDepreciationPct: null }), later)).toBe(BigInt(20000_00));
    expect(depreciatedValueCents(car({ annualDepreciationPct: 0 }), later)).toBe(BigInt(20000_00));
    expect(depreciatedValueCents(car({ manualValueDate: null }), later)).toBe(BigInt(20000_00));
    expect(depreciatedValueCents(car({ type: "REAL_ESTATE" }), later)).toBe(BigInt(20000_00));
    // Callers that never load the columns get the old behaviour.
    expect(depreciatedValueCents({ type: "AUTOMOBILE", manualValueCents: BigInt(20000_00) }, later)).toBe(BigInt(20000_00));
  });

  it("never appreciates on a date in the future and never goes below zero", () => {
    expect(depreciatedValueCents(car(), new Date("2025-01-01T00:00:00.000Z"))).toBe(BigInt(20000_00));
    expect(depreciatedValueCents(car({ annualDepreciationPct: 5 }), new Date("2027-07-28T12:00:00.000Z"))).toBe(BigInt(0));
    expect(depreciatedValueCents(car({ manualValueCents: null }), new Date("2027-07-28T12:00:00.000Z"))).toBe(BigInt(0));
  });
});
