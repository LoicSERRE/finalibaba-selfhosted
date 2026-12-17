import { InfoTooltip } from "@/components/ui/info-tooltip";
import { formatCurrency, formatSignedCurrency } from "@/lib/utils/format";
import type { OpeningBasis, PortfolioReturns } from "@/lib/domain/investment-returns";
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

interface XirrValueProps {
  t: T;
  returns: PortfolioReturns;
}

function XirrValue({ t, returns }: Readonly<XirrValueProps>) {
  const x = returns.xirr;
  if (x.status === "none") return <span>{t("returns.xirrNone")}</span>;
  // Under a year the rate is an extrapolation: say over how many days.
  const shortWindow = 365 > x.days ? ` (${t("returns.xirrShort", { days: x.days })})` : null;
  return (
    <span>
      <span className={`font-semibold tabular-nums ${tone(x.pct)}`}>{signed(x.pct)} {t("performance.perYear")}</span>
      {shortWindow}
    </span>
  );
}

interface InvestedLineProps {
  t: T;
  intlLocale: string;
  opening: OpeningBasis;
}

/** The money invested: the opening value plus the external flows since (v2.25). */
function InvestedLine({ t, intlLocale, opening }: Readonly<InvestedLineProps>) {
  const date = opening.since.toLocaleDateString(intlLocale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return (
    <p>
      {t("returns.invested", { date })}{" "}
      <span className="font-semibold tabular-nums text-[var(--foreground)] amount">{formatCurrency(opening.investedCents, 0)}</span>
      <span className="block">
        {t("returns.investedOpening")} <span className="tabular-nums amount">{formatCurrency(opening.openingValueCents, 0)}</span>
        {" · "}
        {t("returns.investedFlows")} <span className="tabular-nums amount">{formatSignedCurrency(opening.netFlowsCents, 0)}</span>
      </span>
    </p>
  );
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
      {returns.opening ? <InvestedLine t={t} intlLocale={intlLocale} opening={returns.opening} /> : null}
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
