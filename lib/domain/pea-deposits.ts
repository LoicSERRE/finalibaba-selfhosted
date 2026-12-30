/**
 * What has been paid into each PEA, against the 150 000 EUR ceiling on
 * pay-ins (art. L221-30 of the French monetary and financial code) - v2.24.
 *
 * At the PEA's own level a transfer from another of the user's accounts IS a
 * pay-in, even though the portfolio as a whole received nothing new
 * (lib/domain/flows.ts). Withdrawals do not give the ceiling back: it caps
 * what was paid in, not what is left.
 *
 * Counted:
 * - on the PEA account itself, every credit that is a transfer or a deposit
 *   (INTERNAL_TRANSFER or EXTERNAL_DEPOSIT), a deposit the rules could not pair
 *   included: overstating pay-ins warns early, understating them lets the user
 *   go over the ceiling;
 * - on another account, a broker's PEA pay-in (Trade Republic debits its cash
 *   account, "<instrument> - PEA"), credited to the one PEA the same
 *   institution holds. With none or several there, it is left out and counted
 *   in `unattributedCents`, rather than credited to a guess.
 *
 * Only what the ledger shows: pay-ins made before the app tracked the account
 * (an older broker, a PEA transferred in) are not there, hence `since`.
 */
import { classifyFlow } from "@/lib/domain/flows";
import { isPeaPayIn, type FlowTransaction } from "@/lib/domain/investment-flows";

export const PEA_DEPOSIT_CEILING_CENTS = BigInt(15_000_000); // 150 000 EUR

export interface PeaAccountInput {
  id: string;
  type: string;
  investmentSubtype: string | null;
  institutionId: string | null;
}

export interface PeaDeposits {
  accountId: string;
  depositedCents: bigint;
  /** Never negative: 0 once the ceiling is reached or passed. */
  remainingCents: bigint;
  overCeiling: boolean;
  /** The first pay-in counted, null when there is none. */
  since: Date | null;
}

export interface PeaDepositsResult {
  byAccount: PeaDeposits[];
  /** Pay-ins debited on a cash account whose PEA could not be told apart. */
  unattributedCents: bigint;
}

interface Running {
  cents: bigint;
  since: Date | null;
}

const ZERO = BigInt(0);

function addPayIn(total: Running, cents: bigint, date: Date): void {
  total.cents += cents;
  if (total.since === null || total.since.getTime() > date.getTime()) total.since = date;
}

function ceilingOf(accountId: string, total: Running): PeaDeposits {
  const left = PEA_DEPOSIT_CEILING_CENTS - total.cents;
  return { accountId, depositedCents: total.cents, remainingCents: left > ZERO ? left : ZERO, overCeiling: ZERO > left, since: total.since };
}

/** Each institution's one PEA, null where it holds two (the attribution would be a guess). */
function peaOfEachInstitution(peas: readonly PeaAccountInput[]): Map<string, string | null> {
  const result = new Map<string, string | null>();
  for (const pea of peas) {
    if (pea.institutionId !== null) result.set(pea.institutionId, result.has(pea.institutionId) ? null : pea.id);
  }
  return result;
}

function isPea(account: PeaAccountInput): boolean {
  return account.type === "INVESTMENT" && account.investmentSubtype === "PEA";
}

export function peaDeposits(
  transactions: readonly FlowTransaction[],
  accounts: readonly PeaAccountInput[],
  portfolioAccountIds: ReadonlySet<string>,
): PeaDepositsResult {
  const peas = accounts.filter(isPea);
  const peaIds = new Set(peas.map((a) => a.id));
  const institutionOf = new Map(accounts.map((a) => [a.id, a.institutionId]));
  const peaOfInstitution = peaOfEachInstitution(peas);
  const totals = new Map<string, Running>();
  for (const pea of peas) totals.set(pea.id, { cents: ZERO, since: null });
  let unattributedCents = ZERO;

  for (const tx of transactions) {
    const { kind } = classifyFlow(tx, portfolioAccountIds);
    if (peaIds.has(tx.accountId)) {
      if (tx.amountCents > ZERO && (kind === "INTERNAL_TRANSFER" || kind === "EXTERNAL_DEPOSIT")) addPayIn(totals.get(tx.accountId)!, tx.amountCents, tx.date);
      continue;
    }
    // A pay-in debited elsewhere: only the broker's own PEA pay-in rows say where it went.
    if (kind !== "INTERNAL_TRANSFER" || !isPeaPayIn(tx) || tx.amountCents >= ZERO) continue;
    const pea = peaOfInstitution.get(institutionOf.get(tx.accountId) ?? "") ?? null;
    if (pea === null) unattributedCents += -tx.amountCents;
    else addPayIn(totals.get(pea)!, -tx.amountCents, tx.date);
  }

  const byAccount = peas.map((a) => ceilingOf(a.id, totals.get(a.id)!));
  return { byAccount, unattributedCents };
}
