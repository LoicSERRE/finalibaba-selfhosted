import { beforeEach, describe, expect, it, vi } from "vitest";

// v2.25: the accounts export lists the tax still owed on realised gains as a
// debt. Only the person's own: a company's tax is already in its valuation.
const { db, state } = vi.hoisted(() => {
  const state = { paidYears: [] as number[] };
  const db = {
    sale: {
      findMany: vi.fn(async () => [
        // A 1 000 gain in 2025 and another in 2026 on a taxable account.
        { accountId: "cto", date: new Date("2025-03-02T12:00:00.000Z"), proceedsCents: BigInt(2_000_00), costBasisCents: BigInt(1_000_00), portfolioValueBeforeCents: null, portfolioCostBeforeCents: null },
        { accountId: "cto", date: new Date("2026-03-02T12:00:00.000Z"), proceedsCents: BigInt(2_000_00), costBasisCents: BigInt(1_000_00), portfolioValueBeforeCents: null, portfolioCostBeforeCents: null },
      ]),
    },
    userSettings: { findUnique: vi.fn(async () => ({ country: "FR" })) },
    taxYearSettlement: { findMany: vi.fn(async () => state.paidYears.map((year) => ({ year }))) },
  };
  return { db, state };
});
vi.mock("@/lib/db/prisma", () => ({ prisma: db }));

import { loadTaxDueExport } from "@/lib/services/tax-due";

const CTO = { id: "cto", type: "INVESTMENT", investmentSubtype: "CTO", taxTreatment: "TAXABLE" as const, taxRatePct: 0.3 };
const NOW = new Date("2026-12-17T12:00:00.000Z");

beforeEach(() => {
  state.paidYears = [];
  db.sale.findMany.mockClear();
});

describe("loadTaxDueExport", () => {
  it("lists the years still owed, each due on 30 September of the next year", async () => {
    state.paidYears = [2025];
    expect(await loadTaxDueExport({ ownerId: "u1" }, [CTO], NOW)).toEqual([
      { year: 2026, taxCents: 300_00, dueDate: "2027-09-30T12:00:00.000Z" },
    ]);
  });

  it("lists nothing in a company's scope, without reading its sales", async () => {
    expect(await loadTaxDueExport({ ownerId: "u1", companyId: "c1" }, [CTO], NOW)).toEqual([]);
    expect(db.sale.findMany).not.toHaveBeenCalled();
  });
});
