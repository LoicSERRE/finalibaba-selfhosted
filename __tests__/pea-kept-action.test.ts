import { beforeEach, describe, expect, it, vi } from "vitest";

// v2.25.1: "keep this PEA past 5 years". Light coverage, per the lib/actions/*
// boundary: what the action refuses and what it writes, the access layer mocked.
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { db } = vi.hoisted(() => ({
  db: {
    account: { findUniqueOrThrow: vi.fn(), update: vi.fn() },
    userSettings: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth-context", () => ({
  getViewer: vi.fn(async () => ({ id: "u1", role: "ADMIN", isMonoMode: true })),
  assertAccountWritable: vi.fn(async () => {}),
}));

import { setPeaKeptPastFiveYears } from "@/lib/actions/tax-profile";

// The progressive scale at 11 %: a PEA under 5 years is taxed 29.6 %, 18.6 % past them.
const SCALE_11 = { incomeTaxOption: "BAREME", marginalIncomeTaxRate: 0.11, socialLeviesRate: 0.186 };
const YOUNG_PEA = {
  type: "INVESTMENT", investmentSubtype: "PEA", taxTreatment: "TAXABLE",
  investmentStartDate: new Date(Date.now() - 365 * 86_400_000), userId: "u1", companyId: null, _count: { coOwners: 0 },
};

function form(kept: boolean): FormData {
  const fd = new FormData();
  fd.set("id", "pea");
  if (kept) fd.set("peaKeptPastFiveYears", "on");
  return fd;
}

const written = () => db.account.update.mock.calls[0]?.[0]?.data;

beforeEach(() => {
  vi.clearAllMocks();
  db.account.findUniqueOrThrow.mockResolvedValue(YOUNG_PEA);
  db.userSettings.findUnique.mockResolvedValue(SCALE_11);
});

describe("setPeaKeptPastFiveYears", () => {
  it("marks the PEA kept and sets its rate to the social levies alone", async () => {
    await setPeaKeptPastFiveYears(form(true));
    expect(written()).toEqual({ peaKeptPastFiveYears: true, taxRatePct: 0.186 });
  });

  it("gives an unmarked young PEA back the rate for its age", async () => {
    await setPeaKeptPastFiveYears(form(false));
    expect(written()).toEqual({ peaKeptPastFiveYears: false, taxRatePct: 0.296 });
  });

  it("leaves a co-owned PEA's rate alone, and the rate of a user with no tax profile", async () => {
    db.account.findUniqueOrThrow.mockResolvedValue({ ...YOUNG_PEA, _count: { coOwners: 1 } });
    await setPeaKeptPastFiveYears(form(true));
    expect(written()).toEqual({ peaKeptPastFiveYears: true });
    expect(db.userSettings.findUnique).not.toHaveBeenCalled();

    vi.clearAllMocks();
    db.account.findUniqueOrThrow.mockResolvedValue(YOUNG_PEA);
    db.userSettings.findUnique.mockResolvedValue(null);
    await setPeaKeptPastFiveYears(form(true));
    expect(written()).toEqual({ peaKeptPastFiveYears: true });
  });

  it("refuses any account that is not a PEA", async () => {
    db.account.findUniqueOrThrow.mockResolvedValue({ ...YOUNG_PEA, investmentSubtype: "CTO" });
    await expect(setPeaKeptPastFiveYears(form(true))).rejects.toThrow("Not a PEA.");
    expect(db.account.update).not.toHaveBeenCalled();
  });
});
