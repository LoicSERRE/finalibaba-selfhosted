import { InfoTooltip } from "@/components/ui/info-tooltip";
import { formatCurrency } from "@/lib/utils/format";
import { returnsSince } from "@/components/analytics/portfolio-returns-line";
import type { PortfolioReturns, SimulatedIndex } from "@/lib/domain/investment-returns";
import type { getTranslations } from "next-intl/server";

type T = Awaited<ReturnType<typeof getTranslations>>;

const signed = (pct: number) => `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;

/**
 * The portfolio against three indices over the TWR's window, each index fed
 * the very same flows on the same days (lib/domain/investment-returns.ts):
 * the return compared is the cumulative one, annualised past a year, and the
 * value is what the same money would be worth in the index now.
 */
export function BenchmarkSection({
  t,
  intlLocale,
  returns,
}: Readonly<{
  t: T;
  intlLocale: string;
  returns: PortfolioReturns;
}>) {
  const twr = returns.twr;
  if (twr === null || returns.benchmarks === null) return null;
  const rows = (
    [
      ["msciWorld", returns.benchmarks.msciWorld],
      ["sp500", returns.benchmarks.sp500],
      ["cac40", returns.benchmarks.cac40],
    ] as const
  ).filter((row): row is readonly [typeof row[0], SimulatedIndex] => row[1] !== null);
  if (rows.length === 0) return null;
  const annual = (pct: number | null) => (pct === null ? null : <> ({signed(pct)} {t("performance.perYear")})</>);

  return (
    <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl p-4 sm:p-6">
      <h2 className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider mb-1 flex items-center gap-1">
        {t("benchmark.title")}
        <InfoTooltip>{t("benchmark.footnote")}</InfoTooltip>
      </h2>
      <p className="text-xs text-[var(--muted)] mb-4">{t("benchmark.since", { date: returnsSince(returns, intlLocale) ?? "" })}</p>
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm text-[var(--foreground)]">{t("benchmark.yourPortfolio")}</span>
          <div className="text-right">
            <span className={`text-sm font-semibold tabular-nums ${twr.cumulativePct >= 0 ? "text-[var(--positive)]" : "text-[var(--negative)]"}`}>
              {signed(twr.cumulativePct)}
            </span>
            <span className="text-xs text-[var(--muted)] tabular-nums">{annual(twr.annualizedPct)}</span>
            <p className="text-xs text-[var(--muted)] tabular-nums amount">{formatCurrency(returns.endValueCents, 0)}</p>
          </div>
        </div>
        {rows.map(([key, index]) => {
          const gap = twr.cumulativePct - index.cumulativePct;
          return (
            <div key={key} className="flex items-center justify-between gap-2 pt-3 border-t border-[var(--border)]">
              <span className="text-sm text-[var(--muted)]">{t(`benchmark.${key}`)}</span>
              <div className="text-right">
                <div className="flex items-center justify-end gap-2">
                  <span className="text-sm tabular-nums text-[var(--muted)]">
                    {signed(index.cumulativePct)}
                    <span className="text-xs">{annual(index.annualizedPct)}</span>
                  </span>
                  <span
                    className={`text-xs font-medium tabular-nums px-1.5 py-0.5 rounded ${
                      gap >= 0
                        ? "bg-[var(--positive)]/15 text-[var(--positive-text)]"
                        : "bg-[var(--negative)]/15 text-[var(--negative-text)]"
                    }`}
                  >
                    {gap >= 0 ? "+" : ""}
                    {gap.toFixed(1)} {t("benchmark.pts")}
                  </span>
                </div>
                <p className="text-xs text-[var(--muted)]">
                  {t("benchmark.sameFlows")} <span className="tabular-nums amount">{formatCurrency(index.valueCents, 0)}</span>
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
