import { beforeEach, describe, expect, it, vi } from "vitest";
import Decimal from "decimal.js";

// v2.24: a crypto sale records the whole crypto portfolio before it, for the
// French global-portfolio method. Light coverage, access layer mocked.
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/services/account-balance", () => ({ refreshAccountBalance: vi.fn(async () => {}) }));

const { db } = vi.hoisted(() => {
  const db = {
    account: { findUniqueOrThrow: vi.fn() },
    holding: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn(), delete: vi.fn() },
    sale: { create: vi.fn() },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => Promise<unknown>) => fn(db));
  return { db };
});
vi.mock("@/lib/db/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth-context", () => ({
  getViewer: vi.fn(async () => ({ id: "user-owner", role: "ADMIN", isMonoMode: true })),
  assertAccountWritable: vi.fn(async () => {}),
}));

import { recordSale } from "@/lib/actions/sales";

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}
const sell = form({ accountId: "w", ticker: "BTC", quantitySold: "0.5", proceeds: "15000", costBasis: "5000", date: "2026-03-01" });

beforeEach(() => {
  vi.clearAllMocks();
  db.holding.findUnique.mockResolvedValue({ id: "h1", quantity: new Decimal(1), costBasisCents: BigInt(10_000_00) });
  db.holding.findMany.mockResolvedValue([
    { quantity: new Decimal(1), lastPriceCents: BigInt(30_000_00), costBasisCents: BigInt(10_000_00) },
    { quantity: new Decimal(10), lastPriceCents: BigInt(1_000_00), costBasisCents: BigInt(10_000_00) },
  ]);
});

describe("recordSale", () => {
  it("stores the crypto portfolio's value and cost before a crypto sale", async () => {
    db.account.findUniqueOrThrow.mockResolvedValue({ type: "CRYPTO", userId: "user-owner" });
    await recordSale(sell);
    expect(db.holding.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { account: { userId: "user-owner", type: "CRYPTO" } } }));
    expect(db.sale.create.mock.calls[0][0].data).toMatchObject({
      portfolioValueBeforeCents: BigInt(40_000_00),
      portfolioCostBeforeCents: BigInt(20_000_00),
      proceedsCents: BigInt(15_000_00),
    });
  });

  it("stores none for a securities sale", async () => {
    db.account.findUniqueOrThrow.mockResolvedValue({ type: "INVESTMENT", userId: "user-owner" });
    await recordSale(sell);
    expect(db.holding.findMany).not.toHaveBeenCalled();
    expect(db.sale.create.mock.calls[0][0].data).toMatchObject({ portfolioValueBeforeCents: null, portfolioCostBeforeCents: null });
  });
});
