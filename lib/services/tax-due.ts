import { prisma } from "@/lib/db/prisma";
import { computeTaxDue, type TaxDueAccount, type TaxDueResult } from "@/lib/domain/tax-due";

/**
 * What decides the tax owed on a user's sales besides the sales themselves:
 * the country of their profile (French rules or not) and the years they
 * marked paid. Read for the person whose portfolio it is, never the viewer.
 */
export async function loadTaxContext(userId: string): Promise<{ country: string | null; paidYears: Set<number> }> {
  const [settings, settlements] = await Promise.all([
    prisma.userSettings.findUnique({ where: { userId }, select: { country: true } }),
    prisma.taxYearSettlement.findMany({ where: { userId }, select: { year: true } }),
  ]);
  return { country: settings?.country ?? null, paidYears: new Set(settlements.map((s) => s.year)) };
}

/** The tax owed on the sales recorded on these accounts (lib/domain/tax-due.ts). */
export async function loadTaxDue(userId: string, accounts: readonly TaxDueAccount[], now: Date): Promise<TaxDueResult> {
  const [sales, context] = await Promise.all([
    prisma.sale.findMany({
      where: { accountId: { in: accounts.map((a) => a.id) } },
      select: { accountId: true, date: true, proceedsCents: true, costBasisCents: true, portfolioValueBeforeCents: true, portfolioCostBeforeCents: true },
    }),
    loadTaxContext(userId),
  ]);
  return computeTaxDue(sales, accounts, { ...context, now });
}
