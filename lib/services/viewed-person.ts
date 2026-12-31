import { prisma } from "@/lib/db/prisma";
import type { ViewContext } from "@/lib/auth-context";
import { DEFAULT_RETURN_REFERENCE } from "@/lib/domain/projection";
import { FR_PFU_TOTAL_RATE, FR_SOCIAL_LEVIES_RATE } from "@/lib/domain/tax-locale";

// Stand-in for a person whose settings are not shown, or who has never opened
// Settings. Every money field is 0, which computeAnalytics already treats as
// "not declared": the cards it feeds simply don't render. The tax rates mirror
// UserSettings' own schema defaults; they're only ever displayed here, since
// v1.x moved real tax treatment onto each Account.
export const UNCONFIGURED_SETTINGS = {
  salaryNetCents: BigInt(0),
  monthlyExpensesCents: BigInt(0),
  monthlySavedCents: BigInt(0),
  taxRatePea: FR_SOCIAL_LEVIES_RATE,
  taxRateCto: FR_PFU_TOTAL_RATE,
  taxRateCrypto: FR_PFU_TOTAL_RATE,
  projectionReferenceRate: DEFAULT_RETURN_REFERENCE.referenceRate,
  projectionReferenceYears: DEFAULT_RETURN_REFERENCE.referenceYears,
  projectionInvestedShare: null,
} as const;

type View = Pick<ViewContext, "ownerId" | "readOnly" | "companyId">;

/**
 * The salary, spending, rates and goals behind the portfolio on screen. They
 * hang off a PERSON, not off the accounts, so what a viewer may see of the
 * accounts does not settle what they may see here: a portfolio grant shares
 * them, but an associate reading a company sees the company's accounts and
 * nothing of its manager's own.
 */
export async function loadViewedPerson({ ownerId, readOnly, companyId }: View) {
  if (readOnly && companyId) return { settings: UNCONFIGURED_SETTINGS, goals: [] };
  const [settings, goals] = await Promise.all([
    // Never upsert somebody else's row: a guest's page view must not write.
    readOnly
      ? prisma.userSettings.findUnique({ where: { userId: ownerId } }).then((s) => s ?? UNCONFIGURED_SETTINGS)
      : prisma.userSettings.upsert({ where: { userId: ownerId }, create: { userId: ownerId }, update: {} }),
    // No include: computeAnalytics resolves each goal's linked account itself.
    prisma.goal.findMany({ where: { userId: ownerId }, orderBy: { createdAt: "asc" } }),
  ]);
  return { settings, goals };
}
