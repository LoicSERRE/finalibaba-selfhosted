import type { Prisma } from "@/app/generated/prisma/client";

/** Whose categories a page lists, and through which accounts it is seen. */
export type CategoryView = {
  readonly ownerId: string;
  readonly accountIds: string[];
  readonly readOnly: boolean;
};

/**
 * The categories a page may name. Your own portfolio lists them all, to pick
 * from. Somebody else's lists only those its visible rows use: a category's
 * name says something about its owner, and an associate reading a company's
 * accounts has no reason to learn how its manager files their own spending.
 */
export function viewedCategoryWhere({ ownerId, accountIds, readOnly }: CategoryView): Prisma.CategoryWhereInput {
  if (!readOnly) return { userId: ownerId };
  const visible = { accountId: { in: accountIds } };
  return {
    userId: ownerId,
    OR: [{ transactions: { some: visible } }, { transactionSplits: { some: { transaction: visible } } }],
  };
}
