"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { changeOwnPassword } from "@/lib/actions/users";
import { guardAction } from "@/lib/utils/action-state";
import { FormAlert } from "@/components/ui/form-alert";

const guardedChangePassword = guardAction(changeOwnPassword);

/**
 * Your own account: who you are, and how to change your password.
 *
 * Also the only path out of the "still on the env password" state. Turning
 * AUTH_ENABLED on while AUTH_PASSWORD is already set deliberately does NOT
 * force the bootstrap screen (login keeps working, see needsBootstrap), but
 * that leaves the owner with no username and no in-app password - so this
 * section prompts for both, once, and then behaves like a normal password
 * form. Without it that state had no exit at all.
 */
export function AccountSection({
  username,
  displayName,
  role,
  needsSetup,
}: Readonly<{
  username: string | null;
  displayName: string | null;
  role: "ADMIN" | "MEMBER";
  needsSetup: boolean;
}>) {
  const t = useTranslations("settings.account");
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function handleSubmit(formData: FormData) {
    setSaving(true);
    setError(null);
    setDone(false);
    // guardAction: a thrown error (lost connection, expired session) used to
    // land in a catch that displayed e.message - in production an opaque
    // digest. It now arrives as the "unexpected" key like any other failure.
    // Same model as SessionControls; see lib/domain/action-result.ts.
    const result = await guardedChangePassword(formData);
    setSaving(false);
    if (!result.ok) {
      const known: Record<typeof result.error, string> = {
        invalid_current_password: t("errorWrongPassword"),
        too_many_attempts: t("errorTooManyAttempts"),
        username_required: t("errorUsernameRequired"),
        auth_disabled: t("errorAuthDisabled"),
        unexpected: t("errorUnexpected"),
      };
      setError(result.detail ?? known[result.error]);
      return;
    }
    setDone(true);
    router.refresh();
  }

  return (
    <section id="account" className="space-y-4">
      <div>
        <h2 className="text-base font-semibold text-[var(--foreground)]">{t("title")}</h2>
        <p className="text-sm text-[var(--muted)] mt-1">
          {username
            ? t("signedInAs", { name: displayName ?? username, role: role === "ADMIN" ? t("roleAdmin") : t("roleMember") })
            : t("noUsernameYet")}
        </p>
      </div>

      {needsSetup && (
        <div className="flex gap-2.5 rounded-xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-4 py-3">
          <TriangleAlert size={16} aria-hidden="true" className="text-[var(--warning)] shrink-0 mt-0.5" />
          <p className="text-sm text-[var(--warning)]">{t("setupNotice")}</p>
        </div>
      )}

      <form action={handleSubmit} className="bg-[var(--surface)] border border-[var(--border)] rounded-xl p-4 space-y-3">
        {!username && (
          <Input
            label={t("username")}
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            placeholder={t("usernamePlaceholder")}
          />
        )}
        {/* An account with no password hash authenticated via the env
            credential, so there is nothing to verify against - asking for a
            "current password" there would be asking for the .env value, which
            is not what this field means. */}
        {/* Chrome warns that a password form without a username field cannot
            be filled or saved correctly ("Password forms should have
            (optionally hidden) username fields"). Once the account has one it
            is not asked for again, so it is supplied hidden - password
            managers need it to know WHICH credential is being changed. */}
        {username && (
          <input type="text" name="username" value={username} autoComplete="username" readOnly hidden />
        )}
        {!needsSetup && (
          <Input
            label={t("currentPassword")}
            name="currentPassword"
            type="password"
            autoComplete="current-password"
          />
        )}
        <Input
          label={t("newPassword")}
          name="newPassword"
          type="password"
          autoComplete="new-password"
          hint={t("passwordHint")}
        />
        <div className="flex items-center gap-3 flex-wrap">
          <Button type="submit" disabled={saving}>
            <KeyRound size={14} aria-hidden="true" />
            {saving ? t("saving") : needsSetup ? t("finishSetup") : t("changePassword")}
          </Button>
        </div>
        <FormAlert tone="success">{done ? t("saved") : null}</FormAlert>
        <FormAlert tone="error">{error}</FormAlert>
      </form>
    </section>
  );
}
