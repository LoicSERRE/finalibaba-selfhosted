export const dynamic = "force-dynamic";

import { prisma } from "@/lib/db/prisma";
import { viewedCategoryWhere } from "@/lib/domain/viewed-categories";
import { companyAccountAccess, getViewContext, isAuthEnabled } from "@/lib/auth-context";
import { listTags } from "@/lib/services/transaction-tags";
import { localeToIntl } from "@/lib/utils/format";
import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Upload } from "lucide-react";
import { EmptyState } from "@/components/shared/empty-state";
import { InterestRateForm } from "@/components/account-detail/interest-rate-form";
import { ImportBalanceHistoryDialog } from "@/components/account-detail/import-balance-history-dialog";
import { ImportTransactionsDialog } from "@/components/account-detail/import-transactions-dialog";
import { ManualEntryDialog } from "@/components/account-detail/manual-entry-dialog";
import { getTranslations, getLocale } from "next-intl/server";
import { computeAccountDetail } from "@/lib/domain/account-detail";
import { AccountHeader } from "@/components/account-detail/account-header";
import { BalanceChartSection } from "@/components/account-detail/balance-chart-section";
import { HoldingsTable } from "@/components/account-detail/holdings-table";
import { RebalancingSection } from "@/components/account-detail/rebalancing-section";
import { FiscalSummarySection } from "@/components/account-detail/fiscal-summary-section";
import { PeaCeilingSection } from "@/components/account-detail/pea-ceiling-section";
import { loadPeaDeposits } from "@/lib/services/pea-deposits";
import { baseCurrency } from "@/lib/utils/base-currency";
import { InvestmentFormsSection } from "@/components/account-detail/investment-forms-section";
import { RealEstateSection } from "@/components/account-detail/real-estate-section";
import { AutomobileSection } from "@/components/account-detail/automobile-section";
import { LoanSection } from "@/components/account-detail/loan-section";
import { TransactionsTable } from "@/components/account-detail/transactions-table";
import { BalanceHistoryTable } from "@/components/account-detail/balance-history-table";
import { hasLoanParams, isBankReportedLoan } from "@/lib/domain/loan";
import { canPickSyncedType } from "@/lib/domain/synced-account-type";
import { loanTermsValues } from "@/lib/domain/loan-terms";
import { EditLoanTermsDialog } from "@/components/accounts/edit-loan-terms-dialog";
import { LoanScheduleSection } from "@/components/account-detail/loan-schedule-section";
import { PrepaymentSimulator } from "@/components/account-detail/prepayment-simulator";
import { amortizationSchedule } from "@/lib/domain/loan-schedule";

/**
 * The view context, widened to a company's account opened from the company
 * page while the person's own portfolio is the scope: its manager may edit
 * it, an associate who accepted their link may read it
 * (companyAccountAccess). Anyone else keeps their own scope, which does not
 * hold the account, and gets notFound().
 */
async function accountScope(id: string) {
  const ctx = await getViewContext();
  if (ctx.accountIds.includes(id)) return ctx;
  const access = await companyAccountAccess(ctx.viewer.id, id).catch(() => null);
  if (!access) return ctx;
  return { ...ctx, accountIds: [id], ownerId: access.managerUserId, readOnly: access.role !== "manager" };
}

export default async function AccountDetailPage({
  params,
}: Readonly<{
  params: Promise<{ id: string }>;
}>) {
  const { id } = await params;

  const [td, ta, t, locale] = await Promise.all([
    getTranslations("accountDetail"),
    getTranslations("accountTypes"),
    getTranslations("accounts"),
    getLocale(),
  ]);
  const intlLocale = localeToIntl(locale);

  // findFirst with an id-set filter, not findUnique by id: this page used to
  // render ANY account id handed to it. Resolving through the viewer's own
  // visible set means someone else's account 404s exactly like a nonexistent
  // one, leaking nothing about whether it exists.
  const { viewer, ownerId, accountIds, readOnly } = await accountScope(id);

  const [account, categories] = await Promise.all([
    prisma.account.findFirst({
      where: { id, AND: { id: { in: accountIds } } },
      include: {
        // userId is read server-side only (stopSyncingHref ownership check),
        // never passed to a client component - no credential column is selected.
        institution: { select: { id: true, name: true, logoUrl: true, userId: true } },
        history: { orderBy: [{ recordedAt: "desc" }, { id: "desc" }], take: 120 },
        holdings: { orderBy: { ticker: "asc" } },
        interestRateHistory: { orderBy: { until: "asc" } },
        transactions: {
          orderBy: { date: "desc" },
          take: 200,
          include: { incomeEvent: { select: { id: true } }, splits: { select: { categoryId: true, amountCents: true } } },
        },
      },
    }),
    prisma.category.findMany({ where: viewedCategoryWhere({ ownerId, accountIds, readOnly }), orderBy: { name: "asc" }, select: { id: true, name: true, color: true } }),
  ]);

  if (!account) notFound();

  // Only for the interest-rate hint, and only for an interest-bearing account
  // - the country decides whether a "regulated rates change" warning applies
  // at all. Scoped to ownerId so a guest viewing a granted portfolio sees the
  // grantor's context, matching every other read on this page.
  const isInterestBearing = account.type === "SAVINGS" || account.type === "CHECKING";
  const userSettings = isInterestBearing
    ? await prisma.userSettings.findUnique({ where: { userId: ownerId }, select: { country: true } })
    : null;

  // The ceiling is in euros: a pay-in in another base currency is not comparable to it.
  const peaDeposits = baseCurrency() === "EUR" ? await loadPeaDeposits(account.id) : null;

  const now = new Date();
  const result = computeAccountDetail({ account, intlLocale, now });
  // canImportCsv drives every CSV-import affordance on this page (the chart
  // section, the transactions table, the empty state). A granted portfolio is
  // read-only, so it's forced off here rather than at each of the three call
  // sites - assertManualAccountEligible would refuse a guest anyway, this just
  // stops the button existing.
  const canImportCsv = result.canImportCsv && !readOnly;

  // Co-ownership is only offered to the account's DIRECT owner (a co-owner
  // can't add further co-owners - see assertAccountOwner), and only with auth
  // on, since mono mode has nobody to share with. Fetched here rather than in
  // the Promise.all above because it depends on knowing the account exists.
  // Never on a company's account: it is shared through the company's cap
  // table, and addAccountCoOwner refuses it anyway.
  const isDirectOwner = isAuthEnabled() && !readOnly && account.userId === viewer.id && !account.companyId;
  // Whose account this is, when that is not the person looking. A co-owned
  // account appears in the co-owner's portfolio with nothing naming its owner,
  // so on a family instance you cannot tell whose it is - reported exactly
  // that way. Only fetched when it differs, and only with auth on, where the
  // question can arise at all.
  const ownerLabel =
    isAuthEnabled() && account.userId !== viewer.id
      ? await prisma.user
          .findUnique({ where: { id: account.userId }, select: { displayName: true, username: true } })
          .then((u) => u?.displayName ?? u?.username ?? null)
      : null;

  // undefined, not [], when the viewer is not the direct owner: the header
  // uses that to hide the control entirely rather than render a button whose
  // only outcome would be an authorization error.
  const coOwners = isDirectOwner
    ? (
        await prisma.accountCoOwner.findMany({
          where: { accountId: account.id },
          select: { userId: true, acceptedAt: true, user: { select: { username: true, displayName: true } } },
          orderBy: { createdAt: "asc" },
        })
      ).map((c) => ({
        userId: c.userId,
        username: c.user.username,
        displayName: c.user.displayName,
        pending: c.acceptedAt === null,
      }))
    : undefined;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Back nav */}
      <Link
        href={`/accounts?tab=${result.backTab}`}
        className="inline-flex items-center gap-1.5 text-sm text-[var(--muted)] hover:text-[var(--foreground)] transition-colors py-2 min-h-[44px] rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)]"
      >
        <ArrowLeft size={14} />
        {td("backToAccounts")}
      </Link>

      <AccountHeader
        readOnly={readOnly}
        td={td}
        ta={ta}
        account={account}
        subtypeLabel={result.subtypeLabel}
        ownerLabel={ownerLabel}
        coOwners={coOwners}
        isFiat={result.isFiat}
        isInvestment={result.isInvestment}
        isRealEstate={result.isRealEstate}
        isAutomobile={result.isAutomobile}
        isLoan={result.isLoan}
        isSynced={result.isSynced}
        currentValue={result.currentValue}
        latestDelta={result.latestDelta}
        native={
          result.currentNative === null
            ? null
            : { currency: result.currency, balance: result.currentNative, delta: result.latestDeltaNative }
        }
        hasCostBasis={result.hasCostBasis}
        taxRate={result.taxRate}
        netAfterTax={result.netAfterTax}
        value={result.value}
        liability={result.liability}
        canPickType={canPickSyncedType(account.syncId)}
        canPickManualType={result.canImportCsv}
        stopSyncingHref={
          canPickSyncedType(account.syncId) && account.institution?.userId === viewer.id
            ? `/accounts?tab=${result.backTab}`
            : null
        }
      />

      {/* Only interest-bearing types: a real-estate or loan account has no
          rate to set, and offering one would invite a meaningless number. */}
      {result.isFiat && isInterestBearing && (
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl overflow-hidden">
          <InterestRateForm
            accountId={account.id}
            interestRatePct={account.interestRatePct}
            rateHistory={account.interestRateHistory}
            country={userSettings?.country ?? null}
            readOnly={readOnly}
          />
        </div>
      )}

      {(result.isFiat || result.isInvestment) && (
        <BalanceChartSection
          td={td}
          accountId={account.id}
          chartData={result.chartData}
          canImportCsv={canImportCsv}
          existingBalanceDates={result.existingBalanceDates}
          isInvestment={result.isInvestment}
        />
      )}

      {result.isInvestment && (
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl overflow-hidden">
          <HoldingsTable
            readOnly={readOnly}
            td={td}
            t={t}
            accountId={account.id}
            accountName={account.name}
            holdingsWithTax={result.holdingsWithTax}
            isSynced={result.isSynced}
            staleSince={account.holdingsStaleSince}
            reportedAt={account.holdingsReportedAt}
            intlLocale={intlLocale}
          />

          <RebalancingSection td={td} rebalancingRows={result.rebalancingRows} />

          <FiscalSummarySection
            td={td}
            hasCostBasis={result.hasCostBasis}
            taxRate={result.taxRate}
            totalCostBasis={result.totalCostBasis}
            totalGain={result.totalGain}
            totalGainPct={result.totalGainPct}
            totalTax={result.totalTax}
            netAfterTax={result.netAfterTax}
            holdingsCount={account.holdings.length}
          />

          {peaDeposits && <PeaCeilingSection td={td} deposits={peaDeposits} intlLocale={intlLocale} />}

          {/* Keyed on the fields its own <input defaultValue.../defaultChecked>
              elements seed from - uncontrolled inputs only apply that value
              at DOM-node creation, never on a later reconciliation of the
              SAME node, which is exactly what a router.refresh() with no key
              change produces (this page IS subject to that: the SSE
              real-time mechanism calls it on this exact route whenever
              another open tab/device changes something). Without this key,
              editing these fields from elsewhere while this page is open
              would leave the form showing pre-edit values, and saving from
              here would silently revert the newer ones. */}
          <InvestmentFormsSection
            key={`${account.taxTreatment}-${account.taxRatePct}-${account.dividendsAlreadyNet}-${account.peaKeptPastFiveYears}`}
            readOnly={readOnly}
            td={td}
            accountId={account.id}
            investmentStartDate={account.investmentStartDate}
            taxTreatment={account.taxTreatment}
            taxRatePct={account.taxRatePct}
            dividendsAlreadyNet={account.dividendsAlreadyNet}
            pea={account.investmentSubtype === "PEA" ? { keptPastFiveYears: account.peaKeptPastFiveYears, intlLocale, now } : null}
          />
        </div>
      )}

      {result.isRealEstate && (
        <RealEstateSection
          t={t}
          value={result.value}
          liability={result.liability}
          equity={result.equity}
          ltv={result.ltv}
        />
      )}

      {result.isAutomobile && (
        <AutomobileSection
          t={t}
          value={result.value}
          liability={result.liability}
          equity={result.equity}
          ltv={result.ltv}
          purchasePrice={result.purchasePrice}
        />
      )}

      {/* The contract's terms, editable (v2.19.2): what a bank never sends,
          or a manual loan's figures to correct. */}
      {result.isLoan && !readOnly && (
        <div className="flex justify-end">
          <EditLoanTermsDialog accountId={account.id} values={loanTermsValues(account)} bankReported={isBankReportedLoan(account)} />
        </div>
      )}

      {result.isLoan && result.loanStats && hasLoanParams(account) && (
        <LoanSection
          td={td}
          intlLocale={intlLocale}
          loanStats={result.loanStats}
          loanAmountCents={account.loanAmountCents}
          loanTaeg={account.loanTaeg}
          loanDurationMonths={account.loanDurationMonths}
          loanDeferralMonths={account.loanDeferralMonths}
          loanStartDate={account.loanStartDate}
          insuranceMonthlyCents={account.insuranceMonthlyCents}
        />
      )}

      {/* v2.20: the schedule and an early-repayment simulation, from the terms. */}
      {result.isLoan && hasLoanParams(account) && (
        <>
          <LoanScheduleSection
            rows={amortizationSchedule(
              { ...account, loanDeferralMonths: account.loanDeferralMonths ?? 0 },
              Number(account.insuranceMonthlyCents ?? BigInt(0))
            )}
            intlLocale={intlLocale}
            bankReported={isBankReportedLoan(account)}
            now={now}
          />
          <PrepaymentSimulator
            bankReported={isBankReportedLoan(account)}
            terms={{
              amountCents: Number(account.loanAmountCents),
              taeg: account.loanTaeg,
              durationMonths: account.loanDurationMonths,
              deferralMonths: account.loanDeferralMonths ?? 0,
              startDate: account.loanStartDate.toISOString(),
              insuranceCents: Number(account.insuranceMonthlyCents ?? BigInt(0)),
            }}
          />
        </>
      )}

      {result.isFiat && account.transactions.length > 0 && (
        <TransactionsTable
          readOnly={readOnly}
          td={td}
          intlLocale={intlLocale}
          accountId={account.id}
          currency={result.currency}
          accountType={account.type}
          transactions={account.transactions}
          categories={categories}
          canImportCsv={canImportCsv}
          existingFingerprints={result.existingFingerprints}
          tagSuggestions={readOnly ? [] : await listTags(accountIds)}
        />
      )}

      {result.isFiat && account.transactions.length === 0 && (
        <BalanceHistoryTable
          currency={result.currency}
          td={td}
          intlLocale={intlLocale}
          accountId={account.id}
          historyRows={result.historyRows}
          canImportCsv={canImportCsv}
          categories={categories}
          existingBalanceDates={result.existingBalanceDates}
          existingFingerprints={result.existingFingerprints}
        />
      )}

      {/* Empty state - manual fiat account with nothing recorded yet */}
      {canImportCsv && account.transactions.length === 0 && result.historyRows.length === 0 && (
        <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl">
          <EmptyState
            icon={Upload}
            title={td("importEmptyTitle")}
            description={td("importEmptyDescription")}
            action={
              <div className="flex items-center gap-2 flex-wrap justify-center">
                <ManualEntryDialog accountId={account.id} categories={categories} currency={result.currency} />
                <ImportBalanceHistoryDialog accountId={account.id} existingDates={result.existingBalanceDates} />
                <ImportTransactionsDialog accountId={account.id} existingFingerprints={result.existingFingerprints} />
              </div>
            }
          />
        </div>
      )}
    </div>
  );
}
