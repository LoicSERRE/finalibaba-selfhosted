"use server";

import { companyForNewAccount } from "@/lib/services/company-guards";
import { suggestedSavingsRate } from "@/lib/domain/tax-locale";
import { revalidateAccount } from "@/lib/actions/revalidate";
import { prisma } from "@/lib/db/prisma";
import { getViewer, assertAccountWritable, assertOwned } from "@/lib/auth-context";
import { assertId } from "@/lib/domain/action-input";
import { AccountType, TaxTreatment } from "@/app/generated/prisma/enums";
import { parseCents } from "@/lib/utils/format";
import { actionError, actionOk, type ActionResult } from "@/lib/domain/action-result";
import { balanceColumns, isBaseCurrency, parseAccountCurrency } from "@/lib/domain/currency";
import { rateToBaseOn } from "@/lib/services/exchange-rate";
import { setBalanceSigns } from "@/lib/services/loan-balances";
import { atNoonUtc } from "@/lib/domain/manual-entries";
import { canPickSyncedType, isManualBalanceType, isSyncedAccountType } from "@/lib/domain/synced-account-type";
import { assertManualAccountEligible } from "@/lib/actions/manual-account-guard";
import { woobNativeId } from "@/lib/domain/sync-ids";

const TAX_TREATMENTS = new Set(Object.values(TaxTreatment));

function parseTaxTreatment(formData: FormData): TaxTreatment {
  const raw = formData.get("taxTreatment") as string | null;
  return raw && TAX_TREATMENTS.has(raw as TaxTreatment) ? (raw as TaxTreatment) : "TAXABLE";
}

// Percent input (0-100) -> ratio (0-1), same convention as UserSettings.taxRateX.
function parseTaxRatePct(val: FormDataEntryValue | null): number | undefined {
  if (!val || (val as string).trim() === "") return undefined;
  const n = Number.parseFloat(val as string);
  return Number.isNaN(n) ? undefined : Math.min(1, Math.max(0, n / 100));
}

const MANUAL_VALUE_TYPES = ["REAL_ESTATE", "AUTOMOBILE"] as const;
type ManualType = (typeof MANUAL_VALUE_TYPES)[number];

function isManualType(type: string): type is ManualType {
  return MANUAL_VALUE_TYPES.includes(type as ManualType);
}

function revalidateAll(accountId?: string | null) {
  revalidateAccount(accountId);
}

function parseOptionalCents(val: FormDataEntryValue | null): bigint | undefined {
  if (!val || (val as string).trim() === "") return undefined;
  const cents = parseCents(val as string);
  return cents > BigInt(0) ? cents : undefined;
}

function parseOptionalFloat(val: FormDataEntryValue | null): number | undefined {
  if (!val || (val as string).trim() === "") return undefined;
  const n = Number.parseFloat(val as string);
  return Number.isNaN(n) ? undefined : n;
}

function parseOptionalInt(val: FormDataEntryValue | null): number | undefined {
  if (!val || (val as string).trim() === "") return undefined;
  const n = Number.parseInt(val as string, 10);
  return Number.isNaN(n) ? undefined : n;
}

// One Server Action handling every account type's own required/optional
// fields (fiat/investment/real estate/automobile/loan) - the branching is
// inherent to the generic "Add account" form covering all of them at once.
// eslint-disable-next-line sonarjs/cognitive-complexity
export async function createAccount(formData: FormData): Promise<ActionResult<void, "rate_unavailable">> {
  const name = (formData.get("name") as string).trim();
  const type = formData.get("type") as AccountType;
  const rawInstitutionId = (formData.get("institutionId") as string | null)?.trim();
  const institutionId = rawInstitutionId || undefined; // empty string → undefined (null in DB)

  const initialBalanceStr = formData.get("initialBalance") as string | null;
  const liabilityStr = formData.get("liability") as string | null;
  const investmentSubtype = (formData.get("investmentSubtype") as string | null) || null;
  const purchasePriceStr = formData.get("purchasePrice") as string | null;
  const taxTreatment = parseTaxTreatment(formData);
  const taxRatePct = parseTaxRatePct(formData.get("taxRatePct"));

  const balanceCents = initialBalanceStr ? parseCents(initialBalanceStr) : null;
  const liabilityCents = liabilityStr ? parseCents(liabilityStr) : null;
  const purchasePriceCents = purchasePriceStr ? parseCents(purchasePriceStr) : null;

  // LOAN-specific fields
  const insuranceMonthlyCents = parseOptionalCents(formData.get("insuranceMonthly"));
  const loanAmountCents = parseOptionalCents(formData.get("loanAmount"));
  const loanTaeg = parseOptionalFloat(formData.get("loanTaeg"));
  const loanDurationMonths = parseOptionalInt(formData.get("loanDurationMonths"));
  const loanDeferralMonths = parseOptionalInt(formData.get("loanDeferralMonths")) ?? 0;
  const loanStartDateStr = (formData.get("loanStartDate") as string | null)?.trim();
  const loanStartDate = loanStartDateStr ? new Date(loanStartDateStr) : undefined;

  const isLoan = type === "LOAN";
  const isInvestment = type === "INVESTMENT" || type === "CRYPTO";
  const isFiat = !isInvestment && !isManualType(type) && !isLoan;

  // The initial balance is in the account's own currency. Its rate comes
  // first, before anything is written: no rate, no account - never a
  // half-created one, never a guessed conversion.
  const currency = parseAccountCurrency(formData.get("currency"), type);
  const rate = isBaseCurrency(currency) || balanceCents === null ? 1 : await rateToBaseOn(currency);
  if (rate === null) return actionError("rate_unavailable");
  const isInterestBearing = type === "SAVINGS" || type === "CHECKING";

  let initialLiabilityCents: bigint | undefined;
  if (isManualType(type)) {
    initialLiabilityCents = liabilityCents ?? undefined;
  } else if (isLoan) {
    initialLiabilityCents = loanAmountCents; // initial capital = liability for loan accounts
  }

  const viewer = await getViewer();

  // The institution must be the viewer's own: without this a member could
  // attach their account to another user's institution by passing its id (the
  // picker only offers their own). assertOwned also narrows the id to a string.
  if (institutionId) await assertOwned("institution", institutionId, viewer.id);
  // Under a company's bank connection, or asked for by its manager: a company
  // account. Checked server-side - see companyForNewAccount.
  const companyId = await companyForNewAccount(viewer.id, institutionId, formData.get("companyId"));

  // An explicit rate wins; otherwise the country preset gets one chance to
  // suggest one from the name, and whatever it returns is STORED rather than
  // re-derived on every render. That difference is the point: France is the
  // only country whose savings rates are set nationally and therefore
  // knowable, and the old code applied its product names everywhere, so a
  // "Livret A" in Lisbon got 1.5% while a real Portuguese account got nothing.
  let interestRatePct: number | null = null;
  if (isInterestBearing) {
    const explicit = parseTaxRatePct(formData.get("interestRatePct"));
    if (explicit !== undefined) {
      interestRatePct = explicit;
    } else {
      const settings = await prisma.userSettings.findUnique({
        where: { userId: viewer.id },
        select: { country: true },
      });
      interestRatePct = suggestedSavingsRate(settings?.country, name);
    }
  }

  const account = await prisma.account.create({
    data: {
      userId: viewer.id,
      name,
      type,
      currency,
      institutionId,
      companyId,
      manualValueCents: isManualType(type) ? (balanceCents ?? undefined) : undefined,
      liabilityCents: initialLiabilityCents,
      purchasePriceCents: type === "AUTOMOBILE" ? (purchasePriceCents ?? undefined) : undefined,
      insuranceMonthlyCents: (type === "AUTOMOBILE" || isLoan) ? insuranceMonthlyCents : undefined,
      investmentSubtype: type === "INVESTMENT" ? investmentSubtype : undefined,
      taxTreatment: isInvestment ? taxTreatment : undefined,
      taxRatePct: isInvestment && taxTreatment === "TAXABLE" ? (taxRatePct ?? null) : null,
      interestRatePct,
      loanAmountCents: isLoan ? loanAmountCents : undefined,
      loanTaeg: isLoan ? loanTaeg : undefined,
      loanDurationMonths: isLoan ? loanDurationMonths : undefined,
      loanDeferralMonths: isLoan ? loanDeferralMonths : undefined,
      loanStartDate: isLoan ? loanStartDate : undefined,
    },
  });

  // Record the initial balance snapshot - for a fiat account, and for a
  // property or a vehicle (its value) too.
  //
  // The value one matters as much: a history counts an account only from its
  // first balance row, and a property used to get its first one only when its
  // value was next edited. Until then it was missing from every chart while
  // its loan, which gets a row at creation (below), was already subtracted -
  // a building bought with a mortgage, typically a company's (SCI), drew the
  // curve below zero until someone retyped the building's value.
  //
  // `balanceCents !== null` rather than a truthiness check plus a > 0 floor:
  // both 0 and a negative balance are real states a fiat account can start in
  // (an emptied account, an overdraft - see ACCOUNT_OVERDRAFT). The old
  // condition silently dropped the snapshot for either, leaving the account
  // with no history at all and its balance reading as unknown everywhere.
  //
  // At noon UTC, like every manual write: stamped with the creation instant,
  // an account created in the afternoon had its only balance AFTER a spend
  // typed for the same day (manual entries land at noon), and that spend was
  // refused as having no balance before it.
  if (balanceCents !== null && (isFiat || isManualType(type))) {
    await prisma.historicalBalance.create({
      data: {
        accountId: account.id,
        recordedAt: atNoonUtc(new Date().toISOString().slice(0, 10)),
        ...balanceColumns(currency, balanceCents, rate),
      },
    });
  }

  // For loans: seed a zero balance snapshot so the account appears in the history tracker
  // (liabilityCents is subtracted from net worth charts separately).
  if (isLoan) {
    await prisma.historicalBalance.create({
      data: { accountId: account.id, balanceCents: BigInt(0) },
    });
  }

  revalidateAll();
  return actionOk();
}

export async function deleteAccount(id: string) {
  const accountId = assertId(id);
  const viewer = await getViewer();
  // The OWNER only, not a co-owner: assertAccountWritable also accepts a
  // co-owner, which is right for edits but not for permanently deleting the
  // account and its whole history (no undo). deleteMany scoped to the owner so
  // a co-owner's call matches zero rows and silently no-ops rather than
  // destroying someone else's data.
  const { count } = await prisma.account.deleteMany({ where: { id: accountId, userId: viewer.id } });
  if (count === 0) throw new Error("Not found.");
  revalidateAll();
}

// Works for every account type - name has always been a plain, editable
// column, there was just no UI surface to change it after creation (the
// per-type dialogs below only ever edit their own type-specific fields:
// updateRealEstateAccount/updateAutomobileAccount take a name parameter
// purely to render it in their dialog's title, never to write it). No
// uniqueness constraint on Account.name (unlike Institution.name, which
// several sync-matching paths rely on being globally unique - see
// CLAUDE.md's "Sync service" section), so a rename here is safe with no
// collision handling needed.
export async function renameAccount(formData: FormData) {
  const id = formData.get("id") as string;
  const name = (formData.get("name") as string)?.trim();
  if (!name) throw new Error("Le nom ne peut pas être vide.");

  const viewer = await getViewer();
  await assertAccountWritable(viewer.id, id);
  await prisma.account.update({ where: { id }, data: { name } });
  revalidateAll(id);
}

/**
 * The type of an account a Woob bank syncs, picked by the user (v2.22) - a
 * bank can report a loan as a current account or the other way round, #148.
 * typeSetByUser makes the sync keep it. A loan's balance rows are what was
 * owed, negative (the sync's own convention), so crossing that line flips
 * them, and liabilityCents - what net worth subtracts - follows.
 */
/**
 * A manual balance account's type (v2.24): checking, savings, meal vouchers
 * or a company savings plan. assertManualAccountEligible checks it is the
 * user's, manual and one of those four already, so neither a synced account
 * nor a car or a loan can be turned into one.
 */
export async function setManualAccountType(formData: FormData) {
  const id = formData.get("id") as string;
  const type = formData.get("type");
  if (!isManualBalanceType(type)) throw new Error("Invalid account type.");
  await assertManualAccountEligible(id);
  await prisma.account.update({ where: { id }, data: { type } });
  revalidateAll(id);
}

export async function setSyncedAccountType(formData: FormData) {
  const id = formData.get("id") as string;
  const type = formData.get("type");
  if (!isSyncedAccountType(type)) throw new Error("Invalid account type.");

  const viewer = await getViewer();
  await assertAccountWritable(viewer.id, id);
  const account = await prisma.account.findUniqueOrThrow({
    where: { id },
    select: { type: true, syncId: true, history: { select: { balanceCents: true }, orderBy: { recordedAt: "desc" }, take: 1 } },
  });
  if (!canPickSyncedType(account.syncId)) throw new Error("Account not found.");

  const toLoan = type === "LOAN" && account.type !== "LOAN";
  const fromLoan = type !== "LOAN" && account.type === "LOAN";
  const latest = account.history[0]?.balanceCents ?? BigInt(0);
  const owedCents = latest >= BigInt(0) ? latest : -latest;
  await prisma.$transaction(async (tx) => {
    if (toLoan || fromLoan) await setBalanceSigns(tx, id, toLoan ? -1 : 1);
    await tx.account.update({
      where: { id },
      data: {
        type,
        typeSetByUser: true,
        ...(toLoan && { liabilityCents: owedCents }),
        ...(fromLoan && { liabilityCents: null }),
      },
    });
  });
  revalidateAll(id);
}

/**
 * Deletes an account a Woob bank syncs and tells the sync never to import it
 * again (v2.22) - otherwise the next sync recreates it. The sync is the
 * institution's, so only its owner decides, not a co-owner of the account.
 * Settings lists these with a way to import them again.
 */
export async function stopSyncingAccount(id: string) {
  const viewer = await getViewer();
  const account = await prisma.account.findUnique({
    where: { id },
    select: { name: true, syncId: true, institutionId: true },
  });
  const nativeId = woobNativeId(account?.syncId);
  if (!account?.institutionId || nativeId === null) throw new Error("Account not found.");
  await assertOwned("institution", account.institutionId, viewer.id);

  const key = { institutionId: account.institutionId, nativeId };
  await prisma.$transaction([
    prisma.ignoredSyncAccount.upsert({
      where: { institutionId_nativeId: key },
      create: { ...key, name: account.name },
      update: { name: account.name },
    }),
    prisma.account.delete({ where: { id } }),
  ]);
  revalidateAll();
}

export async function updateRealEstateAccount(formData: FormData) {
  const id = formData.get("id") as string;
  const valueCents = parseCents(formData.get("value") as string);
  const liabilityCents = parseCents(formData.get("liability") as string);

  const viewer = await getViewer();
  await assertAccountWritable(viewer.id, id);
  await prisma.account.update({
    where: { id },
    data: { manualValueCents: valueCents, liabilityCents },
  });

  await prisma.historicalBalance.create({
    data: { accountId: id, balanceCents: valueCents },
  });

  revalidateAll(id);
}

export async function updateInvestmentStartDate(formData: FormData) {
  const id = formData.get("id") as string;
  const dateStr = (formData.get("investmentStartDate") as string | null)?.trim();
  const investmentStartDate = dateStr ? new Date(dateStr) : null;

  const viewer = await getViewer();
  await assertAccountWritable(viewer.id, id);
  await prisma.account.update({
    where: { id },
    data: { investmentStartDate },
  });

  revalidateAll(id);
}

export async function updateAccountTaxTreatment(formData: FormData) {
  const id = formData.get("id") as string;
  const taxTreatment = parseTaxTreatment(formData);
  const taxRatePct = parseTaxRatePct(formData.get("taxRatePct"));
  // Plain checkbox convention (see updateAlertChannels et al.) - present in
  // FormData iff checked.
  const dividendsAlreadyNet = formData.get("dividendsAlreadyNet") === "on";

  const viewer = await getViewer();
  await assertAccountWritable(viewer.id, id);
  await prisma.account.update({
    where: { id },
    data: {
      taxTreatment,
      taxRatePct: taxTreatment === "TAXABLE" ? (taxRatePct ?? null) : null,
      dividendsAlreadyNet,
    },
  });

  revalidateAll(id);
}

export async function updateAutomobileAccount(formData: FormData) {
  const id = formData.get("id") as string;
  const valueCents = parseCents(formData.get("value") as string);
  const liabilityCents = parseCents(formData.get("liability") as string);
  const insuranceMonthlyCents = parseOptionalCents(formData.get("insuranceMonthly"));
  // Percent a year in the form, 0-1 stored; empty = no depreciation (v2.24).
  const annualDepreciationPct = parseTaxRatePct(formData.get("annualDepreciation")) ?? null;

  const viewer = await getViewer();
  await assertAccountWritable(viewer.id, id);
  const before = await prisma.account.findUnique({ where: { id }, select: { manualValueCents: true, manualValueDate: true } });
  await prisma.account.update({
    where: { id },
    data: {
      manualValueCents: valueCents,
      // Depreciation runs from when the value was typed: a new value restarts
      // it, re-saving the same one does not (lib/domain/depreciation.ts).
      manualValueDate: before?.manualValueCents === valueCents && before.manualValueDate ? before.manualValueDate : new Date(),
      annualDepreciationPct: annualDepreciationPct && annualDepreciationPct > 0 ? annualDepreciationPct : null,
      liabilityCents,
      insuranceMonthlyCents,
    },
  });

  await prisma.historicalBalance.create({
    data: { accountId: id, balanceCents: valueCents },
  });

  revalidateAll(id);
}

/**
 * The annual interest rate on a savings or current account.
 *
 * The only edit surface for a value that used to be inferred from the account
 * NAME, in code, against a hardcoded list of French products - which meant it
 * could not be corrected at all, and was simply absent outside France. See
 * lib/domain/tax-locale.ts for why the inference became a one-shot suggestion.
 */
export async function updateAccountInterestRate(formData: FormData) {
  const id = formData.get("id") as string;
  const viewer = await getViewer();
  await assertAccountWritable(viewer.id, id);

  // An empty field means "this account pays nothing", which is a real answer
  // and distinct from a rate of zero only in intent - both contribute nothing.
  const raw = ((formData.get("interestRatePct") as string) || "").trim();
  const interestRatePct = raw === "" ? null : (parseTaxRatePct(raw) ?? null);

  await prisma.account.update({ where: { id }, data: { interestRatePct } });
  revalidateAccount(id);
}

/**
 * Records what this account paid BEFORE a date - see AccountInterestRate and
 * rateAtDate. One row expresses one change, because the account's own
 * interestRatePct already holds what it pays now: "1.5% until 1 August 2026"
 * plus a current 1.7% describes the real French regulated year exactly, and
 * the year-end estimate then values each fortnight at the rate that fortnight
 * actually carried instead of applying one number to all 24.
 *
 * Upserts on (accountId, until): correcting a change you already recorded is
 * re-entering it, not a duplicate to reject.
 */
export async function addInterestRateChange(formData: FormData) {
  const accountId = formData.get("id") as string;
  const viewer = await getViewer();
  await assertAccountWritable(viewer.id, accountId);

  const until = ((formData.get("until") as string) || "").trim();
  const ratePct = parseTaxRatePct((formData.get("ratePct") as string) || "");
  // Both halves are required and neither has a sensible default: a date with
  // no rate says nothing, and a rate with no date is what the account column
  // already holds.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || ratePct === undefined) return;

  const at = new Date(`${until}T00:00:00.000Z`);
  if (Number.isNaN(at.getTime())) return;

  await prisma.accountInterestRate.upsert({
    where: { accountId_until: { accountId, until: at } },
    create: { accountId, until: at, ratePct },
    update: { ratePct },
  });
  revalidateAccount(accountId);
}

export async function deleteInterestRateChange(formData: FormData) {
  const id = formData.get("rateId") as string;
  const viewer = await getViewer();
  const row = await prisma.accountInterestRate.findUnique({ where: { id }, select: { accountId: true } });
  if (!row) return;
  // Resolved from the row itself, never from anything the caller supplied.
  await assertAccountWritable(viewer.id, row.accountId);

  await prisma.accountInterestRate.delete({ where: { id } });
  revalidateAccount(row.accountId);
}
