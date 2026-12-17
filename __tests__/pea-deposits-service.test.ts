import { beforeEach, describe, expect, it, vi } from "vitest";

// v2.24 security fix: `Institution` is shared by every user of an instance, so
// the PEA ceiling once read every user's accounts at the same broker. The
// in-memory database below filters the way Postgres would, so the test sees
// exactly what the query asks for.
interface Row { id: string; userId: string; type: string; investmentSubtype: string | null; institutionId: string | null }
interface Tx { id: string; accountId: string; amountCents: bigint; sourceEventType: string | null }

const { db, accounts, transactions } = vi.hoisted(() => {
  const accounts: Row[] = [];
  const transactions: Tx[] = [];
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => k === "OR" || row[k] === v);
  const db = {
    account: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => accounts.find((a) => a.id === where.id) ?? null),
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => accounts.filter((a) => matches({ ...a }, where))),
    },
    transaction: {
      findMany: vi.fn(async ({ where }: { where: { accountId: { in: string[] } } }) =>
        transactions
          .filter((t) => where.accountId.in.includes(t.accountId))
          .map((t) => ({
            ...t, date: new Date("2026-12-17T12:00:00.000Z"), label: "Fonds - PEA", isSecuritiesMovement: true,
            isInternalTransfer: false, internalTransferPairId: null, flowKindOverride: null,
          })),
      ),
    },
  };
  return { db, accounts, transactions };
});
vi.mock("@/lib/db/prisma", () => ({ prisma: db }));

import { loadPeaDeposits, loadPeaDepositsExport } from "@/lib/services/pea-deposits";

const account = (id: string, userId: string, type: string, investmentSubtype: string | null = null): Row =>
  ({ id, userId, type, investmentSubtype, institutionId: "inst-broker" });

beforeEach(() => {
  accounts.length = 0;
  transactions.length = 0;
  accounts.push(
    account("a-pea", "user-a", "INVESTMENT", "PEA"), account("a-cash", "user-a", "CHECKING"),
    account("b-pea", "user-b", "INVESTMENT", "PEA"), account("b-cash", "user-b", "CHECKING"),
  );
  transactions.push(
    { id: "a1", accountId: "a-cash", amountCents: BigInt(-1_000_00), sourceEventType: "PEA_DEPOSIT_DEBIT" },
    { id: "b1", accountId: "b-cash", amountCents: BigInt(-500_00), sourceEventType: "PEA_DEPOSIT_DEBIT" },
  );
});

describe("loadPeaDeposits", () => {
  it("reads only the PEA owner's accounts at a broker other users share", async () => {
    const result = await loadPeaDeposits("a-pea");
    expect(result?.depositedCents).toBe(BigInt(1_000_00));
    const queried = db.account.findMany.mock.calls.at(-1)?.[0] as { where: Record<string, unknown> };
    expect(queried.where).toMatchObject({ institutionId: "inst-broker", userId: "user-a" });
  });

  it("gives another user's pay-ins to that user only", async () => {
    expect((await loadPeaDeposits("b-pea"))?.depositedCents).toBe(BigInt(500_00));
  });

  it("is null for an account that is not a PEA", async () => {
    expect(await loadPeaDeposits("a-cash")).toBeNull();
  });
});

// v2.25: the analytics export lists every PEA's pay-ins against the ceiling.
describe("loadPeaDepositsExport", () => {
  const candidate = (id: string, type: string, investmentSubtype: string | null) => ({ id, name: id, type, investmentSubtype });

  it("lists the PEAs only, with their pay-ins and the ceiling", async () => {
    const rows = await loadPeaDepositsExport([candidate("a-pea", "INVESTMENT", "PEA"), candidate("a-cash", "CHECKING", null)]);
    expect(rows).toEqual([{
      name: "a-pea", depositedCents: 1_000_00, remainingCents: 149_000_00, ceilingCents: 150_000_00,
      overCeiling: false, since: "2026-12-17T12:00:00.000Z",
    }]);
  });

  it("lists none outside a euro base: the ceiling is in euros", async () => {
    vi.stubEnv("BASE_CURRENCY", "USD");
    try {
      expect(await loadPeaDepositsExport([candidate("a-pea", "INVESTMENT", "PEA")])).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
