import { formatCurrency, formatDateShort } from "@/lib/utils/format";
import { ProgressBar } from "@/components/ui/progress-bar";
import type { getTranslations } from "next-intl/server";
import type { PeaDeposits } from "@/lib/domain/pea-deposits";
import { PEA_DEPOSIT_CEILING_CENTS } from "@/lib/domain/pea-deposits";

type T = Awaited<ReturnType<typeof getTranslations>>;

/** Pay-ins against the PEA ceiling (v2.24, lib/domain/pea-deposits.ts). */
export function PeaCeilingSection({ td, deposits, intlLocale }: Readonly<{ td: T; deposits: PeaDeposits; intlLocale: string }>) {
  const pct = Math.min(100, Math.round((Number(deposits.depositedCents) / Number(PEA_DEPOSIT_CEILING_CENTS)) * 100));
  return (
    <div className="border-t border-[var(--border)] px-6 py-4">
      <div className="flex items-baseline justify-between gap-4 flex-wrap text-sm">
        <p className="text-xs text-[var(--muted)] uppercase tracking-wider">{td("peaCeiling.title")}</p>
        <p className="tabular-nums amount">
          {formatCurrency(deposits.depositedCents, 0)} / {formatCurrency(PEA_DEPOSIT_CEILING_CENTS, 0)}
        </p>
      </div>
      <ProgressBar
        value={pct}
        max={100}
        label={td("peaCeiling.aria", { pct })}
        className="mt-2"
        fillClassName={deposits.overCeiling ? "bg-[var(--negative)]" : "bg-[var(--accent)]"}
      />
      <p className="text-xs text-[var(--muted)] mt-1.5 amount">
        {deposits.overCeiling
          ? td("peaCeiling.over")
          : td("peaCeiling.remaining", { amount: formatCurrency(deposits.remainingCents, 0) })}
        {deposits.since && <> · {td("peaCeiling.since", { date: formatDateShort(deposits.since, intlLocale) })}</>}
      </p>
    </div>
  );
}
