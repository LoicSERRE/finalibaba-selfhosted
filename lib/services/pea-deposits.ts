import { prisma } from "@/lib/db/prisma";
import { PEA_DEPOSIT_CEILING_CENTS, peaDeposits, type PeaDeposits } from "@/lib/domain/pea-deposits";
import type { PeaDepositsExport } from "@/lib/domain/analytics-export";
import { baseCurrency } from "@/lib/utils/base-currency";

/**
 * The pay-ins of one PEA (lib/domain/pea-deposits.ts), read from its own
 * ledger and from the accounts of its institution: a broker debits the PEA
 * pay-in on its cash account. `Institution` is a shared reference row (every
 * user's Trade Republic accounts point at the same one), so the search is
 * limited to the PEA owner's own accounts: anyone else's would leak into, or
 * blur the attribution of, this ceiling. Null for any other account.
 */
export async function loadPeaDeposits(accountId: string): Promise<PeaDeposits | null> {
  const pea = await prisma.account.findUnique({
    where: { id: accountId },
    select: { id: true, userId: true, type: true, investmentSubtype: true, institutionId: true },
  });
  if (!pea || pea.type !== "INVESTMENT" || pea.investmentSubtype !== "PEA") return null;
  const accounts = pea.institutionId
    ? await prisma.account.findMany({
        where: { institutionId: pea.institutionId, userId: pea.userId },
        select: { id: true, type: true, investmentSubtype: true, institutionId: true },
      })
    : [pea];
  const transactions = await prisma.transaction.findMany({
    where: {
      accountId: { in: accounts.map((a) => a.id) },
      OR: [{ accountId: pea.id }, { isSecuritiesMovement: true }, { isInternalTransfer: true }, { flowKindOverride: { not: null } }],
    },
    select: {
      id: true, accountId: true, date: true, label: true, amountCents: true, isSecuritiesMovement: true,
      isInternalTransfer: true, internalTransferPairId: true, sourceEventType: true, flowKindOverride: true,
    },
  });
  const portfolio = new Set(accounts.filter((a) => a.type === "INVESTMENT" || a.type === "CRYPTO").map((a) => a.id));
  return peaDeposits(transactions, accounts, portfolio).byAccount.find((d) => d.accountId === pea.id) ?? null;
}

interface PeaCandidate {
  id: string;
  name: string;
  type: string;
  investmentSubtype: string | null;
}

/**
 * Every PEA among `accounts` with its pay-ins, for the analytics export
 * (v2.25). The ceiling is in euros: in another base currency there is none.
 */
export async function loadPeaDepositsExport(accounts: readonly PeaCandidate[]): Promise<PeaDepositsExport[]> {
  if (baseCurrency() !== "EUR") return [];
  const peas = accounts.filter((a) => a.type === "INVESTMENT" && a.investmentSubtype === "PEA");
  const loaded = await Promise.all(peas.map(async (a) => ({ name: a.name, deposits: await loadPeaDeposits(a.id) })));
  return loaded.flatMap(({ name, deposits }) =>
    deposits === null
      ? []
      : [{
          name,
          depositedCents: Number(deposits.depositedCents),
          remainingCents: Number(deposits.remainingCents),
          ceilingCents: Number(PEA_DEPOSIT_CEILING_CENTS),
          overCeiling: deposits.overCeiling,
          since: deposits.since?.toISOString() ?? null,
        }],
  );
}
