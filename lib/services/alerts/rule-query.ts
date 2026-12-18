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
