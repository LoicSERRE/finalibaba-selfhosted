import { prisma } from "@/lib/db/prisma";

/**
 * When the figures of these accounts were last recorded: the latest balance
 * snapshot among them. The accounts export and the analytics export both
 * print it under their title, so two exports showing the same instant are
 * known to describe the same data, whenever each file was downloaded. ISO,
 * since it goes to a client component.
 */
export async function loadDataAsOf(accountIds: readonly string[]): Promise<string | null> {
  if (accountIds.length === 0) return null;
  const latest = await prisma.historicalBalance.aggregate({
    where: { accountId: { in: [...accountIds] } },
    _max: { recordedAt: true },
  });
  return latest._max.recordedAt?.toISOString() ?? null;
}
