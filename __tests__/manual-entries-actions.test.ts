import { beforeEach, describe, expect, it, vi } from "vitest";

// Light coverage only, per this project's stated lib/actions/* boundary (see
// sonar-project.properties' sonar.coverage.exclusions comment). This file
// exists because manual entry writes to TWO tables that must agree - a
// Transaction and the HistoricalBalance rows it shifts - and the arithmetic is
// about real money with no undo. The pure part is covered in
// __tests__/manual-entries.test.ts; what is asserted here is the SEQUENCE,
// which is the half a pure test cannot reach.
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const {
  accountFindUniqueMock,
  balanceFindManyMock,
  balanceUpdateManyMock,
  balanceCreateMock,
  balanceFindFirstMock,
  balanceUpdateMock,
  txCreateMock,
  txFindUniqueMock,
  txDeleteMock,
  autoCategorizeMock,
} = vi.hoisted(() => ({
  accountFindUniqueMock: vi.fn(),
  balanceFindManyMock: vi.fn(),
  balanceUpdateManyMock: vi.fn(),
  balanceCreateMock: vi.fn(),
  balanceFindFirstMock: vi.fn(),
  balanceUpdateMock: vi.fn(),
  txCreateMock: vi.fn(),
  txFindUniqueMock: vi.fn(),
  txDeleteMock: vi.fn(),
  autoCategorizeMock: vi.fn(),
}));

// Built inside vi.hoisted, not as a plain const: vi.mock's factory is hoisted
// above every top-level statement, so referencing one from it throws
// "Cannot access before initialization" at import time.
const { client } = vi.hoisted(() => {
  const c = {
    account: { findUnique: accountFindUniqueMock },
    historicalBalance: {
      findMany: balanceFindManyMock,
      updateMany: balanceUpdateManyMock,
      create: balanceCreateMock,
      findFirst: balanceFindFirstMock,
      update: balanceUpdateMock,
    },
    transaction: { create: txCreateMock, findUnique: txFindUniqueMock, delete: txDeleteMock },
  };
  return { client: c };
});

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    ...client,
    // Hands the callback the same mocks, so an assertion does not care whether
    // a write went through the transaction client or the top-level one.
    $transaction: vi.fn(async (fn: (tx: typeof client) => Promise<unknown>) => fn(client)),
  },
}));

vi.mock("@/lib/auth-context", () => ({
  getViewer: vi.fn(async () => ({ id: "user-owner", role: "ADMIN", isMonoMode: true })),
  assertAccountWritable: vi.fn(async () => {}),
  assertOwned: vi.fn(async (_model: string, id: string) => {
    if (id === "cat-foreign") throw new Error("Not found.");
  }),
}));

vi.mock("@/lib/actions/auto-categorize", () => ({ autoCategorizeTransactions: autoCategorizeMock }));

// EUR answers 1 without asking anything, like the real service; a foreign
// currency gets whatever the test sets.
const { rateMock } = vi.hoisted(() => ({ rateMock: vi.fn() }));
vi.mock("@/lib/services/exchange-rate", () => ({
  rateToBaseOn: async (currency: string, date?: Date) => (currency === "EUR" ? 1 : rateMock(currency, date)),
}));

import { recordManualMovement, setManualBalance, deleteManualEntry } from "@/lib/actions/manual-entries";
import { atNoonUtc } from "@/lib/domain/manual-entries";

const ELIGIBLE = { type: "MEAL_VOUCHER", syncId: null, gocardlessAccountId: null, currency: "EUR" };
const USD_ACCOUNT = { type: "CHECKING", syncId: null, gocardlessAccountId: null, currency: "USD" };

beforeEach(() => {
  accountFindUniqueMock.mockReset().mockResolvedValue(ELIGIBLE);
  balanceFindManyMock.mockReset().mockResolvedValue([]);
  balanceUpdateManyMock.mockReset().mockResolvedValue({ count: 0 });
  balanceCreateMock.mockReset().mockResolvedValue({});
  balanceFindFirstMock.mockReset().mockResolvedValue(null);
  balanceUpdateMock.mockReset().mockResolvedValue({});
  txCreateMock.mockReset().mockResolvedValue({});
  txFindUniqueMock.mockReset();
  txDeleteMock.mockReset().mockResolvedValue({});
  autoCategorizeMock.mockReset().mockResolvedValue(undefined);
  rateMock.mockReset().mockResolvedValue(0.9);
});

describe("recordManualMovement", () => {
  it("writes a negative transaction AND shifts the balance by the same amount", async () => {
    balanceFindManyMock.mockResolvedValue([{ recordedAt: atNoonUtc("2026-01-01"), balanceCents: BigInt(10_000) }]);

    const result = await recordManualMovement("acc-1", {
      amountCents: -1_250,
      label: "Boulangerie",
      date: "2026-01-05",
    });

    expect(result).toEqual({ ok: true });

    // The two writes that must agree. A Transaction alone leaves a ledger that
    // does not add up to the balance printed above it; a balance shift alone
    // moves the figure with nothing to explain it.
    expect(txCreateMock).toHaveBeenCalledTimes(1);
    const tx = txCreateMock.mock.calls[0][0].data;
    expect(tx.amountCents).toBe(BigInt(-1_250));
    expect(tx.label).toBe("Boulangerie");
    expect(tx.syncId.startsWith("manual_")).toBe(true);
    expect(tx.date).toEqual(atNoonUtc("2026-01-05"));

    expect(balanceUpdateManyMock).toHaveBeenCalledWith({
      where: { accountId: "acc-1", recordedAt: { gte: atNoonUtc("2026-01-05") } },
      data: { balanceCents: { increment: BigInt(-1_250) } },
    });
    expect(balanceCreateMock.mock.calls[0][0].data.balanceCents).toBe(BigInt(8_750));
  });

  it("refuses another user's category, and writes nothing", async () => {
    balanceFindManyMock.mockResolvedValue([{ recordedAt: atNoonUtc("2026-01-01"), balanceCents: BigInt(10_000) }]);
    const entry = { amountCents: -1_250, label: "Boulangerie", date: "2026-01-05" };
    await expect(recordManualMovement("acc-1", { ...entry, categoryId: "cat-foreign" })).rejects.toThrow("Not found.");
    expect(txCreateMock).not.toHaveBeenCalled();
    await recordManualMovement("acc-1", { ...entry, categoryId: "cat-mine" });
    expect(txCreateMock.mock.calls[0][0].data.categoryId).toBe("cat-mine");
  });

  it("keeps a top-up positive", async () => {
    balanceFindManyMock.mockResolvedValue([{ recordedAt: atNoonUtc("2026-01-01"), balanceCents: BigInt(0) }]);
    await recordManualMovement("acc-1", { amountCents: 10_000, label: "Recharge", date: "2026-01-05" });
    expect(txCreateMock.mock.calls[0][0].data.amountCents).toBe(BigInt(10_000));
  });

  it("refuses a movement on an account whose balance is unknown that day", async () => {
    // The default mock is an account with no snapshots at all. Deriving an
    // anchor from zero would state a balance the app was never told: on an
    // account created without a starting balance, a 12 EUR spend wrote
    // -12 EUR and the account page then showed that as fact.
    const result = await recordManualMovement("acc-1", { amountCents: -1_200, label: "Café", date: "2026-01-05" });

    expect(result).toEqual({ ok: false, error: "no_prior_balance" });
    expect(txCreateMock).not.toHaveBeenCalled();
    expect(balanceCreateMock).not.toHaveBeenCalled();
  });

  it("refuses a movement dated before the account's first known balance", async () => {
    // Same reasoning one step further: history starting in January says
    // nothing about December, so a backdated entry there has no arithmetic
    // behind it either.
    balanceFindManyMock.mockResolvedValue([{ recordedAt: atNoonUtc("2026-01-10"), balanceCents: BigInt(5_000) }]);

    const result = await recordManualMovement("acc-1", { amountCents: -500, label: "Oubli", date: "2025-12-15" });

    expect(result).toEqual({ ok: false, error: "no_prior_balance" });
    expect(txCreateMock).not.toHaveBeenCalled();
  });

  // The case a naive implementation gets wrong: the anchor must be built on
  // the balance immediately BEFORE the entry, never the latest row overall.
  it("anchors a backdated entry on the balance that preceded it", async () => {
    balanceFindManyMock.mockResolvedValue([
      { recordedAt: atNoonUtc("2026-01-01"), balanceCents: BigInt(10_000) },
      { recordedAt: atNoonUtc("2026-01-10"), balanceCents: BigInt(13_800) },
    ]);

    await recordManualMovement("acc-1", { amountCents: -500, label: "Oubli", date: "2026-01-05" });

    expect(balanceCreateMock.mock.calls[0][0].data.balanceCents).toBe(BigInt(9_500));
  });

  it("adds no anchor row when one already sits on that day - it is shifted instead", async () => {
    balanceFindManyMock.mockResolvedValue([{ recordedAt: atNoonUtc("2026-01-05"), balanceCents: BigInt(8_800) }]);

    await recordManualMovement("acc-1", { amountCents: -500, label: "Café", date: "2026-01-05" });

    expect(balanceCreateMock).not.toHaveBeenCalled();
    expect(balanceUpdateManyMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a future date without writing anything at all", async () => {
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

    const result = await recordManualMovement("acc-1", { amountCents: -100, label: "x", date: tomorrow });

    expect(result).toEqual({ ok: false, error: "future_date" });
    expect(txCreateMock).not.toHaveBeenCalled();
    expect(balanceUpdateManyMock).not.toHaveBeenCalled();
    expect(balanceCreateMock).not.toHaveBeenCalled();
  });

  it("refuses a blank label without writing anything at all", async () => {
    const result = await recordManualMovement("acc-1", { amountCents: -100, label: "   ", date: "2026-01-05" });

    expect(result).toEqual({ ok: false, error: "label_required" });
    expect(txCreateMock).not.toHaveBeenCalled();
    expect(balanceUpdateManyMock).not.toHaveBeenCalled();
  });

  it("refuses an account that syncs, so a bank's own history is never rewritten", async () => {
    accountFindUniqueMock.mockResolvedValue({ type: "CHECKING", syncId: "woob:x:1", gocardlessAccountId: null });

    await expect(
      recordManualMovement("acc-1", { amountCents: -100, label: "x", date: "2026-01-05" }),
    ).rejects.toThrow();
    expect(txCreateMock).not.toHaveBeenCalled();
  });
});

describe("setManualBalance", () => {
  // The distinguishing property of a correction: the figure was wrong, nothing
  // happened, so no budget should ever see a movement for it.
  it("writes a snapshot and NO transaction", async () => {
    const result = await setManualBalance("acc-1", 8_750);

    expect(result).toEqual({ ok: true });
    expect(balanceCreateMock).toHaveBeenCalledTimes(1);
    expect(balanceCreateMock.mock.calls[0][0].data.balanceCents).toBe(BigInt(8_750));
    expect(txCreateMock).not.toHaveBeenCalled();
    expect(balanceUpdateManyMock).not.toHaveBeenCalled();
  });

  it("updates today's row in place rather than stacking a second one", async () => {
    balanceFindFirstMock.mockResolvedValue({ id: "bal-1" });

    await setManualBalance("acc-1", 9_000);

    expect(balanceCreateMock).not.toHaveBeenCalled();
    expect(balanceUpdateMock).toHaveBeenCalledWith({
      where: { id: "bal-1" },
      data: { balanceCents: BigInt(9_000), nativeBalanceCents: null, fxRate: null },
    });
  });
});

describe("deleteManualEntry", () => {
  it("undoes exactly what the entry did to the balance", async () => {
    txFindUniqueMock.mockResolvedValue({
      id: "tx-1",
      accountId: "acc-1",
      amountCents: BigInt(-1_250),
      date: atNoonUtc("2026-01-05"),
      syncId: "manual_abc",
      categoryId: null,
    });

    const result = await deleteManualEntry("tx-1");

    expect(result).toEqual({ ok: true });
    expect(balanceUpdateManyMock).toHaveBeenCalledWith({
      where: { accountId: "acc-1", recordedAt: { gte: atNoonUtc("2026-01-05") } },
      data: { balanceCents: { increment: BigInt(1_250) } },
    });
    expect(txDeleteMock).toHaveBeenCalledWith({ where: { id: "tx-1" } });
  });

  // A CSV-imported row never moved a balance, so "reversing" one would invent
  // a movement that never happened.
  it("refuses a row it did not create, and touches no balance", async () => {
    txFindUniqueMock.mockResolvedValue({
      id: "tx-2",
      accountId: "acc-1",
      amountCents: BigInt(-1_250),
      date: atNoonUtc("2026-01-05"),
      syncId: "csv_abc",
      categoryId: null,
    });

    const result = await deleteManualEntry("tx-2");

    expect(result).toEqual({ ok: false, error: "not_manual" });
    expect(balanceUpdateManyMock).not.toHaveBeenCalled();
    expect(txDeleteMock).not.toHaveBeenCalled();
  });

  it("reports a row that no longer exists instead of throwing", async () => {
    txFindUniqueMock.mockResolvedValue(null);
    expect(await deleteManualEntry("gone")).toEqual({ ok: false, error: "not_found" });
  });
});

// dev-docs/currencies.md, step 1a: an account kept in another currency takes
// every amount in that currency and stores the EUR value beside it.
describe("an account in another currency", () => {
  beforeEach(() => accountFindUniqueMock.mockResolvedValue(USD_ACCOUNT));

  it("records the movement in dollars, its EUR value at that day's rate", async () => {
    balanceFindManyMock.mockImplementation(async (args: { select: Record<string, boolean> }) =>
      args.select.recordedAt
        ? [{ recordedAt: atNoonUtc("2026-01-01"), balanceCents: BigInt(9_000), nativeBalanceCents: BigInt(10_000) }]
        : []
    );

    const result = await recordManualMovement("acc-1", { amountCents: -1_000, label: "Diner", date: "2026-01-05" });

    expect(result).toEqual({ ok: true });
    expect(rateMock).toHaveBeenCalledWith("USD", atNoonUtc("2026-01-05"));
    expect(txCreateMock.mock.calls[0][0].data).toMatchObject({
      amountCents: BigInt(-900),
      nativeAmountCents: BigInt(-1_000),
      fxRate: 0.9,
    });
    // The anchor comes from the NATIVE balance before it: $100 - $10 = $90.
    expect(balanceCreateMock.mock.calls[0][0].data).toMatchObject({
      nativeBalanceCents: BigInt(9_000),
      balanceCents: BigInt(8_100),
      fxRate: 0.9,
    });
  });

  // The trap: one converted amount subtracted from every later row would
  // re-price each past day at today's rate.
  it("shifts later rows in dollars and re-converts each at its own rate", async () => {
    balanceFindManyMock.mockImplementation(async (args: { select: Record<string, boolean> }) =>
      args.select.recordedAt
        ? [
            { recordedAt: atNoonUtc("2026-01-01"), balanceCents: BigInt(9_000), nativeBalanceCents: BigInt(10_000) },
            { recordedAt: atNoonUtc("2026-01-10"), balanceCents: BigInt(16_000), nativeBalanceCents: BigInt(20_000) },
          ]
        : [{ id: "later", balanceCents: BigInt(16_000), nativeBalanceCents: BigInt(20_000), fxRate: 0.8 }]
    );

    await recordManualMovement("acc-1", { amountCents: -1_000, label: "Oubli", date: "2026-01-05" });

    expect(balanceUpdateManyMock).not.toHaveBeenCalled();
    expect(balanceUpdateMock).toHaveBeenCalledWith({
      where: { id: "later" },
      data: { nativeBalanceCents: BigInt(19_000), balanceCents: BigInt(15_200) },
    });
  });

  it("refuses without a rate, before writing anything", async () => {
    rateMock.mockResolvedValue(null);
    balanceFindManyMock.mockResolvedValue([{ recordedAt: atNoonUtc("2026-01-01"), balanceCents: BigInt(9_000), nativeBalanceCents: BigInt(10_000) }]);

    const result = await recordManualMovement("acc-1", { amountCents: -1_000, label: "x", date: "2026-01-05" });

    expect(result).toEqual({ ok: false, error: "rate_unavailable" });
    expect(txCreateMock).not.toHaveBeenCalled();
    expect(balanceCreateMock).not.toHaveBeenCalled();
    expect(balanceUpdateMock).not.toHaveBeenCalled();
  });

  it("corrects the balance in dollars", async () => {
    await setManualBalance("acc-1", 5_000);
    expect(balanceCreateMock.mock.calls[0][0].data).toMatchObject({
      nativeBalanceCents: BigInt(5_000),
      balanceCents: BigInt(4_500),
      fxRate: 0.9,
    });
  });

  it("undoes a deleted entry by its dollar amount", async () => {
    txFindUniqueMock.mockResolvedValue({
      id: "tx-1",
      accountId: "acc-1",
      amountCents: BigInt(-900),
      nativeAmountCents: BigInt(-1_000),
      date: atNoonUtc("2026-01-05"),
      syncId: "manual_abc",
      categoryId: null,
    });
    balanceFindManyMock.mockResolvedValue([{ id: "later", balanceCents: BigInt(7_200), nativeBalanceCents: BigInt(9_000), fxRate: 0.8 }]);

    await deleteManualEntry("tx-1");

    expect(balanceUpdateMock).toHaveBeenCalledWith({
      where: { id: "later" },
      data: { nativeBalanceCents: BigInt(10_000), balanceCents: BigInt(8_000) },
    });
    expect(txDeleteMock).toHaveBeenCalledWith({ where: { id: "tx-1" } });
  });
});
