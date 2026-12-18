"use server";

import { revalidateAccount, revalidateSale } from "@/lib/actions/revalidate";
import { prisma } from "@/lib/db/prisma";
import { assertAccountWritable, getViewer } from "@/lib/auth-context";
import { FR_SOCIAL_LEVIES_RATE } from "@/lib/domain/tax-locale";
import {
  FR_MARGINAL_RATES,
  suggestedAccountRate,
  suggestedRates,
  type IncomeTaxOption,
  type TaxProfile,
} from "@/lib/domain/tax-profile";

/**
 * The French tax profile (lib/domain/tax-profile.ts) and the record of which
 * tax years are paid (lib/domain/tax-due.ts). Every action here acts on the
 * viewer's own rows only: there is no user to pick, so nothing to impersonate.
 */

function readProfile(formData: FormData): TaxProfile {
  const option: IncomeTaxOption = formData.get("incomeTaxOption") === "BAREME" ? "BAREME" : "PFU";
  // Only a real bracket: a free number would let a typo tax every gain at 300 %.
  const marginal = Number.parseFloat((formData.get("marginalIncomeTaxRate") as string) ?? "");
  const known = FR_MARGINAL_RATES.find((r) => Math.abs(r - marginal) < 1e-9);
  const levies = Number.parseFloat((formData.get("socialLeviesRate") as string) ?? "");
  return {
    incomeTaxOption: option,
    marginalIncomeTaxRate: known ?? 0.11,
    socialLeviesRate: Number.isFinite(levies) ? Math.min(1, Math.max(0, levies / 100)) : FR_SOCIAL_LEVIES_RATE,
  };
}

/** Save the profile, and with it the three rates suggested for new accounts. */
export async function updateTaxProfile(formData: FormData) {
  const viewer = await getViewer();
  const profile = readProfile(formData);
  const rates = suggestedRates(profile);
  const data = { ...profile, taxRateCto: rates.cto, taxRateCrypto: rates.crypto, taxRatePea: rates.pea };
  await prisma.userSettings.upsert({ where: { userId: viewer.id }, create: { ...data, userId: viewer.id }, update: data });
  revalidateSale();
}

/**
 * Copy the profile's rate onto each of the viewer's own investment accounts
 * whose rate differs. Co-owned accounts are left alone: their rate is shared
 * with someone whose profile may differ, and a company's accounts are taxed
 * as the company.
 */
export async function applyTaxProfileToAccounts(): Promise<{ ok: true; updated: number }> {
  const viewer = await getViewer();
  const now = new Date();
  const [settings, accounts] = await Promise.all([
    prisma.userSettings.findUnique({
      where: { userId: viewer.id },
      select: { incomeTaxOption: true, marginalIncomeTaxRate: true, socialLeviesRate: true },
    }),
    prisma.account.findMany({
      where: { userId: viewer.id, companyId: null, type: { in: ["INVESTMENT", "CRYPTO"] }, coOwners: { none: {} } },
      select: {
        id: true, type: true, investmentSubtype: true, taxTreatment: true, taxRatePct: true, investmentStartDate: true,
        peaKeptPastFiveYears: true,
      },
    }),
  ]);
  if (!settings) return { ok: true, updated: 0 };

  let updated = 0;
  for (const account of accounts) {
    const rate = suggestedAccountRate(settings, account, now);
    if (rate === null || (account.taxRatePct !== null && Math.abs(account.taxRatePct - rate) < 1e-9)) continue;
    await prisma.account.update({ where: { id: account.id }, data: { taxRatePct: rate } });
    revalidateAccount(account.id);
    updated++;
  }
  revalidateSale();
  return { ok: true, updated };
}

/** Mark a tax year paid, or not paid any more. */
export async function setTaxYearPaid(year: number, paid: boolean): Promise<{ ok: boolean }> {
  const viewer = await getViewer();
  const thisYear = new Date().getUTCFullYear();
  if (!Number.isInteger(year) || year < 1990 || year > thisYear) return { ok: false };
  if (paid) {
    await prisma.taxYearSettlement.upsert({
      where: { userId_year: { userId: viewer.id, year } },
      create: { userId: viewer.id, year },
      update: {},
    });
  } else {
    await prisma.taxYearSettlement.deleteMany({ where: { userId: viewer.id, year } });
  }
  revalidateSale();
  return { ok: true };
}

/**
 * Whether a PEA is kept past its fifth anniversary (v2.25.1). The rate follows
 * at once from the owner's tax profile: the social levies alone when kept, the
 * rate for its age otherwise. A co-owned or a company's PEA keeps its rate,
 * as applyTaxProfileToAccounts leaves those alone.
 */
export async function setPeaKeptPastFiveYears(formData: FormData) {
  const id = formData.get("id") as string;
  const kept = formData.get("peaKeptPastFiveYears") === "on";
  const viewer = await getViewer();
  await assertAccountWritable(viewer.id, id);
  const account = await prisma.account.findUniqueOrThrow({
    where: { id },
    select: {
      type: true, investmentSubtype: true, taxTreatment: true, investmentStartDate: true,
      userId: true, companyId: true, _count: { select: { coOwners: true } },
    },
  });
  if (account.type !== "INVESTMENT" || account.investmentSubtype !== "PEA") throw new Error("Not a PEA.");
  const ownOnly = account.userId === viewer.id && account.companyId === null && account._count.coOwners === 0;
  const settings = ownOnly
    ? await prisma.userSettings.findUnique({
        where: { userId: viewer.id },
        select: { incomeTaxOption: true, marginalIncomeTaxRate: true, socialLeviesRate: true },
      })
    : null;
  const rate = settings ? suggestedAccountRate(settings, { ...account, peaKeptPastFiveYears: kept }, new Date()) : null;
  await prisma.account.update({
    where: { id },
    data: { peaKeptPastFiveYears: kept, ...(rate === null ? {} : { taxRatePct: rate }) },
  });
  revalidateAccount(id);
  revalidateSale();
}
