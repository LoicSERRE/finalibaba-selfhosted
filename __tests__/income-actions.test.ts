import { beforeEach, describe, expect, it, vi } from "vitest";

// Whose income is being written. The form names an account, the id names an
// event: both have to be the viewer's, and checking only the first let one
// person rewrite another's event by naming an account of their own.

const h = vi.hoisted(() => ({
  event: null as null | { id: string; accountId: string; transactionId: string | null },
  findUnique: vi.fn(),
  update: vi.fn(async () => ({})),
  remove: vi.fn(async () => ({})),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    incomeEvent: { findUnique: h.findUnique, update: h.update, delete: h.remove },
    account: { findUnique: async () => ({ type: "INVESTMENT" }) },
  },
}));
vi.mock("@/lib/auth-context", () => ({
  getViewer: async () => ({ id: "user-b", role: "MEMBER", isMonoMode: false }),
  assertAccountWritable: async (_user: string, accountId: string) => {
    if (!accountId.startsWith("mine")) throw new Error("Account not found.");
  },
}));

const { updateIncomeEvent, deleteIncomeEvent } = await import("@/lib/actions/income");

function form(accountId: string) {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ accountId, type: "DIVIDEND", amount: "12", date: "2026-05-04" })) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.event = { id: "ev-1", accountId: "mine-1", transactionId: null };
  h.findUnique.mockImplementation(async () => h.event);
});

describe("updateIncomeEvent", () => {
  it("refuses somebody else's event, whatever account the form names", async () => {
    h.event = { id: "ev-1", accountId: "theirs", transactionId: null };
    await expect(updateIncomeEvent("ev-1", form("mine-1"))).rejects.toThrow("Account not found.");
    expect(h.update).not.toHaveBeenCalled();
  });

  it("refuses to move your own event onto somebody else's account", async () => {
    await expect(updateIncomeEvent("ev-1", form("theirs"))).rejects.toThrow("Account not found.");
    expect(h.update).not.toHaveBeenCalled();
  });

  it("refuses an event that does not exist, and an id that is not one", async () => {
    h.event = null;
    await expect(updateIncomeEvent("ev-1", form("mine-1"))).rejects.toThrow("Not found.");
    await expect(updateIncomeEvent({ not: "x" } as unknown as string, form("mine-1"))).rejects.toThrow("Invalid request.");
    expect(h.update).not.toHaveBeenCalled();
  });

  it("keeps an event recorded from a transaction on that transaction's account", async () => {
    h.event = { id: "ev-1", accountId: "mine-1", transactionId: "tx-1" };
    await expect(updateIncomeEvent("ev-1", form("mine-2"))).rejects.toThrow(/transaction/);
    expect(h.update).not.toHaveBeenCalled();
    await updateIncomeEvent("ev-1", form("mine-1"));
    expect(h.update).toHaveBeenCalledTimes(1);
  });

  it("moves a manual event between your own accounts", async () => {
    await updateIncomeEvent("ev-1", form("mine-2"));
    expect(h.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "ev-1" }, data: expect.objectContaining({ accountId: "mine-2" }) }),
    );
  });
});

describe("deleteIncomeEvent", () => {
  it("refuses somebody else's event", async () => {
    h.event = { id: "ev-1", accountId: "theirs", transactionId: null };
    await expect(deleteIncomeEvent("ev-1")).rejects.toThrow("Account not found.");
    expect(h.remove).not.toHaveBeenCalled();
  });
});
