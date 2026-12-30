/**
 * What every alert rule check loads with a rule: its account (latest balance
 * and holdings), its holding, its category, and since v2.26 the accounts and
 * holdings a rule groups.
 */
import type { Prisma } from "@/app/generated/prisma/client";

const accountWithValue = {
  include: {
    history: { orderBy: [{ recordedAt: "desc" as const }, { id: "desc" as const }], take: 1 },
    holdings: true,
  },
};

/**
 * A user's rules, minus those on an account or a holding they can no longer
 * reach (co-ownership withdrawn, company handed over). Reading a rule reads
 * its target, so access is checked each time and not only when it was created.
 * `accountIds` is the WRITABLE set: a company's manager may watch its accounts.
 */
export function reachableRulesWhere(userId: string, accountIds: string[]): Prisma.AlertRuleWhereInput {
  const reachable = { in: accountIds };
  return {
    userId,
    AND: [
      { OR: [{ accountId: null }, { accountId: reachable }] },
      { OR: [{ holdingId: null }, { holding: { accountId: reachable } }] },
    ],
  };
}

/** The rules to delete when `userId` loses these accounts: on them, or on one of their holdings. */
export function rulesOnAccountsWhere(userId: string, accountIds: string[]): Prisma.AlertRuleWhereInput {
  const lost = { in: accountIds };
  return { userId, OR: [{ accountId: lost }, { holding: { accountId: lost } }] };
}

export const ALERT_RULE_INCLUDE = {
  account: accountWithValue,
  // account.holdings (not just account itself) - REBALANCING_DRIFT needs
  // every holding in the account to compute this position's own % weight.
  holding: { include: { account: { include: { holdings: true } } } },
  category: true,
  accounts: accountWithValue,
  basketHoldings: true,
} satisfies Prisma.AlertRuleInclude;

export type AlertRuleWithTargets = Prisma.AlertRuleGetPayload<{ include: typeof ALERT_RULE_INCLUDE }>;
