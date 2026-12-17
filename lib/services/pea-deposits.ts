import { prisma } from "@/lib/db/prisma";
import { peaDeposits, type PeaDeposits } from "@/lib/domain/pea-deposits";

/**
 * The pay-ins of one PEA (lib/domain/pea-deposits.ts), read from its own
 * ledger and from the accounts of its institution: a broker debits the PEA
 * pay-in on its cash account. An institution belongs to one user, so this
 * reads nothing of anyone else's. Null for any other account.
 */
export async function loadPeaDeposits(accountId: string): Promise<PeaDeposits | null> {
  const pea = await prisma.account.findUnique({
    where: { id: accountId },
    select: { id: true, type: true, investmentSubtype: true, institutionId: true },
  });
  if (!pea || pea.type !== "INVESTMENT" || pea.investmentSubtype !== "PEA") return null;
  const accounts = pea.institutionId
    ? await prisma.account.findMany({
        where: { institutionId: pea.institutionId },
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
