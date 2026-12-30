import { beforeEach, describe, expect, it, vi } from "vitest";

// createAccount's first balance row. A net-worth history counts an account
// only from its first row, and a property or a vehicle used to get none until
// its value was next edited - while its loan got one at creation. A building
// bought with a mortgage then drew the curve below zero (the loan subtracted,
// the building absent) until someone retyped the building's value.

const h = vi.hoisted(() => ({
  accountCreate: vi.fn(async ({ data }: { data: { type: string } }) => ({ id: "acc-new", ...data })),
  balanceCreate: vi.fn(async () => ({})),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    account: { create: h.accountCreate },
    historicalBalance: { create: h.balanceCreate },
    userSettings: { findUnique: async () => null },
  },
}));
vi.mock("@/lib/auth-context", () => ({
  getViewer: async () => ({ id: "user-owner", role: "ADMIN", isMonoMode: true }),
  assertOwned: async () => {},
  assertAccountWritable: async () => {},
}));
vi.mock("@/lib/services/company-guards", () => ({ companyForNewAccount: async () => null }));

const { createAccount } = await import("@/lib/actions/accounts");

function form(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

beforeEach(() => vi.clearAllMocks());

describe("the first balance row at creation", () => {
  it.each(["REAL_ESTATE", "AUTOMOBILE"])("is written for a %s, at its value", async (type) => {
    await createAccount(form({ name: "Bien", type, initialBalance: "240000", liability: "0" }));
    expect(h.balanceCreate).toHaveBeenCalledTimes(1);
    expect(h.balanceCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ accountId: "acc-new", balanceCents: BigInt(240_000_00) }),
    });
  });

  it("is still written for a fiat account", async () => {
    await createAccount(form({ name: "Livret", type: "SAVINGS", initialBalance: "1000" }));
    expect(h.balanceCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ balanceCents: BigInt(1_000_00) }),
    });
  });

  it("is the loan's zero row for a loan, unchanged", async () => {
    await createAccount(form({ name: "Prêt", type: "LOAN", loanAmount: "72400", loanTaeg: "2", loanDurationMonths: "240" }));
    expect(h.balanceCreate).toHaveBeenCalledTimes(1);
    expect(h.balanceCreate).toHaveBeenCalledWith({ data: { accountId: "acc-new", balanceCents: BigInt(0) } });
  });

  it("is not written for a property entered without a value", async () => {
    await createAccount(form({ name: "Bien", type: "REAL_ESTATE" }));
    expect(h.balanceCreate).not.toHaveBeenCalled();
  });
});

// Out of the edit dialog's bounds, a term made every later calculation throw,
// the alert check of the whole instance included.
describe("a loan's terms at creation", () => {
  const loan = { name: "Prêt", type: "LOAN", loanAmount: "72400", loanTaeg: "2", loanDurationMonths: "240" };

  it.each([
    [{ loanTaeg: "Infinity" }, "invalid_rate"],
    [{ loanTaeg: "1e300" }, "invalid_rate"],
    [{ loanTaeg: "-5" }, "invalid_rate"],
    [{ loanDurationMonths: "0" }, "invalid_duration"],
    [{ loanDurationMonths: "999999999" }, "invalid_duration"],
    [{ loanDeferralMonths: "240" }, "invalid_deferral"],
    [{ loanAmount: "-1" }, "invalid_amount"],
    [{ loanStartDate: "+275760-09-13" }, "invalid_date"],
  ])("refuses %o", async (over, error) => {
    await expect(createAccount(form({ ...loan, ...over }))).resolves.toEqual({ ok: false, error });
    expect(h.accountCreate).not.toHaveBeenCalled();
  });

  it("stores them, and the amount as what is owed", async () => {
    await createAccount(form({ ...loan, loanStartDate: "2026-01-05" }));
    expect(h.accountCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        liabilityCents: BigInt(72_400_00),
        loanAmountCents: BigInt(72_400_00),
        loanTaeg: 2,
        loanDurationMonths: 240,
        loanDeferralMonths: 0,
      }),
    });
  });
});
