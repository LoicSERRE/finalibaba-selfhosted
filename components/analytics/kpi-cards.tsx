import { formatCurrency } from "@/lib/utils/format";
import type { getTranslations } from "next-intl/server";

type T = Awaited<ReturnType<typeof getTranslations>>;

export function KpiCards({
  t,
  hasTaxData,
  netWorth,
  netWorthBeforeTax,
  financialNetWorth,
  hasVehicles,
  grossAssets,
  totalLiabilities,
  totalLatentTax,
  unsettledTaxDue,
  investedPct,
  momDelta,
}: Readonly<{
  t: T;
  hasTaxData: boolean;
  /** After latent tax - see AnalyticsResult's own field comment. */
  netWorth: bigint;
  netWorthBeforeTax: bigint;
  /** Net worth after tax without the cars (v2.24), shown only when there is one. */
  financialNetWorth: bigint;
  hasVehicles: boolean;
  grossAssets: bigint;
  totalLiabilities: bigint;
  totalLatentTax: bigint;
  /** Tax owed on realised gains, not settled yet: a liability like the latent tax. */
  unsettledTaxDue: bigint;
  investedPct: number;
  momDelta: number | null;
}>) {
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl p-5">
        <p className="text-xs text-[var(--muted)] uppercase tracking-wider mb-2">{t("kpis.netWorth")}</p>
        <p className="text-xl sm:text-2xl font-semibold tabular-nums text-[var(--accent-text)] amount">
          {formatCurrency(netWorth, 0)}
        </p>
        {momDelta !== null && (
          <p
            className={`amount text-xs tabular-nums mt-1 ${
              momDelta >= 0 ? "text-[var(--positive)]" : "text-[var(--negative)]"
            }`}
          >
            {momDelta >= 0 ? "+" : ""}
            {formatCurrency(momDelta, 0)} {t("kpis.thisMonth")}
          </p>
        )}
        {hasTaxData && (
          <p className="text-xs text-[var(--muted)] mt-1 amount">
            ~{formatCurrency(netWorthBeforeTax, 0)} {t("kpis.beforeTax")}
          </p>
        )}
        {hasVehicles && (
          <p className="text-xs text-[var(--muted)] mt-1 amount">
            {formatCurrency(financialNetWorth, 0)} {t("kpis.financial")}
          </p>
        )}
      </div>
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl p-5">
        <p className="text-xs text-[var(--muted)] uppercase tracking-wider mb-2">{t("kpis.grossWorth")}</p>
        <p className="text-xl sm:text-2xl font-semibold tabular-nums text-[var(--foreground)] amount">
          {formatCurrency(grossAssets, 0)}
        </p>
      </div>
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl p-5">
        <p className="text-xs text-[var(--muted)] uppercase tracking-wider mb-2">{t("kpis.totalLiabilities")}</p>
        <p className="text-xl sm:text-2xl font-semibold tabular-nums text-[var(--negative)] amount">
          {formatCurrency(totalLiabilities + totalLatentTax + unsettledTaxDue, 0)}
        </p>
        {grossAssets > BigInt(0) && (
          <div className="mt-1 space-y-0.5">
            <p className="text-xs text-[var(--muted)] amount">
              {t("kpis.debts")} {formatCurrency(totalLiabilities, 0)}
            </p>
            {hasTaxData && (
              <p className="text-xs text-[var(--muted)] amount">
                {t("kpis.latentTax")} {formatCurrency(totalLatentTax, 0)}
              </p>
            )}
            {unsettledTaxDue > BigInt(0) && (
              <p className="text-xs text-[var(--muted)] amount">
                {t("kpis.taxDue")} {formatCurrency(unsettledTaxDue, 0)}
              </p>
            )}
          </div>
        )}
      </div>
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl p-5">
        <p className="text-xs text-[var(--muted)] uppercase tracking-wider mb-2">{t("kpis.investedRate")}</p>
        <p className="text-xl sm:text-2xl font-semibold tabular-nums text-[var(--foreground)]">
          {investedPct}%
        </p>
        <p className="text-xs text-[var(--muted)] mt-1">{t("kpis.ofGross")}</p>
      </div>
    </div>
  );
}
