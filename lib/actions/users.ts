"use server";

import { randomBytes } from "node:crypto";
import { actionError, actionOk, type ActionResult } from "@/lib/domain/action-result";
import { AUDIT, recordAuditEvent } from "@/lib/services/audit-log";
import { clearAttempts, consumeAttempt, LOGIN_MAX_ATTEMPTS } from "@/lib/services/rate-limit";
import { decryptSecret, encryptSecret, tokenLookupHash } from "@/lib/domain/crypto-at-rest";
import { revalidatePath } from "next/cache";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/db/prisma";
import { getViewer, requireAdmin, isAuthEnabled, OWNER_USER_ID } from "@/lib/auth-context";
import { normalizeUsername, validateCredentials } from "@/lib/domain/users";

/**
 * User management, bootstrap and invitations (v2.0) - see CLAUDE.md's
 * "Multi-user architecture".
 *
 * The bootstrap flow (first login on an instance that just turned
 * AUTH_ENABLED on) and the invitation flow are deliberately the same shape:
 * "choose your own username and password". The admin never sets anyone else's
 * password - they hand out a single-use link and the invitee sets their own,
 * so the admin never knows it and it never travels through a second channel.
 */

const INVITATION_TTL_MS = 48 * 60 * 60 * 1000;
const BCRYPT_ROUNDS = 10;

/**
 * Whether the app must show the "create your admin account" screen: auth is
 * on, but the owner has no way to log in yet and no env password to fall back
 * on. This is the day-180 case - an instance that ran happily in mono mode
 * for months and only now turned auth on. Its data is already attached to the
 * owner row, so this screen only sets credentials; nothing is moved.
 */
export async function needsBootstrap(): Promise<boolean> {
  if (!isAuthEnabled()) return false;
  if (process.env.AUTH_PASSWORD || process.env.AUTH_PASSWORD_HASH) return false;

  const owner = await prisma.user.findUnique({
    where: { id: OWNER_USER_ID },
    select: { passwordHash: true },
  });
  return !owner?.passwordHash;
}

/**
 * True when the owner is still relying on the env password while having no DB
 * account of their own - login works, but user management can't (there's no
 * username to attribute anything to). Settings surfaces a "finish setting up
 * your account" banner on this, rather than forcing an interruption.
 */
export async function ownerNeedsAccountSetup(): Promise<boolean> {
  if (!isAuthEnabled()) return false;
  const owner = await prisma.user.findUnique({
    where: { id: OWNER_USER_ID },
    select: { passwordHash: true, username: true },
  });
  return !owner?.passwordHash || !owner.username;
}

/**
 * Sets credentials on the pre-existing owner row (never creates a second
 * user): every pre-v2 row in the database already points at it, so this is
 * what "your existing data will be attached to this account" actually means -
 * an UPDATE, not a data migration that could half-fail.
 */
export async function bootstrapOwner(formData: FormData): Promise<void> {
  if (!(await needsBootstrap())) throw new Error("Already set up.");

  // Bootstrap is trust-on-first-use: whoever submits first becomes the ADMIN
  // owner. That is acceptable only on an EMPTY instance. If data already
  // exists (an instance that turned AUTH_ENABLED on after running open, say),
  // an anonymous visitor claiming the owner would seize someone else's data,
  // so refuse and send the operator to the AUTH_PASSWORD_HASH env path instead.
  const [accountCount, extraUsers] = await Promise.all([
    prisma.account.count(),
    prisma.user.count({ where: { id: { not: OWNER_USER_ID } } }),
  ]);
  if (accountCount > 0 || extraUsers > 0) {
    throw new Error(
      "This instance already holds data. Set AUTH_PASSWORD_HASH in the environment to secure the owner account instead of the setup screen.",
    );
  }

  const rawUsername = (formData.get("username") as string) || "";
  const password = (formData.get("password") as string) || "";
  const check = validateCredentials(rawUsername, password);
  if (!check.ok) throw new Error(check.error);

  await prisma.user.update({
    where: { id: OWNER_USER_ID },
    data: {
      username: normalizeUsername(rawUsername),
      displayName: rawUsername.trim(),
      passwordHash: await bcrypt.hash(password, BCRYPT_ROUNDS),
      role: "ADMIN",
    },
  });
  revalidatePath("/");
}

export async function listUsers() {
  await requireAdmin();
  return prisma.user.findMany({
    select: { id: true, username: true, displayName: true, role: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
}

export async function listInvitations() {
  await requireAdmin();
  const rows = await prisma.invitation.findMany({
    where: { usedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, token: true, expiresAt: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  // Decrypted for display: an admin has to be able to copy the link again.
  return rows.map((r) => ({ ...r, token: decryptSecret(r.token)! }));
}

/**
 * 256 bits of entropy, same generation shape as ShareLink/ApiKey tokens - an
 * invitation link is a bearer credential reachable from wherever it's pasted,
 * so guessability is the only thing protecting it before it's used.
 */
export async function createInvitation(): Promise<{ token: string }> {
  const admin = await requireAdmin();
  const token = randomBytes(32).toString("base64url");
  await prisma.invitation.create({
    data: {
      // Stored encrypted; tokenHash is what every lookup below matches on,
      // since a random IV means the ciphertext is different every time.
      token: encryptSecret(token)!,
      tokenHash: tokenLookupHash(token),
      createdByUserId: admin.id,
      expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
    },
  });
  await recordAuditEvent({
    action: AUDIT.invitationCreated, actorId: admin.id, targetType: "Invitation",
  });
  revalidatePath("/settings");
  return { token };
}

export async function revokeInvitation(id: string): Promise<void> {
  await requireAdmin();
  await prisma.invitation.delete({ where: { id } });
  revalidatePath("/settings");
}

/**
 * Unauthenticated: called by the /invite/[token] page before any account exists.
 *
 * One indexed read and nothing written, on purpose: the token is 256 random
 * bits, so there is no guessing to slow down, and a counter keyed on what an
 * anonymous caller sends would be a table they can grow at will.
 */
export async function isInvitationValid(token: string): Promise<boolean> {
  if (typeof token !== "string") return false;
  const invitation = await prisma.invitation.findUnique({
    where: { tokenHash: tokenLookupHash(token) },
    select: { usedAt: true, expiresAt: true },
  });
  return !!invitation && invitation.usedAt === null && invitation.expiresAt > new Date();
}

/**
 * Redeems an invitation into a real account. The token is consumed in the
 * same transaction that creates the user, so a link can never mint two
 * accounts even if it's opened twice at once.
 */
export async function acceptInvitation(token: string, formData: FormData): Promise<void> {
  const rawUsername = (formData.get("username") as string) || "";
  const password = (formData.get("password") as string) || "";
  const check = validateCredentials(rawUsername, password);
  if (!check.ok) throw new Error(check.error);

  // Before the hash, which is slow by design: without a live invitation an
  // anonymous caller gets no work out of the server. The transaction below
  // still decides alone who redeems it.
  if (!(await isInvitationValid(token))) throw new Error("invalid_invitation");

  const username = normalizeUsername(rawUsername);
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  await prisma.$transaction(async (tx) => {
    const invitation = await tx.invitation.findUnique({
      where: { tokenHash: tokenLookupHash(token) },
      select: { id: true, expiresAt: true },
    });
    if (!invitation || invitation.expiresAt <= new Date()) {
      throw new Error("invalid_invitation");
    }
    // Consume the token FIRST, conditionally on it still being unused: the
    // row-level lock on this updateMany serializes two concurrent redemptions,
    // so exactly one sees count 1 and the other sees 0 and aborts before any
    // user is created. A read-then-write (the previous shape) let both reads
    // pass and both create a user from one single-use link.
    const consumed = await tx.invitation.updateMany({
      where: { id: invitation.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    if (consumed.count !== 1) throw new Error("invalid_invitation");

    await tx.user.create({
      data: { username, displayName: rawUsername.trim(), passwordHash, role: "MEMBER" },
    });
    await recordAuditEvent({
      action: AUDIT.invitationRedeemed, actorLabel: username,
      targetType: "Invitation", targetId: invitation.id,
    });
  });
}

/**
 * Deleting a user cascades through everything they own (accounts, and
 * transitively every transaction/holding/balance under them) - the FKs are
 * all onDelete: Cascade. The owner can never be deleted: every row created by
 * the Python sync sidecar defaults to it, so removing it would break every
 * subsequent sync at the FK level.
 */
export async function deleteUser(id: string): Promise<void> {
  const admin = await requireAdmin();
  if (id === OWNER_USER_ID) throw new Error("The instance owner cannot be deleted.");
  if (id === admin.id) throw new Error("You cannot delete your own account.");
  const victim = await prisma.user.findUnique({ where: { id }, select: { username: true } });
  // Company.manager is onDelete: Restrict - the delete would fail with a raw
  // FK error. Said plainly instead: management goes to someone else first,
  // so the company's accounts never disappear with a user.
  if ((await prisma.company.count({ where: { managerUserId: id } })) > 0) {
    throw new Error("This user manages a company: hand its management over or delete it first.");
  }
  await prisma.user.delete({ where: { id } });
  // Recorded AFTER the delete and with no foreign key, so the trace outlives
  // the row - which is exactly the case where it is worth having.
  await recordAuditEvent({
    action: AUDIT.userDeleted, actorId: admin.id,
    targetType: "User", targetId: id, detail: victim?.username ?? null,
  });
  revalidatePath("/settings");
}

/** What the account section needs to render: who you are, and whether you are
 *  still relying on the env password rather than a real account. */
export async function getOwnAccount() {
  const viewer = await getViewer();
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: viewer.id },
    select: { username: true, displayName: true, role: true, passwordHash: true },
  });
  return {
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    isMonoMode: viewer.isMonoMode,
    // True for the owner of an instance that turned AUTH_ENABLED on while an
    // env password was already set: login works, but there is no DB account
    // yet, so they have no username to be invited *by* and no password they
    // can change from inside the app.
    needsSetup: !user.passwordHash || !user.username,
  };
}

/**
 * Self-service credential change for the logged-in user.
 *
 * Also the completion path for an owner still on the env password: they have
 * no DB hash to check against, so no current password is required, and they
 * can claim a username at the same time. Once a hash exists here the env
 * credential stops applying to them entirely (see resolveUser in lib/auth.ts),
 * which is the point - two simultaneously-valid passwords would make the
 * weaker one the real security level.
 */
/**
 * Expected failures are returned, not thrown: Next replaces a thrown Server
 * Action error with an opaque digest in production, so "wrong current
 * password" reached the user in development and nothing once deployed. The
 * component already mapped these keys to translated sentences - it just never
 * received them. Same treatment as lib/actions/totp.ts and sync.ts.
 */
export type ChangePasswordResult = ActionResult<void, "invalid_current_password" | "too_many_attempts" | "username_required" | "auth_disabled">;

export async function changeOwnPassword(formData: FormData): Promise<ChangePasswordResult> {
  const viewer = await getViewer();
  if (viewer.isMonoMode) return actionError("auth_disabled");

  const current = (formData.get("currentPassword") as string) || "";
  const next = (formData.get("newPassword") as string) || "";
  const rawUsername = ((formData.get("username") as string) || "").trim();

  const user = await prisma.user.findUniqueOrThrow({
    where: { id: viewer.id },
    select: { passwordHash: true, username: true },
  });

  // Validate the username against the real rules only when one is being
  // claimed; an established account passes a placeholder so the password
  // rules still apply on their own.
  const claiming = !user.username && rawUsername !== "";
  const check = validateCredentials(claiming ? rawUsername : "placeholder", next);
  // The validator's own message is already written for a human, so it rides
  // along as `detail` rather than being flattened into one generic key.
  if (!check.ok) return actionError("invalid_current_password", check.error);
  if (!user.username && !claiming) return actionError("username_required");
  // A user still on the env password (owner, pre-bootstrap) has no DB hash to
  // check against - they set one here for the first time, after which the env
  // credential stops applying to them entirely (see resolveUser in lib/auth.ts).
  if (user.passwordHash) {
    // Limited like a login: an open session must not be a way to try
    // passwords without the brake the login form has.
    const bucket = `password|${viewer.id}`;
    if (!(await consumeAttempt(bucket, LOGIN_MAX_ATTEMPTS))) return actionError("too_many_attempts");
    if (!(await bcrypt.compare(current, user.passwordHash))) return actionError("invalid_current_password");
    await clearAttempts(bucket);
  }

  await prisma.user.update({
    where: { id: viewer.id },
    data: {
      passwordHash: await bcrypt.hash(next, BCRYPT_ROUNDS),
      // Changing a password that somebody else may know has to end the
      // sessions that password opened, or the change protects nothing: a
      // 30-day JWT issued before it keeps working for a month.
      sessionsRevokedAt: new Date(),
      ...(claiming ? { username: normalizeUsername(rawUsername), displayName: rawUsername } : {}),
    },
  });
  revalidatePath("/settings");
  return actionOk();
}

/**
 * Ends every session this user has, on every device, without touching their
 * account or their data.
 *
 * The gap this closes: a 30-day JWT cannot be recalled, so before this the
 * only way to stop one was `deleteUser`, which cascades the whole portfolio.
 * "My phone was stolen" had no answer that did not also destroy years of
 * transactions.
 *
 * The revoking browser is signed out too, deliberately - "log out everywhere"
 * that quietly spares the device you typed it on is the version people
 * misread, and re-authenticating costs one password entry.
 */
/**
 * Ends every session of the caller, this browser's included. The model for
 * how a Settings action reports back (see lib/domain/action-result.ts): this
 * one used to throw "auth_disabled" into a form nobody read, so in production
 * a failed "sign out everywhere" looked exactly like a successful one - on the
 * one control someone reaches for when a device has been stolen.
 */
export async function revokeOwnSessions(): Promise<ActionResult<void, "auth_disabled" | "revoke_failed">> {
  const viewer = await getViewer();
  if (viewer.isMonoMode) return actionError("auth_disabled");
  try {
    await prisma.user.update({
      where: { id: viewer.id },
      data: { sessionsRevokedAt: new Date() },
    });
  } catch (error) {
    console.error("Could not revoke sessions:", error);
    return actionError("revoke_failed");
  }
  await recordAuditEvent({
    action: AUDIT.sessionsRevoked, actorId: viewer.id, targetType: "User", targetId: viewer.id,
  });
  revalidatePath("/settings");
  return actionOk();
}

/**
 * The admin equivalent, for a member who cannot reach their own Settings -
 * the exact situation a lost device creates.
 *
 * Never applicable to the caller: an admin ending their own sessions goes
 * through revokeOwnSessions, which is honest about signing them out.
 */
export async function revokeUserSessions(id: string): Promise<void> {
  const admin = await requireAdmin();
  if (id === admin.id) throw new Error("Use the account section to end your own sessions.");
  const target = await prisma.user.findUnique({ where: { id }, select: { username: true } });
  await prisma.user.update({ where: { id }, data: { sessionsRevokedAt: new Date() } });
  await recordAuditEvent({
    action: AUDIT.sessionsRevoked, actorId: admin.id,
    targetType: "User", targetId: id, detail: target?.username ?? null,
  });
  revalidatePath("/settings");
}
