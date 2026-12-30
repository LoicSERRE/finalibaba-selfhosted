import { beforeEach, describe, expect, it, vi } from "vitest";

// Small boundaries between users that a page or an action crosses without a
// rule of its own to say so: what one person's request may read or trigger of
// another's. Each was open until the v2.26 audit
// (dev-docs/multi-user-and-security.md).

const OWNER = "user-owner";
const h = vi.hoisted(() => ({
  viewer: { id: "user-b", role: "MEMBER", isMonoMode: false },
  settingsFind: vi.fn(),
  settingsUpsert: vi.fn(async () => ({ salaryNetCents: BigInt(1) })),
  goals: vi.fn(async () => [{ id: "goal-1" }]),
  pushUpsert: vi.fn(async () => ({})),
  institutions: vi.fn(async () => [{ id: "inst-b" }]),
  users: vi.fn(async () => [{ id: "user-broken" }, { id: "user-b" }]),
  baseAccountIds: vi.fn(async (id: string) => {
    if (id === "user-broken") throw new RangeError("NaN cannot be converted to a BigInt");
    return ["acc-b"];
  }),
  custom: vi.fn(async () => ["rule:1"]),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    userSettings: { findUnique: h.settingsFind, upsert: h.settingsUpsert },
    goal: { findMany: h.goals },
    pushSubscription: { upsert: h.pushUpsert },
    institution: { findMany: h.institutions },
    user: { findMany: h.users },
  },
}));
vi.mock("@/lib/auth-context", () => ({
  OWNER_USER_ID: "user-owner",
  getViewer: async () => h.viewer,
  baseAccountIds: h.baseAccountIds,
}));
vi.mock("@/lib/services/internal-auth", () => ({ isInternalRequest: () => true, internalAuthHeaders: () => ({}) }));
vi.mock("@/lib/services/alerts/custom-rules", () => ({ checkCustomAlertRules: h.custom }));
vi.mock("@/lib/services/alerts/sync-failures", () => ({ checkSyncFailures: async () => [], checkSectorDataHealth: async () => [] }));
vi.mock("@/lib/services/alerts/price-increases", () => ({ checkPriceIncreaseAlerts: async () => [] }));

const { loadViewedPerson, UNCONFIGURED_SETTINGS } = await import("@/lib/services/viewed-person");
const { viewedCategoryWhere } = await import("@/lib/domain/viewed-categories");
const { subscribeToPush } = await import("@/lib/actions/push");
const { getRealtimeStatus } = await import("@/lib/actions/sync");
const { POST: checkAlerts } = await import("@/app/api/alerts/check/route");

beforeEach(() => {
  vi.clearAllMocks();
  h.viewer.id = "user-b";
  h.settingsFind.mockResolvedValue({ salaryNetCents: BigInt(300_000) });
  h.settingsUpsert.mockResolvedValue({ salaryNetCents: BigInt(1), netWorthAlertThresholdCents: null, loanAlertsEnabled: false } as never);
});

describe("the person behind the portfolio on screen", () => {
  it("is not shown to an associate reading a company", async () => {
    await expect(loadViewedPerson({ ownerId: OWNER, readOnly: true, companyId: "co-1" })).resolves.toEqual({
      settings: UNCONFIGURED_SETTINGS,
      goals: [],
    });
    expect(h.settingsFind).not.toHaveBeenCalled();
    expect(h.goals).not.toHaveBeenCalled();
  });

  it("is shown to someone they granted their portfolio to, without writing their row", async () => {
    const { settings, goals } = await loadViewedPerson({ ownerId: OWNER, readOnly: true });
    expect(settings.salaryNetCents).toBe(BigInt(300_000));
    expect(goals).toHaveLength(1);
    expect(h.settingsUpsert).not.toHaveBeenCalled();
  });
});

describe("whose categories a page lists", () => {
  it("all of them on your own portfolio", () => {
    expect(viewedCategoryWhere({ ownerId: "u", accountIds: ["a"], readOnly: false })).toEqual({ userId: "u" });
  });

  it("only those the visible rows use on somebody else's", () => {
    expect(viewedCategoryWhere({ ownerId: "u", accountIds: ["a"], readOnly: true })).toEqual({
      userId: "u",
      OR: [
        { transactions: { some: { accountId: { in: ["a"] } } } },
        { transactionSplits: { some: { transaction: { accountId: { in: ["a"] } } } } },
      ],
    });
  });
});

describe("subscribeToPush", () => {
  const keys = { p256dh: "p", auth: "a" };

  it.each(["ftp://push.example/x", "https://172.18.0.3/x", "https://sync/x"])("refuses %s as a push service", async (endpoint) => {
    await expect(subscribeToPush({ endpoint, keys }, null)).rejects.toThrow("Invalid request.");
    expect(h.pushUpsert).not.toHaveBeenCalled();
  });

  it("accepts a real one", async () => {
    await subscribeToPush({ endpoint: "https://fcm.googleapis.com/fcm/send/x", keys }, null);
    expect(h.pushUpsert).toHaveBeenCalledTimes(1);
  });
});

describe("getRealtimeStatus", () => {
  beforeEach(() => {
    const status = { enabled: true, env: "listening", institutions: { "inst-b": "listening", "inst-other": "stopped" } };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(status))));
  });

  it("names only the viewer's own connections", async () => {
    await expect(getRealtimeStatus()).resolves.toEqual({ enabled: true, env: "", institutions: { "inst-b": "listening" } });
    expect(h.institutions).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-b", id: { in: ["inst-b", "inst-other"] } } }),
    );
  });

  it("gives the environment's connection to the owner, whose it is", async () => {
    h.viewer.id = OWNER;
    await expect(getRealtimeStatus()).resolves.toMatchObject({ env: "listening" });
  });
});

describe("the alert check over every user", () => {
  it("still checks the users after one whose data cannot be computed", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await checkAlerts(new Request("https://app.example/api/alerts/check", { method: "POST" }) as never);
    await expect(response.json()).resolves.toEqual({ ok: true, fired: ["rule:1"] });
    expect(h.custom).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
});
