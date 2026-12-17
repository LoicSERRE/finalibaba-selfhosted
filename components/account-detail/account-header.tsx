import { Users } from "lucide-react";
import { formatCurrency, formatMoney } from "@/lib/utils/format";
import { InstitutionLogo } from "@/components/shared/institution-logo";
import { getInstitutionLogoUrl } from "@/lib/domain/institutions";
import { UpdateRealEstateDialog } from "@/components/accounts/update-real-estate-dialog";
import { UpdateAutomobileDialog } from "@/components/accounts/update-automobile-dialog";
import { RenameAccountDialog } from "@/components/accounts/rename-account-dialog";
import { CoOwnersDialog } from "@/components/account-detail/co-owners-dialog";
import { DeleteAccountButton } from "@/components/accounts/delete-account-button";
import { StopSyncingAccountButton } from "@/components/accounts/stop-syncing-account-button";
import type { getTranslations } from "next-intl/server";

type T = Awaited<ReturnType<typeof getTranslations>>;

export function AccountHeader({
  td,
  ta,
  account,
  subtypeLabel,
  ownerLabel,
  coOwners,
  isFiat,
  isInvestment,
  isRealEstate,
  isAutomobile,
  isLoan,
  isSynced,
  currentValue,
  latestDelta,
  native = null,
  hasCostBasis,
  taxRate,
  netAfterTax,
  value,
  liability,
  canPickType = false,
  canPickManualType = false,
  stopSyncingHref = null,
  readOnly = false,
}: Readonly<{
  td: T;
  ta: T;
  account: {
    id: string;
    name: string;
    type: string;
    institution: { name: string; logoUrl: string | null } | null;
    insuranceMonthlyCents: bigint | null;
    annualDepreciationPct?: number | null;
  };
  subtypeLabel: string;
  /** Whose account this is, when that is NOT the person looking at it - a
   *  co-owned account otherwise appears in their portfolio with nothing
   *  saying who it belongs to, which on a family instance leaves you
   *  guessing. Null for your own accounts, where it would be noise. */
  ownerLabel?: string | null;
  /** Present only for the account's DIRECT owner - a co-owner cannot manage
   *  further co-owners (assertAccountOwner). Undefined hides the control
   *  entirely rather than rendering a button that would only ever error. */
  coOwners?: { userId: string; username: string | null; displayName: string | null; pending: boolean }[];
  isFiat: boolean;
  isInvestment: boolean;
  isRealEstate: boolean;
  isAutomobile: boolean;
  isLoan: boolean;
  isSynced: boolean;
  currentValue: bigint;
  latestDelta: bigint | null;
  /** An account kept in another currency (v2.18): its own figures, shown
   *  first, with the EUR value that counts towards net worth beside them. */
  native?: { currency: string; balance: bigint; delta: bigint | null } | null;
  hasCostBasis: boolean;
  taxRate: number | null;
  netAfterTax: bigint;
  value: bigint;
  liability: bigint;
  /** An account a Woob bank syncs (v2.22): its type can be corrected. */
  canPickType?: boolean;
  /** A manual balance account (v2.24): its type can switch between the four balance kinds. */
  canPickManualType?: boolean;
  /** Where to go after "stop syncing" - set only for the owner of the
   *  institution behind a Woob-synced account, the one person who decides
   *  what its sync imports. */
  stopSyncingHref?: string | null;
  /** True when a granted (read-only) portfolio is on screen - drops every
   *  rename/update/delete affordance. Not the access control (each of those
   *  Server Actions guards ownership itself), just no dead buttons. */
  readOnly?: boolean;
}>) {
  const delta = native ? native.delta : latestDelta;
  return (
    <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl p-4 sm:p-6">
      {/* flex-wrap + min-w-0: on a 360px phone a long account name, its two
          header buttons and the shrink-0 balance did not fit on one line, and
          <main> scrolled sideways by 11px (scripts/ui-audit, main-scroll
          check). The name now wraps, and the balance drops under it when it
          has to. */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 mb-1">
            {account.institution && (
              <InstitutionLogo
                name={account.institution.name}
                logoUrl={account.institution.logoUrl ?? getInstitutionLogoUrl(account.institution.name)}
                size={28}
              />
            )}
            <p className="text-xs text-[var(--muted)]">
              {account.institution?.name && `${account.institution.name} · `}{ta(account.type as Parameters<typeof ta>[0])}{subtypeLabel}
            </p>
            {ownerLabel && (
              <span
                className="inline-flex items-center gap-1 text-xs text-[var(--muted)] bg-[var(--surface-elevated)] border border-[var(--border)] rounded-full px-2 py-0.5"
                title={td("ownedByHint", { name: ownerLabel })}
              >
                <Users size={11} aria-hidden="true" />
                {td("ownedBy", { name: ownerLabel })}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 min-w-0">
            <h1 className="text-2xl font-semibold text-[var(--foreground)] break-words min-w-0">{account.name}</h1>
            {!readOnly && (
              <RenameAccountDialog
                id={account.id}
                name={account.name}
                type={canPickType || canPickManualType ? account.type : undefined}
                typeChoice={canPickManualType ? "manual" : "synced"}
              />
            )}
            {/* Account-level actions belong together, at the top. Co-ownership
                used to live in a card below the transactions table - up to 200
                rows down the page - where it was both a scroll away and easy
                to never discover. */}
            {coOwners && <CoOwnersDialog accountId={account.id} coOwners={coOwners} />}
          </div>
          {isFiat && delta !== null && delta !== BigInt(0) && (
            <p
              className={`amount text-sm tabular-nums mt-2 ${
                delta > BigInt(0) ? "text-[var(--positive)]" : "text-[var(--negative)]"
              }`}
            >
              {td("syncChanged", {
                delta: `${delta > BigInt(0) ? "+" : ""}${native ? formatMoney(delta, native.currency) : formatCurrency(delta)}`,
              })}
            </p>
          )}
        </div>
        <div className="text-right shrink-0">
          <p className={`text-2xl sm:text-3xl font-semibold tabular-nums ${isLoan ? "text-[var(--negative)]" : "text-[var(--accent)]"} amount`}>
            {native ? formatMoney(native.balance, native.currency, 0) : formatCurrency(currentValue, 0)}
          </p>
          {native && (
            <p className="text-xs text-[var(--muted)] mt-1 tabular-nums amount">
              {td("inBaseCurrency", { amount: formatCurrency(currentValue, 0) })}
            </p>
          )}
          {isInvestment && hasCostBasis && taxRate !== null && (
            <p className="text-xs text-[var(--muted)] mt-1 amount">
              {td("afterTax", { amount: formatCurrency(netAfterTax, 0) })}
            </p>
          )}
          {!readOnly && isFiat && !isSynced && (
            <div className="mt-3 flex justify-end">
              <DeleteAccountButton
                id={account.id}
                name={account.name}
                backHref="/accounts?tab=liquidites"
              />
            </div>
          )}
          {!readOnly && isInvestment && !isSynced && (
            <div className="mt-3 flex justify-end">
              <DeleteAccountButton
                id={account.id}
                name={account.name}
                backHref="/accounts?tab=investissements"
              />
            </div>
          )}
          {!readOnly && isRealEstate && (
            <div className="flex items-center gap-2 mt-3 justify-end">
              <UpdateRealEstateDialog
                id={account.id}
                name={account.name}
                valueCents={value}
                liabilityCents={liability}
              />
              {!isSynced && (
                <DeleteAccountButton
                  id={account.id}
                  name={account.name}
                  backHref="/accounts?tab=immobilier"
                />
              )}
            </div>
          )}
          {!readOnly && isAutomobile && (
            <div className="flex items-center gap-2 mt-3 justify-end">
              <UpdateAutomobileDialog
                id={account.id}
                name={account.name}
                valueCents={value}
                liabilityCents={liability}
                insuranceMonthlyCents={account.insuranceMonthlyCents ?? BigInt(0)}
                annualDepreciationPct={account.annualDepreciationPct ?? null}
              />
              {!isSynced && (
                <DeleteAccountButton
                  id={account.id}
                  name={account.name}
                  backHref="/accounts?tab=automobiles"
                />
              )}
            </div>
          )}
          {!readOnly && stopSyncingHref && (
            <div className="mt-3 flex justify-end">
              <StopSyncingAccountButton id={account.id} name={account.name} backHref={stopSyncingHref} />
            </div>
          )}
          {!readOnly && isLoan && !isSynced && (
            <div className="flex items-center gap-2 mt-3 justify-end">
              <DeleteAccountButton
                id={account.id}
                name={account.name}
                backHref="/accounts?tab=credits"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
