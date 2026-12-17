import { formatCurrency } from "@/lib/utils/format";
import { InfoTooltip } from "@/components/ui/info-tooltip";
import type { InvestPerfRow } from "@/lib/domain/analytics";
import type { getTranslations } from "next-intl/server";
import { ScrollRegion } from "@/components/ui/scroll-region";
import { PortfolioReturnsLine } from "@/components/analytics/portfolio-returns-line";
import type { PortfolioReturns } from "@/lib/domain/investment-returns";

type T = Awaited<ReturnType<typeof getTranslations>>;

export function InvestmentPerformanceSection({
  t,
  intlLocale,
  investPerfRows,
  investTotalCostBasis,
  investTotalInvested,
  investTotalValue,
  investTotalGain,
  investTotalRealizedGain,
  investTotalGainNet,
  investTotalTax,
  investReturnPct,
  investCAGR,
  investAllHaveDates,
  investReturns,
  taxRatePea,
  taxRateCto,
}: Readonly<{
  t: T;
  intlLocale: string;
  investPerfRows: InvestPerfRow[];
  investTotalCostBasis: bigint;
  investTotalInvested: bigint;
  investTotalValue: bigint;
  /** Latent gain only; the realised part is investTotalRealizedGain. */
  investTotalGain: bigint;
  investTotalRealizedGain: bigint;
  investTotalGainNet: bigint;
  investTotalTax: bigint;
  investReturnPct: number;
  investCAGR: number | null;
  investAllHaveDates: boolean;
  investReturns: PortfolioReturns;
  taxRatePea: number;
  taxRateCto: number;
}>) {
  // Everything sold still has a result worth showing: its realised gain.
  if (investPerfRows.length === 0 || (investTotalCostBasis <= BigInt(0) && investTotalRealizedGain === BigInt(0))) return null;
  const totalGain = investTotalGain + investTotalRealizedGain;

  return (
    <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl p-4 sm:p-6">
      <h2 className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider mb-4 flex items-center gap-1">
        {t("performance.title")}
        <InfoTooltip>{t("performance.cagr", { pea: (taxRatePea * 100).toFixed(1), cto: (taxRateCto * 100).toFixed(1) })}</InfoTooltip>
      </h2>

      {/* Résumé global */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-5">
        <div>
          <p className="text-xs text-[var(--muted)] mb-1">{t("performance.invested")}</p>
          <p className="text-lg font-semibold tabular-nums text-[var(--foreground)] amount">
            {formatCurrency(investTotalInvested, 0)}
          </p>
        </div>
        <div>
          <p className="text-xs text-[var(--muted)] mb-1">{t("performance.currentValue")}</p>
          <p className="text-lg font-semibold tabular-nums text-[var(--foreground)] amount">
            {formatCurrency(investTotalValue, 0)}
          </p>
        </div>
        <div>
          <p className="text-xs text-[var(--muted)] mb-1">{t("performance.grossGain")}</p>
          <p className={`text-lg font-semibold tabular-nums ${totalGain >= BigInt(0) ? "text-[var(--positive)]" : "text-[var(--negative)]"} amount`}>
            {totalGain >= BigInt(0) ? "+" : ""}{formatCurrency(totalGain, 0)}
          </p>
          {investTotalRealizedGain !== BigInt(0) && (
            <p className="text-xs text-[var(--muted)] mt-0.5">
              {t("performance.latentPart")}{" "}
              <span className="amount">{investTotalGain >= BigInt(0) ? "+" : ""}{formatCurrency(investTotalGain, 0)}</span>
              {" · "}{t("performance.realizedPart")}{" "}
              <span className="amount">{investTotalRealizedGain >= BigInt(0) ? "+" : ""}{formatCurrency(investTotalRealizedGain, 0)}</span>
            </p>
          )}
          <p className="text-xs text-[var(--muted)] mt-0.5">
            {investReturnPct >= 0 ? "+" : ""}{investReturnPct.toFixed(1)}% {t("performance.onCost")}
            {investCAGR !== null && (
              <> · <span className={investCAGR >= 0 ? "text-[var(--positive)]" : "text-[var(--negative)]"}>
                {investCAGR >= 0 ? "+" : ""}{investCAGR.toFixed(1)}% {t("performance.perYear")}
              </span></>
            )}
          </p>
        </div>
        <div>
          <p className="text-xs text-[var(--muted)] mb-1">{t("performance.netGain")}</p>
          <p className={`text-lg font-semibold tabular-nums ${investTotalGainNet >= BigInt(0) ? "text-[var(--positive)]" : "text-[var(--negative)]"} amount`}>
            {investTotalGainNet >= BigInt(0) ? "+" : ""}{formatCurrency(investTotalGainNet, 0)}
          </p>
          {investTotalTax > BigInt(0) && (
            <p className="text-xs text-[var(--muted)] mt-0.5 amount">
              {t("performance.latentTax")} −{formatCurrency(investTotalTax, 0)}
            </p>
          )}
        </div>
      </div>

      <PortfolioReturnsLine t={t} intlLocale={intlLocale} returns={investReturns} />

      {/* Détail par compte */}
      {investPerfRows.length > 1 && (
        <ScrollRegion label={t("performance.title")} className="border-t border-[var(--border)] pt-4">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[var(--border)]">
                <th scope="col" className="pb-2 text-left text-xs font-medium text-[var(--muted)] uppercase tracking-wider whitespace-nowrap">{t("performance.colAccount")}</th>
                <th scope="col" className="pb-2 text-right text-xs font-medium text-[var(--muted)] uppercase tracking-wider whitespace-nowrap">{t("performance.colInvested")}</th>
                <th scope="col" className="pb-2 text-right text-xs font-medium text-[var(--muted)] uppercase tracking-wider whitespace-nowrap">{t("performance.colValue")}</th>
                <th scope="col" className="pb-2 text-right text-xs font-medium text-[var(--muted)] uppercase tracking-wider whitespace-nowrap">{t("performance.colGrossGain")}</th>
                <th scope="col" className="hidden sm:table-cell pb-2 text-right text-xs font-medium text-[var(--muted)] uppercase tracking-wider whitespace-nowrap">{t("performance.colNetGain")}</th>
                <th scope="col" className="hidden sm:table-cell pb-2 text-right text-xs font-medium text-[var(--muted)] uppercase tracking-wider whitespace-nowrap">{t("performance.colCagr")}</th>
              </tr>
            </thead>
            <tbody>
              {investPerfRows.map((row, i) => (
                <tr
                  key={row.id}
                  className={`${i < investPerfRows.length - 1 ? "border-b border-[var(--border)]" : ""} hover:bg-[var(--surface-elevated)] transition-colors`}
                >
                  <td className="py-3 pr-4">
                    <p className="font-medium text-[var(--foreground)]">{row.name}</p>
                    <p className="text-xs text-[var(--muted)]">
                      {row.institution}{row.subtype && ` · ${row.subtype}`}
                      {row.investmentStartDate && (
                        <> · {t("performance.since", { date: row.investmentStartDate.toLocaleDateString(intlLocale, { month: "short", year: "numeric" }) })}</>
                      )}
                    </p>
                  </td>
                  <td className="py-3 px-2 text-right tabular-nums text-[var(--muted)] amount">
                    {formatCurrency(row.costBasis, 0)}
                  </td>
                  <td className="py-3 px-2 text-right tabular-nums font-medium text-[var(--foreground)] amount">
                    {formatCurrency(row.value, 0)}
                  </td>
                  <td className="py-3 px-2 text-right tabular-nums">
                    <span className={row.gain >= BigInt(0) ? "amount text-[var(--positive)]" : "amount text-[var(--negative)]"}>
                      {row.gain >= BigInt(0) ? "+" : ""}{formatCurrency(row.gain, 0)}
                    </span>
                    <span className="block text-xs text-[var(--muted)]">
                      {row.returnPct >= 0 ? "+" : ""}{row.returnPct.toFixed(1)}%
                    </span>
                  </td>
                  <td className="hidden sm:table-cell py-3 px-2 text-right tabular-nums">
                    <span className={row.gainNet >= BigInt(0) ? "amount text-[var(--positive)]" : "amount text-[var(--negative)]"}>
                      {row.gainNet >= BigInt(0) ? "+" : ""}{formatCurrency(row.gainNet, 0)}
                    </span>
                  </td>
                  <td className="hidden sm:table-cell py-3 pl-2 text-right tabular-nums">
                    {row.cagr !== null ? (
                      <span className={row.cagr >= 0 ? "text-[var(--positive)]" : "text-[var(--negative)]"}>
                        {row.cagr >= 0 ? "+" : ""}{row.cagr.toFixed(1)}% {t("performance.perYear")}
                      </span>
                    ) : (
                      <span className="text-[var(--muted)] text-xs">-</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      )}
      {/* The CAGR methodology text moved into the header's InfoTooltip above
          (collapsed by default - was previously an always-visible footnote,
          real mobile-decluttering feedback). addDateHint stays visible here
          since it's actionable advice, not just descriptive methodology. */}
      {!investAllHaveDates && investPerfRows.length > 0 && (
        <p className="text-xs text-[var(--muted)] mt-3">{t("performance.addDateHint")}</p>
      )}
    </div>
  );
}
