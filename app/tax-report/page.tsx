export const dynamic = "force-dynamic";

import { prisma } from "@/lib/db/prisma";
import { getViewer, viewAccountIds } from "@/lib/auth-context";
import { Receipt, ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/shared/empty-state";
import { ExportTaxReportButton } from "@/components/shared/export-tax-report-button";
import type { TaxReportExportData } from "@/lib/domain/tax-report-export";
import { InfoTooltip } from "@/components/ui/info-tooltip";
import { getAccountTaxRate } from "@/lib/domain/tax";
import { isTaxedOnSale } from "@/lib/domain/tax-due";
import { loadTaxDue } from "@/lib/services/tax-due";
import { TaxYearPaidButton } from "@/components/tax-report/tax-year-paid-button";
import { formatCurrency, localeToIntl } from "@/lib/utils/format";
import { getTranslations, getLocale } from "next-intl/server";
import { ScrollRegion } from "@/components/ui/scroll-region";

export default async function TaxReportPage({
  searchParams,
}: Readonly<{
  searchParams: Promise<{ year?: string }>;
}>) {
  const { year: yearParam } = await searchParams;
  const [t, tc, locale] = await Promise.all([getTranslations("taxReport"), getTranslations("common"), getLocale()]);
  const intlLocale = localeToIntl(locale);

  const now = new Date();
  const year = yearParam ? Number.parseInt(yearParam, 10) : now.getUTCFullYear();
  const startOfYear = new Date(Date.UTC(year, 0, 1));
  const startOfNextYear = new Date(Date.UTC(year + 1, 0, 1));

  const viewer = await getViewer();
  const accountIds = await viewAccountIds(viewer.id);

  const [sales, incomeEvents] = await Promise.all([
    prisma.sale.findMany({
      where: { accountId: { in: accountIds }, date: { gte: startOfYear, lt: startOfNextYear } },
      include: { account: { select: { name: true, taxTreatment: true, taxRatePct: true, investmentSubtype: true } } },
      orderBy: { date: "desc" },
    }),
    prisma.incomeEvent.findMany({
      where: { accountId: { in: accountIds }, date: { gte: startOfYear, lt: startOfNextYear } },
      include: { account: { select: { name: true } } },
      orderBy: { date: "desc" },
    }),
  ]);

  const salesWithGain = sales.map((s) => {
    const gainCents = s.proceedsCents - s.costBasisCents;
    // A sale inside a PEA is not taxed when made, whatever the account's rate.
    const rate = isTaxedOnSale(s.account) ? getAccountTaxRate(s.account) : 0;
    // Per-row reference figure only (as if this were the year's only sale) -
    // the actual estimated tax due (totalGainTaxCents below) nets gains and
    // losses per account first, same convention as the account-detail page's
    // aggregate tax figure.
    const taxCents = rate !== null && gainCents > BigInt(0) ? BigInt(Math.round(Number(gainCents) * rate)) : BigInt(0);
    return { ...s, gainCents, taxCents };
  });
  const totalRealizedGainCents = salesWithGain.reduce((sum, s) => sum + s.gainCents, BigInt(0));

  // The year's tax on gains, by the same rules as the net worth deduction
  // (lib/domain/tax-due.ts): gains and losses netted, earlier French losses
  // carried in, sales inside a PEA left out. It reads every year's sales,
  // since a loss of an earlier year can offset this one.
  const taxedAccounts = await prisma.account.findMany({
    where: { id: { in: accountIds } },
    select: { id: true, type: true, investmentSubtype: true, taxTreatment: true, taxRatePct: true },
  });
  const taxDue = await loadTaxDue(viewer.id, taxedAccounts, now);
  const taxYear = taxDue.years.find((y) => y.year === year) ?? null;
  const totalGainTaxCents = taxYear?.taxCents ?? BigInt(0);

  const netIncomeCents = (e: { amountCents: bigint; taxWithheldCents: bigint | null }) =>
    e.amountCents - (e.taxWithheldCents ?? BigInt(0));
  const dividends = incomeEvents.filter((e) => e.type === "DIVIDEND");
  const interest = incomeEvents.filter((e) => e.type === "INTEREST");
  const totalDividendsGrossCents = dividends.reduce((sum, e) => sum + e.amountCents, BigInt(0));
  const totalDividendsNetCents = dividends.reduce((sum, e) => sum + netIncomeCents(e), BigInt(0));
  const totalInterestGrossCents = interest.reduce((sum, e) => sum + e.amountCents, BigInt(0));
  const totalInterestNetCents = interest.reduce((sum, e) => sum + netIncomeCents(e), BigInt(0));

  const hasData = sales.length > 0 || incomeEvents.length > 0;

  const exportData: TaxReportExportData = {
    year,
    totalRealizedGainCents: Number(totalRealizedGainCents),
    totalGainTaxCents: Number(totalGainTaxCents),
    taxDueDate: taxYear?.dueDate ? taxYear.dueDate.toISOString().slice(0, 10) : null,
    lossUsedCents: Number(taxYear?.lossUsedCents ?? BigInt(0)),
    cryptoExempt: taxYear?.cryptoExempt ?? false,
    cryptoApproximate: taxYear?.cryptoApproximate ?? false,
    totalDividendsGrossCents: Number(totalDividendsGrossCents),
    totalDividendsNetCents: Number(totalDividendsNetCents),
    totalInterestGrossCents: Number(totalInterestGrossCents),
    totalInterestNetCents: Number(totalInterestNetCents),
    sales: salesWithGain.map((s) => ({
      ticker: s.ticker,
      name: s.name,
      estimated: s.estimated,
      accountName: s.account.name,
      date: s.date.toISOString().slice(0, 10),
      proceedsCents: Number(s.proceedsCents),
      costBasisCents: Number(s.costBasisCents),
      gainCents: Number(s.gainCents),
      taxCents: Number(s.taxCents),
    })),
    dividends: dividends.map((e) => ({
      ticker: e.ticker,
      accountName: e.account.name,
      date: e.date.toISOString().slice(0, 10),
      grossCents: Number(e.amountCents),
      netCents: Number(netIncomeCents(e)),
    })),
    interest: interest.map((e) => ({
      accountName: e.account.name,
      date: e.date.toISOString().slice(0, 10),
      grossCents: Number(e.amountCents),
      netCents: Number(netIncomeCents(e)),
    })),
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-x-3 gap-y-2">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--foreground)]">{t("title")}</h1>
          <p className="text-sm text-[var(--muted)] mt-1">{t("subtitle")}</p>
        </div>
        {hasData && <ExportTaxReportButton data={exportData} />}
      </div>

      <div className="flex items-center justify-center gap-4">
        <Link
          href={`/tax-report?year=${year - 1}`}
          className="flex items-center justify-center min-h-[44px] min-w-[44px] rounded-lg text-[var(--muted)] hover:text-[var(--foreground)] hover:bg-[var(--surface-elevated)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
          aria-label={tc("previous")}
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </Link>
        <span className="text-lg font-semibold tabular-nums text-[var(--foreground)] w-16 text-center">{year}</span>
        <Link
          href={`/tax-report?year=${year + 1}`}
          className="flex items-center justify-center min-h-[44px] min-w-[44px] rounded-lg text-[var(--muted)] hover:text-[var(--foreground)] hover:bg-[var(--surface-elevated)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
          aria-label={tc("next")}
        >
          <ChevronRight size={18} aria-hidden="true" />
        </Link>
      </div>

      {!hasData ? (
        <EmptyState icon={Receipt} title={t("emptyTitle")} description={t("emptyDescription")} />
      ) : (
        <>
          <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl p-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div>
                <p className="text-xs text-[var(--muted)] mb-1">{t("realizedGains")}</p>
                <p className={`text-lg font-semibold tabular-nums ${totalRealizedGainCents >= BigInt(0) ? "text-[var(--positive)]" : "text-[var(--negative)]"} amount`}>
                  {totalRealizedGainCents >= BigInt(0) ? "+" : ""}
                  {formatCurrency(totalRealizedGainCents, 0)}
                </p>
              </div>
              <div>
                <p className="text-xs text-[var(--muted)] mb-1">{t("estimatedTaxOnGains")}</p>
                <p className="text-lg font-semibold tabular-nums text-[var(--negative)] amount">-{formatCurrency(totalGainTaxCents, 0)}</p>
              </div>
              <div>
                <p className="text-xs text-[var(--muted)] mb-1">{t("dividendsNet")}</p>
                <p className="text-lg font-semibold tabular-nums text-[var(--positive)] amount">{formatCurrency(totalDividendsNetCents, 0)}</p>
              </div>
              <div>
                <p className="text-xs text-[var(--muted)] mb-1">{t("interestNet")}</p>
                <p className="text-lg font-semibold tabular-nums text-[var(--positive)] amount">{formatCurrency(totalInterestNetCents, 0)}</p>
              </div>
            </div>
            {taxYear && (taxYear.taxCents > BigInt(0) || taxYear.lossUsedCents > BigInt(0) || taxYear.cryptoExempt || taxYear.cryptoApproximate) && (
              <div className="mt-4 pt-4 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5 text-xs text-[var(--muted)]">
                  {taxYear.taxCents > BigInt(0) && taxYear.dueDate && (
                    <p>
                      {t("taxDueBy", {
                        date: new Intl.DateTimeFormat(intlLocale, { month: "long", year: "numeric", timeZone: "UTC" }).format(taxYear.dueDate),
                      })}
                    </p>
                  )}
                  {taxYear.lossUsedCents > BigInt(0) && (
                    <p className="amount">{t("lossUsed")} -{formatCurrency(taxYear.lossUsedCents, 0)}</p>
                  )}
                  {taxYear.cryptoExempt && <p>{t("cryptoExempt")}</p>}
                  {taxYear.cryptoApproximate && !taxYear.cryptoExempt && <p>{t("cryptoApproximate")}</p>}
                  {taxYear.hasUnratedGain && <p className="text-[var(--negative)]">{t("unratedGain")}</p>}
                </div>
                {taxYear.taxCents > BigInt(0) && (
                  <TaxYearPaidButton year={year} paid={taxYear.settled} pastDue={!!taxYear.dueDate && now > taxYear.dueDate} />
                )}
              </div>
            )}
            <p className="text-xs text-[var(--muted)] mt-4 flex items-center gap-1">
              {t("disclaimerShort")}
              <InfoTooltip>{t("disclaimer")}</InfoTooltip>
            </p>
          </div>

          {salesWithGain.length > 0 && (
            <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-[var(--border)]">
                <h2 className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider">{t("realizedGains")}</h2>
              </div>
              <ScrollRegion label={t("realizedGains")}>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[var(--border)]">
                      {[t("colDate"), t("colTicker"), t("colAccount"), t("colProceeds"), t("colCostBasis"), t("colGain"), t("colTax")].map((h) => (
                        <th key={h} className="px-4 py-3 text-left text-xs font-medium text-[var(--muted)] uppercase tracking-wider whitespace-nowrap">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {salesWithGain.map((s) => (
                      <tr key={s.id} className="border-b border-[var(--border)] last:border-0">
                        <td className="px-4 py-3 text-[var(--muted)] tabular-nums whitespace-nowrap text-xs">
                          {new Intl.DateTimeFormat(intlLocale, { day: "numeric", month: "short", year: "numeric" }).format(s.date)}
                        </td>
                        <td className="px-4 py-3 text-[var(--foreground)] font-medium">
                          {s.name ?? s.ticker}
                          {s.estimated && <span className="ml-1.5 text-xs font-normal text-[var(--muted)]">({t("estimated")})</span>}
                        </td>
                        <td className="px-4 py-3 text-[var(--muted)]">{s.account.name}</td>
                        <td className="px-4 py-3 tabular-nums amount">{formatCurrency(s.proceedsCents)}</td>
                        <td className="px-4 py-3 tabular-nums amount">{formatCurrency(s.costBasisCents)}</td>
                        <td className={`px-4 py-3 tabular-nums font-medium ${s.gainCents >= BigInt(0) ? "text-[var(--positive)]" : "text-[var(--negative)]"} amount`}>
                          {s.gainCents >= BigInt(0) ? "+" : ""}
                          {formatCurrency(s.gainCents)}
                        </td>
                        <td className="px-4 py-3 tabular-nums text-[var(--negative)] amount">-{formatCurrency(s.taxCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollRegion>
            </div>
          )}

          {dividends.length > 0 && (
            <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-[var(--border)]">
                <h2 className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider">{t("dividendIncome")}</h2>
              </div>
              <div className="divide-y divide-[var(--border)]">
                {dividends.map((e) => (
                  <div key={e.id} className="flex flex-wrap items-center justify-between gap-3 px-6 py-3">
                    <div className="min-w-0">
                      <p className="text-sm text-[var(--foreground)]">{e.ticker ?? e.account.name}</p>
                      <p className="text-xs text-[var(--muted)]">
                        {e.account.name} · {new Intl.DateTimeFormat(intlLocale, { day: "numeric", month: "short" }).format(e.date)}
                      </p>
                    </div>
                    <p className="text-sm tabular-nums font-medium text-[var(--positive)] amount">{formatCurrency(netIncomeCents(e))}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {interest.length > 0 && (
            <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-[var(--border)]">
                <h2 className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider">{t("interestIncome")}</h2>
              </div>
              <div className="divide-y divide-[var(--border)]">
                {interest.map((e) => (
                  <div key={e.id} className="flex flex-wrap items-center justify-between gap-3 px-6 py-3">
                    <div className="min-w-0">
                      <p className="text-sm text-[var(--foreground)]">{e.account.name}</p>
                      <p className="text-xs text-[var(--muted)]">
                        {new Intl.DateTimeFormat(intlLocale, { day: "numeric", month: "short" }).format(e.date)}
                      </p>
                    </div>
                    <p className="text-sm tabular-nums font-medium text-[var(--positive)] amount">{formatCurrency(netIncomeCents(e))}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
