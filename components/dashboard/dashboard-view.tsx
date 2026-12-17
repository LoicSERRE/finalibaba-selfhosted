import { COMPANY_ENTRY_TYPE } from "@/lib/domain/company";
import Link from "next/link";
import type { getTranslations } from "next-intl/server";
import { formatCurrency } from "@/lib/utils/format";
import { NetWorthChart } from "@/components/shared/net-worth-chart";
import { AssetAllocationChart, type AllocationSlice } from "@/components/shared/asset-allocation-chart";
import { AllocationHistoryChart } from "@/components/shared/allocation-history-chart";
import { InstitutionLogo } from "@/components/shared/institution-logo";
import { InfoTooltip } from "@/components/ui/info-tooltip";
import { DiscretionToggleServer } from "@/components/layout/discretion-toggle-server";
import { PaletteButton } from "@/components/layout/palette-button";
import type {
  DashboardDelta,
  DashboardHistoryPoint,
  DashboardAllocationHistoryPoint,
  DashboardInstitutionGroup,
} from "@/lib/domain/dashboard";

type T = Awaited<ReturnType<typeof getTranslations>>;

/**
 * Pure presentational rendering shared by app/page.tsx (the real dashboard)
 * and app/shared/[token]/page.tsx (the read-only share link view) - both
 * compute the exact same lib/domain/dashboard.ts output, just from different
 * routes. `interactive=false` drops the only clickable element (the
 * per-account Link into /accounts/[id], a page the share-link route must
 * never lead to) in favor of a plain row.
 */
// A company share links to the company's page, every other row to its account.
function entryHref(entry: { id: string; type: string }): string {
  return entry.type === COMPANY_ENTRY_TYPE ? `/companies/${entry.id}` : `/accounts/${entry.id}`;
}

/** What the liabilities are made of, in the order of `amounts`; a zero line is left out. */
const PASSIF_LINES = ["dashboard.debts", "dashboard.latentTax", "dashboard.taxDue"];

interface PassifBreakdownProps {
  t: T;
  amounts: readonly bigint[];
}

function PassifBreakdown({ t, amounts }: Readonly<PassifBreakdownProps>) {
  const shown = PASSIF_LINES.map((key, i) => ({ key, cents: amounts[i] })).filter((line) => line.cents > BigInt(0));
  return (
    <div className="mt-0.5 space-y-0.5">
      {shown.map((line) => (
        <p key={line.key} className="text-xs text-[var(--muted)] amount">{t(line.key)} {formatCurrency(line.cents, 0)}</p>
      ))}
    </div>
  );
}

export function DashboardView({
  t,
  netWorth,
  grossAssets,
  totalPassif,
  totalLiabilities,
  totalLatentTax,
  unsettledTaxDue,
  delta30,
  hasData,
  history,
  allocationSlices,
  allocationHistory,
  institutions,
  interactive = true,
  upcoming = null,
  empty,
}: Readonly<{
  t: T;
  netWorth: bigint;
  grossAssets: bigint;
  totalPassif: bigint;
  totalLiabilities: bigint;
  totalLatentTax: bigint;
  /** Tax owed on realised gains, not settled yet (part of totalPassif). */
  unsettledTaxDue: bigint;
  delta30: DashboardDelta | null;
  hasData: boolean;
  history: DashboardHistoryPoint[];
  allocationSlices: AllocationSlice[];
  allocationHistory: DashboardAllocationHistoryPoint[];
  institutions: DashboardInstitutionGroup[];
  interactive?: boolean;
  /**
   * The month ahead (v2.16), already rendered: the dashboard passes an
   * UpcomingCard, a share link nothing. A slot rather than data keeps this
   * component - at lizard's CCN limit - free of another branch.
   */
  upcoming?: React.ReactNode;
  /**
   * What to show with no account at all: the dashboard passes the first-run
   * checklist (v2.17), a share link the plain empty state.
   */
  empty: React.ReactNode;
}>) {
  return (
    <div className="max-w-4xl mx-auto space-y-8">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--foreground)]">{t("dashboard.title")}</h1>
          <p className="text-sm text-[var(--muted)] mt-1">{t("dashboard.subtitle")}</p>
        </div>
        {/* Phones have no sidebar and no room left in the bottom nav, so the
            discretion toggle sits here; the desktop sidebar carries its own. */}
        <div className="md:hidden flex -mt-1 -mr-2 shrink-0">
          {interactive && <PaletteButton variant="icon" />}
          <DiscretionToggleServer variant="icon" />
        </div>
      </div>

      {/* Hero KPI */}
      <div className="bg-[var(--surface)] border border-[var(--border)] rounded-2xl p-6 sm:p-8">
        <p className="text-xs text-[var(--muted)] uppercase tracking-wider mb-3">{t("dashboard.netWorth")}</p>
        <p className="text-4xl sm:text-5xl font-bold tabular-nums text-[var(--accent)] break-words leading-none amount">
          {formatCurrency(netWorth, 0)}
        </p>
        {delta30 && (
          <div className="mt-3 flex items-center gap-2">
            {/* Three states, not two. `>= 0` painted an unchanged net worth
                green with a rising triangle - "▲ 0 € (+0.0%)" - which reads as
                good news about nothing having happened. Zero is not a gain, so
                it gets the muted treatment and a flat marker. */}
            <span
              className={`amount inline-flex items-center gap-1 text-sm font-medium tabular-nums ${
                delta30.amount === 0
                  ? "text-[var(--muted)]"
                  : delta30.amount > 0
                    ? "text-[var(--positive)]"
                    : "text-[var(--negative)]"
              }`}
            >
              {delta30.amount === 0 ? "—" : delta30.amount > 0 ? "▲" : "▼"}
              {formatCurrency(Math.abs(delta30.amount), 0)}
              {delta30.percent !== null && delta30.amount !== 0 && (
                <span className="font-normal">
                  ({delta30.percent > 0 ? "+" : ""}{delta30.percent.toFixed(1)}%)
                </span>
              )}
            </span>
            <span className="text-xs text-[var(--muted)]">{t("dashboard.last30d")}</span>
          </div>
        )}
        <div className="mt-5 pt-5 border-t border-[var(--border)] grid grid-cols-2 gap-4">
          <div>
            <p className="text-xs text-[var(--muted)] uppercase tracking-wider mb-1">{t("dashboard.gross")}</p>
            <p className="text-lg font-semibold tabular-nums text-[var(--foreground)] amount">
              {formatCurrency(grossAssets, 0)}
            </p>
          </div>
          <div>
            <p className="text-xs text-[var(--muted)] uppercase tracking-wider mb-1">{t("dashboard.liabilities")}</p>
            <p className="text-lg font-semibold tabular-nums text-[var(--negative)] amount">
              {formatCurrency(totalPassif, 0)}
            </p>
            {totalPassif > BigInt(0) && (
              <PassifBreakdown t={t} amounts={[totalLiabilities, totalLatentTax, unsettledTaxDue]} />
            )}
          </div>
        </div>
      </div>

      {upcoming}

      {/* Charts */}
      {hasData && (
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
          <div className="lg:col-span-3 bg-[var(--surface)] border border-[var(--border)] rounded-xl p-6">
            <h2 className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider mb-4">
              {t("dashboard.netWorthChart")}
            </h2>
            <NetWorthChart data={history} />
          </div>
          <div className="lg:col-span-2 bg-[var(--surface)] border border-[var(--border)] rounded-xl p-6">
            <h2 className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider mb-4 flex items-center gap-1">
              {t("dashboard.allocationChart")}
              <InfoTooltip>{t("dashboard.allocationHint")}</InfoTooltip>
            </h2>
            <AssetAllocationChart data={allocationSlices} />
          </div>
        </div>
      )}

      {hasData && (
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl p-6">
          <h2 className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider mb-4 flex items-center gap-1">
            {t("dashboard.allocationHistoryChart")}
            <InfoTooltip>{t("dashboard.allocationHint")}</InfoTooltip>
          </h2>
          <AllocationHistoryChart data={allocationHistory} />
        </div>
      )}

      {/* Accounts overview */}
      {hasData ? (
        <div className="space-y-3">
          <h2 className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider">
            {t("dashboard.myAccounts")}
          </h2>
          <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl divide-y divide-[var(--border)]">
            {institutions.map((inst) => (
              <div key={inst.name ?? "__personal__"} className="px-6 py-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2.5">
                    <InstitutionLogo name={inst.name ?? t("common.personal")} logoUrl={inst.logoUrl} size={28} />
                    <p className="text-sm font-semibold text-[var(--foreground)]">{inst.name ?? t("common.personal")}</p>
                  </div>
                  <p className="text-sm font-semibold tabular-nums text-[var(--foreground)] amount">
                    {formatCurrency(inst.total, 0)}
                  </p>
                </div>
                <div className="space-y-0.5">
                  {inst.accounts.map((account) =>
                    interactive ? (
                      <Link
                        key={account.id}
                        href={entryHref(account)}
                        className="flex items-center justify-between text-xs group min-h-[44px] -mx-2 px-2 rounded-lg hover:bg-[var(--surface-elevated)] active:bg-[var(--border)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)]"
                      >
                        <span className="text-[var(--muted)] group-hover:text-[var(--foreground)] transition-colors">
                          {account.name}
                        </span>
                        <span className="tabular-nums text-[var(--foreground)] amount">
                          {formatCurrency(account.value, 0)}
                        </span>
                      </Link>
                    ) : (
                      <div
                        key={account.id}
                        className="flex items-center justify-between text-xs min-h-[44px] -mx-2 px-2"
                      >
                        <span className="text-[var(--muted)]">{account.name}</span>
                        <span className="tabular-nums text-[var(--foreground)] amount">
                          {formatCurrency(account.value, 0)}
                        </span>
                      </div>
                    )
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        empty
      )}
    </div>
  );
}
