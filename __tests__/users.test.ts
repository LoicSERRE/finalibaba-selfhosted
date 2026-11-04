import { describe, expect, it } from "vitest";
import {
  OWNER_USER_ID,
  normalizeUsername,
  validateCredentials,
  MIN_USERNAME_LENGTH,
  MIN_PASSWORD_LENGTH,
} from "@/lib/domain/users";

// Pure helpers only, same lib/domain boundary as every other test here - the
// Server Actions in lib/actions/users.ts (bootstrap, invitations) are DB
// orchestration and stay out of scope, per this project's stated
// lib/actions/* coverage exclusion.

describe("OWNER_USER_ID", () => {
  it("matches the id hardcoded in the v2 migration and in the Account/SyncLog DB defaults", () => {
    // If this ever changes, prisma/migrations/20260828160000_multi_user_foundation
    // and both @default("user-owner") column defaults must change with it, or
    // the Python sync sidecar starts writing rows pointing at a user that
    // doesn't exist.
    expect(OWNER_USER_ID).toBe("user-owner");
  });
});

describe("normalizeUsername", () => {
  it("lowercases and trims so one person can't end up with two lookalike accounts", () => {
    expect(normalizeUsername("  Alice  ")).toBe("alice");
    expect(normalizeUsername("ALICE")).toBe("alice");
  });

  it("leaves an already-normalized name untouched", () => {
    expect(normalizeUsername("alice")).toBe("alice");
  });

  it("applies NFKC so a look-alike cannot be a distinct name", () => {
    // Full-width "ａｌｉｃｅ" normalises to the plain ASCII form, so it can't coexist
    // as a second account that looks identical in the share-by-username list.
    expect(normalizeUsername("ａｌｉｃｅ")).toBe("alice");
  });
});

describe("validateCredentials", () => {
  it("accepts a username and password that both clear the minimums", () => {
    expect(validateCredentials("alice", "correct-horse-battery")).toEqual({ ok: true });
  });

  it("rejects a username shorter than the minimum, after normalization", () => {
    expect(validateCredentials("ab", "correct-horse-battery")).toEqual({
      ok: false,
      error: "username_too_short",
    });
    // Whitespace doesn't count toward the length - it's trimmed first.
    expect(validateCredentials(`${" ".repeat(10)}ab `, "correct-horse-battery")).toEqual({
      ok: false,
      error: "username_too_short",
    });
  });

  it("rejects a password shorter than the minimum", () => {
    expect(validateCredentials("alice", "short")).toEqual({ ok: false, error: "password_too_short" });
  });

  it("reports the username problem first when both are too short", () => {
    expect(validateCredentials("a", "b")).toEqual({ ok: false, error: "username_too_short" });
  });

  it("accepts exactly the minimum lengths (boundary)", () => {
    const username = "a".repeat(MIN_USERNAME_LENGTH);
    const password = "a".repeat(MIN_PASSWORD_LENGTH);
    expect(validateCredentials(username, password)).toEqual({ ok: true });
  });

  it("rejects a username with characters outside the safe set", () => {
    // A Cyrillic look-alike survives NFKC as a non-Latin character, so the
    // charset rule is what actually keeps impersonating names out.
    expect(validateCredentials("lоic", "correct-horse-battery")).toEqual({
      ok: false,
      error: "username_invalid",
    });
    expect(validateCredentials("has space", "correct-horse-battery").ok).toBe(false);
  });

  it("rejects a password longer than bcrypt's 72-byte limit rather than silently truncating it", () => {
    expect(validateCredentials("alice", "a".repeat(73))).toEqual({ ok: false, error: "password_too_long" });
  });
});
