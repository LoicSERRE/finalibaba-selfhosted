import { InfoTooltip } from "@/components/ui/info-tooltip";
import { formatCurrency } from "@/lib/utils/format";
import type { PortfolioReturns } from "@/lib/domain/investment-returns";
import type { getTranslations } from "next-intl/server";

type T = Awaited<ReturnType<typeof getTranslations>>;

const signed = (pct: number) => `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
const tone = (pct: number) => (pct >= 0 ? "text-[var(--positive)]" : "text-[var(--negative)]");

/** The window's first day, as the TWR line and the index comparison both name it. */
export function returnsSince(returns: PortfolioReturns, intlLocale: string): string | null {
  return returns.twr
    ? returns.twr.since.toLocaleDateString(intlLocale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    : null;
}

function XirrValue({ t, returns }: Readonly<{ t: T; returns: PortfolioReturns }>) {
  const x = returns.xirr;
  if (x.status === "ok") {
    return <span className={`font-semibold tabular-nums ${tone(x.pct)}`}>{signed(x.pct)} {t("performance.perYear")}</span>;
  }
  if (x.status === "incomplete") {
    return (
      <span>
        {t("returns.xirrIncomplete")}{" "}
        <span className="amount">{formatCurrency(x.flowsCents, 0)}</span>
        {" / "}
        <span className="amount">{formatCurrency(x.investedCents, 0)}</span>
      </span>
    );
  }
  return <span>{t("returns.xirrNone")}</span>;
}

/** TWR and XIRR of the whole investment portfolio, under the performance summary. */
export function PortfolioReturnsLine({
  t,
  intlLocale,
  returns,
}: Readonly<{ t: T; intlLocale: string; returns: PortfolioReturns }>) {
  const twr = returns.twr;
  if (twr === null && returns.xirr.status === "none") return null;
  return (
    <div className="mb-5 rounded-lg border border-[var(--border)] px-3 py-2 text-xs text-[var(--muted)] space-y-1">
      <p className="flex items-center gap-1 font-medium uppercase tracking-wider">
        {t("returns.title")}
        <InfoTooltip>{t("returns.tooltip")}</InfoTooltip>
      </p>
      {twr && (
        <p>
          {t("returns.twr", { date: returnsSince(returns, intlLocale) ?? "" })}{" "}
          <span className={`font-semibold tabular-nums ${tone(twr.cumulativePct)}`}>{signed(twr.cumulativePct)}</span>
          {twr.annualizedPct !== null && (
            <> ({signed(twr.annualizedPct)} {t("performance.perYear")})</>
          )}
        </p>
      )}
      <p>
        {t("returns.xirr")} <XirrValue t={t} returns={returns} />
      </p>
    </div>
  );
}
