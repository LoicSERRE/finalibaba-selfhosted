import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { generate as generateTotpToken } from "otplib";
import type { CredentialsConfig } from "next-auth/providers/credentials";
import { TOTP_REQUIRED } from "@/lib/domain/auth-constants";
import { generateTotpSecret, generateBackupCodes, hashBackupCodes } from "@/lib/domain/totp";

// Hoisted so the vi.mock factory below can reference them (vi.mock calls are
// hoisted above imports by vitest) - every pre-existing test in this file
// gets the safe "2FA not enabled" default via the beforeEach reset below,
// only the new describe block overrides it per-case.
const { findUniqueMock, updateMock, updateManyMock, userState } = vi.hoisted(() => ({
  findUniqueMock: vi.fn(),
  updateMock: vi.fn(),
  updateManyMock: vi.fn(),
  // What the conditional writes that spend a code (lib/services/two-factor.ts)
  // see and change - so a replay or a race meets the state the first use left.
  userState: { totpLastStep: null as number | null, totpBackupCodes: [] as string[] },
}));

type SpendWhere = { OR?: [unknown, { totpLastStep: { lt: number } }]; totpBackupCodes?: { equals: string[] } };
function spend({ where, data }: { where: SpendWhere; data: Partial<typeof userState> }) {
  if (where.OR && userState.totpLastStep !== null && userState.totpLastStep >= where.OR[1].totpLastStep.lt) return { count: 0 };
  if (where.totpBackupCodes && JSON.stringify(where.totpBackupCodes.equals) !== JSON.stringify(userState.totpBackupCodes)) {
    return { count: 0 };
  }
  Object.assign(userState, data);
  return { count: 1 };
}

// As of v2.0 authorize() resolves a real User row (TOTP moved there from the
// old UserSettings singleton), so the mock stands in for prisma.user.
const { rateRows } = vi.hoisted(() => ({
  rateRows: new Map<string, { count: number; resetAt: Date }>(),
}));

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    user: {
      findUnique: findUniqueMock,
      update: updateMock,
      updateMany: updateManyMock,
    },
    // The rate limiter counts in a table since v2.10.6 so its counters survive
    // a restart. Backed by a plain Map here: these tests are about authorize()
    // deferring to the limiter, not about the limiter, which has its own file.
    rateLimit: {
      updateMany: async ({ where }: { where: { key: string; count?: { lt: number } } }) => {
        const row = rateRows.get(where.key);
        // Every window here is open: only the counting call can match a row.
        if (!row || !where.count || row.count >= where.count.lt) return { count: 0 };
        row.count += 1;
        return { count: 1 };
      },
      createMany: async ({ data }: { data: { key: string; count: number; resetAt: Date }[] }) => {
        if (rateRows.has(data[0].key)) return { count: 0 };
        rateRows.set(data[0].key, { ...data[0] });
        return { count: 1 };
      },
      deleteMany: async ({ where }: { where: { key?: string } }) => {
        if (where.key) rateRows.delete(where.key);
        return { count: 1 };
      },
    },
    auditLog: { create: async () => ({}) },
  },
}));

import { authOptions, getClientIp } from "@/lib/auth";

// authOptions.providers[0] is the single CredentialsProvider() config - see
// lib/auth.ts. Its top-level `.authorize` is next-auth v4's own hardcoded
// stub (`() => null`, see node_modules/next-auth/providers/credentials.js) -
// the real, user-supplied authorize() only lives at `.options.authorize`.
// NextAuth's real request pipeline merges `.options` back onto the provider
// at init time before ever calling `.authorize`, which is why this quirk is
// invisible outside a test that calls the provider directly like this one
// does. Verified empirically - calling `.authorize` directly silently
// returns null for every input, which looked like a real auth bug at first.
const provider = (authOptions.providers[0] as unknown as { options: CredentialsConfig })
  .options;

// checkRateLimit is a module-level singleton (created once at import time,
// not per-test) - every test below must use its own unique IP so it doesn't
// silently get rate-limited by an earlier test's attempts in this same file.
// That only works while X-Forwarded-For is trusted, so beforeEach declares one
// proxy (TRUSTED_PROXY_COUNT=1); with none, every attempt shares one bucket.
let ipCounter = 0;
function nextIp(): string {
  ipCounter++;
  return `10.0.0.${ipCounter}`;
}

function reqWithIp(ip: string) {
  return { headers: { "x-forwarded-for": ip } };
}

// Default: the owner, with no DB password (so the env AUTH_PASSWORD/
// AUTH_PASSWORD_HASH fallback applies, which is what these tests exercise)
// and 2FA off - keeps every pre-existing password-only test in this file
// passing unchanged.
const OWNER_ROW = {
  id: "user-owner",
  role: "ADMIN" as const,
  passwordHash: null,
  totpEnabled: false,
  totpSecret: null,
  totpBackupCodes: [] as string[],
};

beforeEach(() => {
  process.env.TRUSTED_PROXY_COUNT = "1";
  findUniqueMock.mockReset().mockResolvedValue({ ...OWNER_ROW });
  updateMock.mockReset().mockResolvedValue({});
  userState.totpLastStep = null;
  userState.totpBackupCodes = [];
  updateManyMock.mockReset().mockImplementation(async (args) => spend(args));
});

describe("getClientIp", () => {
  // The extraction rules themselves are pinned in client-ip.test.ts; this only
  // checks that the login path reads TRUSTED_PROXY_COUNT from the environment.
  it("trusts no forwarding header when TRUSTED_PROXY_COUNT is unset", () => {
    delete process.env.TRUSTED_PROXY_COUNT;
    expect(getClientIp({ "x-forwarded-for": "203.0.113.5" })).toBe("unknown");
  });

  it("reads the right-most entry behind one declared proxy, not the client-written first", () => {
    expect(getClientIp({ "x-forwarded-for": "198.51.100.66, 203.0.113.5" })).toBe("203.0.113.5");
  });
});

// The rate limiter moved to lib/services/rate-limit.ts in v2.10.6 so its
// counters survive a restart; every property this block asserted moved with
// it, to __tests__/rate-limit.test.ts.

describe("authOptions credentials provider - authorize()", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns null when no password is provided", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    const result = await provider.authorize(
      { password: "" },
      reqWithIp(nextIp())
    );
    expect(result).toBeNull();
  });

  it("returns null when AUTH_PASSWORD is set and the password doesn't match", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    const result = await provider.authorize(
      { password: "wrong-password" },
      reqWithIp(nextIp())
    );
    expect(result).toBeNull();
  });

  it("returns the owner user when the password matches AUTH_PASSWORD (plaintext path)", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    const result = await provider.authorize(
      { password: "correct-horse" },
      reqWithIp(nextIp())
    );
    expect(result).toEqual({ id: "user-owner", name: "owner", role: "ADMIN" });
  });

  it("uses AUTH_USER_NAME as the display name when set", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    vi.stubEnv("AUTH_USER_NAME", "Alice");
    const result = await provider.authorize(
      { password: "correct-horse" },
      reqWithIp(nextIp())
    );
    expect(result).toEqual({ id: "user-owner", name: "Alice", role: "ADMIN" });
  });

  it("prefers AUTH_PASSWORD_HASH over AUTH_PASSWORD when both are set (bcrypt path)", async () => {
    const hash = await bcrypt.hash("correct-horse", 4);
    vi.stubEnv("AUTH_PASSWORD_HASH", hash);
    vi.stubEnv("AUTH_PASSWORD", "this-plaintext-must-be-ignored");
    const result = await provider.authorize(
      { password: "correct-horse" },
      reqWithIp(nextIp())
    );
    expect(result).toEqual({ id: "user-owner", name: "owner", role: "ADMIN" });
  });

  it("returns null when the password doesn't match AUTH_PASSWORD_HASH", async () => {
    const hash = await bcrypt.hash("correct-horse", 4);
    vi.stubEnv("AUTH_PASSWORD_HASH", hash);
    const result = await provider.authorize(
      { password: "wrong-password" },
      reqWithIp(nextIp())
    );
    expect(result).toBeNull();
  });

  it("returns null once the per-IP rate limit is exhausted, even with the correct password", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    const ip = nextIp();
    // authOptions' real CredentialsProvider defers to lib/services/rate-limit
    // (5 attempts/15min per ip+username) -
    // exhaust it with wrong passwords first, matching a real brute-force
    // attempt, then prove the 6th call is blocked even with valid creds.
    for (let i = 0; i < 5; i++) {
      await provider.authorize({ password: "wrong" }, reqWithIp(ip));
    }
    const result = await provider.authorize(
      { password: "correct-horse" },
      reqWithIp(ip)
    );
    expect(result).toBeNull();
  });
});

describe("the attempt counter follows the account, not the spelling", () => {
  it("counts every spelling of one username together", async () => {
    findUniqueMock.mockResolvedValue(null);
    const ip = nextIp();
    for (const username of ["alice", "Alice", " ALICE ", "ａlice", "aLiCe"]) {
      await provider.authorize({ username, password: "wrong" }, reqWithIp(ip));
    }
    findUniqueMock.mockClear();
    await provider.authorize({ username: "alicE", password: "wrong" }, reqWithIp(ip));
    // Refused before the account is even looked up.
    expect(findUniqueMock).not.toHaveBeenCalled();
  });
});

describe("the session token", () => {
  type Jwt = (args: { token: Record<string, unknown>; user?: unknown }) => Promise<Record<string, unknown>>;
  const jwt = authOptions.callbacks!.jwt as unknown as Jwt;

  it("never becomes the owner's, nor freshly issued, for lack of a field", async () => {
    await expect(jwt({ token: { sub: "x" } })).resolves.toEqual({ sub: "x" });
  });

  it("is stamped once, at sign-in", async () => {
    const signedIn = await jwt({ token: {}, user: { id: "u1", role: "MEMBER" } });
    expect(signedIn).toMatchObject({ userId: "u1", role: "MEMBER", issuedAt: expect.any(Number) });
    await expect(jwt({ token: { ...signedIn, issuedAt: 5 } })).resolves.toMatchObject({ issuedAt: 5 });
  });
});

describe("authOptions credentials provider - authorize() with 2FA", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("skips the 2FA check when totpEnabled is false - regression, unchanged behavior", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    findUniqueMock.mockResolvedValueOnce({ ...OWNER_ROW, totpEnabled: false, totpSecret: null, totpBackupCodes: [] });
    const result = await provider.authorize({ password: "correct-horse" }, reqWithIp(nextIp()));
    expect(result).toEqual({ id: "user-owner", name: "owner", role: "ADMIN" });
  });

  it("returns null when the owner row is missing entirely (un-migrated DB) rather than authenticating anyway", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    findUniqueMock.mockResolvedValueOnce(null);
    const result = await provider.authorize({ password: "correct-horse" }, reqWithIp(nextIp()));
    expect(result).toBeNull();
  });

  it("returns the owner user when the password and a correct TOTP code are both provided", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    const secret = generateTotpSecret();
    const token = await generateTotpToken({ secret });
    findUniqueMock.mockResolvedValueOnce({ ...OWNER_ROW, totpEnabled: true, totpSecret: secret, totpBackupCodes: [] });
    const result = await provider.authorize(
      { password: "correct-horse", totpCode: token },
      reqWithIp(nextIp())
    );
    expect(result).toEqual({ id: "user-owner", name: "owner", role: "ADMIN" });
  });

  it("returns null when the password is correct but the TOTP code is wrong", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    const secret = generateTotpSecret();
    findUniqueMock.mockResolvedValueOnce({ ...OWNER_ROW, totpEnabled: true, totpSecret: secret, totpBackupCodes: [] });
    const result = await provider.authorize(
      { password: "correct-horse", totpCode: "000000" },
      reqWithIp(nextIp())
    );
    expect(result).toBeNull();
  });

  // Signals "the password was right, now the code" so the login form can move
  // to its second step, instead of guessing from a flag fetched for the
  // instance owner before anyone had typed a username.
  it("asks for a code when the password is correct and none was provided", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    const secret = generateTotpSecret();
    findUniqueMock.mockResolvedValueOnce({ ...OWNER_ROW, totpEnabled: true, totpSecret: secret, totpBackupCodes: [] });

    await expect(
      provider.authorize({ password: "correct-horse" }, reqWithIp(nextIp())),
    ).rejects.toThrow(TOTP_REQUIRED);
  });

  it("does NOT ask for a code when the password is wrong - that would be an oracle", async () => {
    // The whole safety of the signal above: it must be unreachable without
    // valid credentials, or it would tell an attacker which accounts exist
    // and which have 2FA on.
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    findUniqueMock.mockResolvedValueOnce({ ...OWNER_ROW, totpEnabled: true, totpSecret: generateTotpSecret(), totpBackupCodes: [] });

    const result = await provider.authorize({ password: "wrong" }, reqWithIp(nextIp()));

    expect(result).toBeNull();
  });

  it("does not ask for a code on an account without 2FA, whatever the owner has", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    findUniqueMock.mockResolvedValueOnce({ ...OWNER_ROW, totpEnabled: false, totpSecret: null, totpBackupCodes: [] });

    await expect(
      provider.authorize({ password: "correct-horse" }, reqWithIp(nextIp())),
    ).resolves.not.toBeNull();
  });

  it("accepts a valid unused backup code and consumes it (removed from the stored array)", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    const secret = generateTotpSecret();
    const backupCodes = generateBackupCodes();
    const hashed = await hashBackupCodes(backupCodes);
    userState.totpBackupCodes = hashed;
    findUniqueMock.mockResolvedValueOnce({ ...OWNER_ROW, totpEnabled: true, totpSecret: secret, totpBackupCodes: hashed });

    const result = await provider.authorize(
      { password: "correct-horse", totpCode: backupCodes[0] },
      reqWithIp(nextIp())
    );

    expect(result).toEqual({ id: "user-owner", name: "owner", role: "ADMIN" });
    expect(userState.totpBackupCodes).toEqual(hashed.filter((_, i) => i !== 0));
  });

  it("rejects an already-consumed backup code (not present in the stored array)", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    const secret = generateTotpSecret();
    const backupCodes = generateBackupCodes();
    const hashed = await hashBackupCodes(backupCodes);
    const remaining = hashed.slice(1); // codes[0] already consumed in a prior login
    findUniqueMock.mockResolvedValueOnce({ ...OWNER_ROW, totpEnabled: true, totpSecret: secret, totpBackupCodes: remaining });

    const result = await provider.authorize(
      { password: "correct-horse", totpCode: backupCodes[0] },
      reqWithIp(nextIp())
    );

    expect(result).toBeNull();
    expect(updateMock).not.toHaveBeenCalled();
    expect(updateManyMock).not.toHaveBeenCalled();
  });

  // RFC 6238 §5.2: a code is accepted once.
  it("refuses a TOTP code a second time, even within its validity window", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    const secret = generateTotpSecret();
    const token = await generateTotpToken({ secret });
    findUniqueMock.mockResolvedValue({ ...OWNER_ROW, totpEnabled: true, totpSecret: secret, totpBackupCodes: [] });
    await expect(provider.authorize({ password: "correct-horse", totpCode: token }, reqWithIp(nextIp()))).resolves.not.toBeNull();
    await expect(provider.authorize({ password: "correct-horse", totpCode: token }, reqWithIp(nextIp()))).resolves.toBeNull();
  });

  it("refuses an older code once a newer one was accepted", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    const secret = generateTotpSecret();
    const now = Math.floor(Date.now() / 1000);
    const older = await generateTotpToken({ secret, epoch: now - 30 });
    userState.totpLastStep = Math.floor(now / 30);
    findUniqueMock.mockResolvedValue({ ...OWNER_ROW, totpEnabled: true, totpSecret: secret, totpBackupCodes: [] });
    await expect(provider.authorize({ password: "correct-horse", totpCode: older }, reqWithIp(nextIp()))).resolves.toBeNull();
  });

  it("lets only one of two logins racing with the same backup code through", async () => {
    vi.stubEnv("AUTH_PASSWORD", "correct-horse");
    const secret = generateTotpSecret();
    const backupCodes = generateBackupCodes();
    const hashed = await hashBackupCodes(backupCodes);
    userState.totpBackupCodes = hashed;
    // Both read the row before either spends the code.
    findUniqueMock.mockResolvedValue({ ...OWNER_ROW, totpEnabled: true, totpSecret: secret, totpBackupCodes: hashed });
    const results = await Promise.all([
      provider.authorize({ password: "correct-horse", totpCode: backupCodes[3] }, reqWithIp(nextIp())),
      provider.authorize({ password: "correct-horse", totpCode: backupCodes[3] }, reqWithIp(nextIp())),
    ]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect(userState.totpBackupCodes).toHaveLength(hashed.length - 1);
  });
});

// ── v2.0 multi-user: password precedence & per-user resolution ──────────────
//
// The rule these lock in: a DB password hash wins absolutely. Once a user has
// one, the env AUTH_PASSWORD/AUTH_PASSWORD_HASH is ignored entirely for them -
// two simultaneously-valid passwords for one account would make the weaker one
// the real security level, and an env credential can't be rotated per-user.
// The env fallback therefore only ever authenticates the owner, and only while
// the owner has no DB password of their own.
describe("authorize() - v2.0 password precedence", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the DB hash and IGNORES a conflicting env password once the user has one", async () => {
    vi.stubEnv("AUTH_PASSWORD", "env-password");
    const dbHash = await bcrypt.hash("db-password", 10);
    findUniqueMock.mockResolvedValue({ ...OWNER_ROW, username: "alice", passwordHash: dbHash });

    const viaEnv = await provider.authorize(
      { username: "alice", password: "env-password" },
      reqWithIp(nextIp())
    );
    expect(viaEnv).toBeNull();

    const viaDb = await provider.authorize(
      { username: "alice", password: "db-password" },
      reqWithIp(nextIp())
    );
    expect(viaDb).toEqual({ id: "user-owner", name: "owner", role: "ADMIN" });
  });

  it("falls back to the env password only while the owner has no DB hash", async () => {
    vi.stubEnv("AUTH_PASSWORD", "env-password");
    findUniqueMock.mockResolvedValue({ ...OWNER_ROW, passwordHash: null });

    const result = await provider.authorize({ password: "env-password" }, reqWithIp(nextIp()));
    expect(result).toEqual({ id: "user-owner", name: "owner", role: "ADMIN" });
  });

  it("never lets the env password authenticate a non-owner user", async () => {
    vi.stubEnv("AUTH_PASSWORD", "env-password");
    // A member with no DB password yet (invited but never completed setup):
    // the env credential is the owner's, so it must not open their account.
    findUniqueMock.mockResolvedValue({
      ...OWNER_ROW,
      id: "user-partner",
      role: "MEMBER",
      username: "partner",
      passwordHash: null,
    });

    const result = await provider.authorize(
      { username: "partner", password: "env-password" },
      reqWithIp(nextIp())
    );
    expect(result).toBeNull();
  });

  it("returns the authenticated user's own id and role, not a hardcoded owner", async () => {
    const dbHash = await bcrypt.hash("partner-password", 10);
    findUniqueMock.mockResolvedValue({
      ...OWNER_ROW,
      id: "user-partner",
      role: "MEMBER",
      username: "partner",
      passwordHash: dbHash,
    });

    const result = await provider.authorize(
      { username: "partner", password: "partner-password" },
      reqWithIp(nextIp())
    );
    expect(result).toEqual({ id: "user-partner", name: "owner", role: "MEMBER" });
  });

  it("returns null for an unknown username instead of falling through to the owner", async () => {
    vi.stubEnv("AUTH_PASSWORD", "env-password");
    findUniqueMock.mockResolvedValue(null);

    const result = await provider.authorize(
      { username: "nobody", password: "env-password" },
      reqWithIp(nextIp())
    );
    expect(result).toBeNull();
  });
});
