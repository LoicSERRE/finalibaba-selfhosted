import { beforeEach, describe, expect, it, vi } from "vitest";

// v2.26 kinds through createAlertRule/updateAlertRule: every account and
// holding a rule names, the grouped ones included, must be the viewer's, since
// the alert describes its value. The access layer is mocked to refuse "foreign".
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { db, assertAccountWritable } = vi.hoisted(() => ({
  db: {
    alertRule: { create: vi.fn(), update: vi.fn(), findUniqueOrThrow: vi.fn() },
    account: { findUnique: vi.fn() },
    holding: { findUnique: vi.fn() },
  },
  assertAccountWritable: vi.fn(async (_viewer: string, accountId: string) => {
    if (accountId === "foreign") throw new Error("Not found.");
  }),
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: db }));
vi.mock("@/lib/auth-context", () => ({
  getViewer: vi.fn(async () => ({ id: "u1" })),
  assertAccountWritable,
  assertOwned: vi.fn(async () => {}),
}));

import { createAlertRule, updateAlertRule } from "@/lib/actions/alert-rules";

function form(fields: Record<string, string | string[]>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const v of Array.isArray(value) ? value : [value]) fd.append(key, v);
  }
  return fd;
}

const created = () => db.alertRule.create.mock.calls[0]?.[0]?.data;

beforeEach(() => {
  vi.clearAllMocks();
  db.holding.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
    ({ h1: { accountId: "a1", name: "World Fund" }, h2: { accountId: "foreign", name: "Other" }, nameless: { accountId: "a1", name: null } })[where.id] ?? null,
  );
  db.account.findUnique.mockResolvedValue({ investmentSubtype: "PEA" });
});

describe("createAlertRule, v2.26 kinds", () => {
  it("connects the grouped accounts and records the owner", async () => {
    await createAlertRule(form({ kind: "AGGREGATE_BALANCE", accountIds: ["a1", "a2"], balanceThreshold: "500" }));
    expect(created()).toMatchObject({
      kind: "AGGREGATE_BALANCE",
      userId: "u1",
      balanceThresholdCents: BigInt(50_000),
      accounts: { connect: [{ id: "a1" }, { id: "a2" }] },
    });
  });

  it("refuses a group that includes someone else's account, and writes nothing", async () => {
    await expect(createAlertRule(form({ kind: "AGGREGATE_BALANCE", accountIds: ["a1", "foreign"], balanceThreshold: "500" }))).rejects.toThrow();
    expect(db.alertRule.create).not.toHaveBeenCalled();
  });

  it("refuses a basket holding in someone else's account", async () => {
    await expect(createAlertRule(form({ kind: "CATEGORY_SHARE", shareCategory: "", maxPct: "10", basketHoldingIds: ["h1", "h2"] }))).rejects.toThrow();
    expect(db.alertRule.create).not.toHaveBeenCalled();
  });

  it("refuses a basket holding that does not exist", async () => {
    await expect(createAlertRule(form({ kind: "CATEGORY_SHARE", shareCategory: "", maxPct: "10", basketHoldingIds: ["ghost"] }))).rejects.toThrow("Position introuvable.");
  });

  it("refuses a PEA reminder on an account that is not a PEA", async () => {
    db.account.findUnique.mockResolvedValue({ investmentSubtype: "CTO" });
    await expect(createAlertRule(form({ kind: "SCHEDULED_REMINDER", reminderSource: "PEA_FIFTH_ANNIVERSARY", accountId: "a1" }))).rejects.toThrow("PEA");
  });

  it("refuses to count the purchases of a holding with no name to match", async () => {
    await expect(createAlertRule(form({ kind: "DCA_EXECUTION_COUNT", holdingId: "nameless", minCount: "1", dcaPeriod: "MONTH" }))).rejects.toThrow();
  });

  it("writes a drawdown rule on an index with its levels", async () => {
    await createAlertRule(form({ kind: "DRAWDOWN_FROM_PEAK", marketIndex: "CAC40", levels: "15, 25", message: " Regarder " }));
    expect(created()).toMatchObject({ kind: "DRAWDOWN_FROM_PEAK", marketIndex: "CAC40", levelsPct: [15, 25], message: "Regarder", userId: "u1" });
  });
});

describe("updateAlertRule, v2.26 kinds", () => {
  it("changes the levels and drops the stored band", async () => {
    db.alertRule.findUniqueOrThrow.mockResolvedValue({
      kind: "EXTERNAL_INDICATOR", levelsPct: [0, 3], minPct: null, maxPct: null, balanceThresholdCents: null,
      reminderMonth: null, reminderDay: null, reminderSource: null, leadDays: null, minCount: null, dcaPeriod: null,
    });
    await updateAlertRule("r1", form({ levels: "0, 3, 6", message: "" }));
    expect(db.alertRule.update).toHaveBeenCalledWith({
      where: { id: "r1" },
      data: { message: null, levelsPct: [0, 3, 6], lastLevelIndex: null },
    });
  });
});
