"use client";

import { useTransition } from "react";
import { useTranslations } from "next-intl";
import { CheckCircle2, Circle } from "lucide-react";
import { setTaxYearPaid } from "@/lib/actions/tax-profile";

/**
 * Whether a year's tax on gains is paid. Until it is, net worth after tax
 * deducts it; past its due date it counts as paid anyway (the tax office
 * debits it), so the toggle disappears.
 */
export function TaxYearPaidButton({ year, paid, pastDue }: Readonly<{ year: number; paid: boolean; pastDue: boolean }>) {
  const t = useTranslations("taxReport");
  const [pending, startTransition] = useTransition();
  if (pastDue) return <p className="text-xs text-[var(--muted)]">{t("paidPastDue")}</p>;
  const Icon = paid ? CheckCircle2 : Circle;
  return (
    <button
      type="button"
      disabled={pending}
      aria-pressed={paid}
      onClick={() =>
        startTransition(async () => {
          await setTaxYearPaid(year, !paid);
        })
      }
      className="inline-flex items-center gap-2 px-3 py-2 min-h-[44px] border border-[var(--border)] text-xs font-medium text-[var(--foreground)] rounded-lg hover:bg-[var(--surface-elevated)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)] cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed"
    >
      <Icon size={14} aria-hidden="true" className={paid ? "text-[var(--positive)]" : "text-[var(--muted)]"} />
      {paid ? t("paid") : t("markPaid")}
    </button>
  );
}
