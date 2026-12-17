"use client";

import { useTransition } from "react";
import { useTranslations } from "next-intl";
import { applyTaxProfileToAccounts } from "@/lib/actions/tax-profile";
import { toast } from "@/components/ui/toast";

/** Copies the saved profile's rates onto the user's own investment accounts.
 *  A separate button, never part of saving the profile: an account's rate is
 *  the user's call, and this rewrites every latent tax figure. */
export function ApplyTaxProfileButton() {
  const t = useTranslations("settings.taxProfile");
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const { updated } = await applyTaxProfileToAccounts();
          toast({ message: updated > 0 ? t("applied", { count: updated }) : t("appliedNone") });
        })
      }
      className="px-4 py-2 min-h-[44px] border border-[var(--border)] text-sm font-medium text-[var(--foreground)] rounded-lg hover:bg-[var(--surface-elevated)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed"
      title={t("applyHint")}
    >
      {t("apply")}
    </button>
  );
}
