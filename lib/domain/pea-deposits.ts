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

export const PEA_DEPOSIT_CEILING_CENTS = BigInt(150_000_00);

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

const ZERO = BigInt(0);

function isPea(account: PeaAccountInput): boolean {
  return account.type === "INVESTMENT" && account.investmentSubtype === "PEA";
}

export function peaDeposits(
  transactions: readonly FlowTransaction[],
  accounts: readonly PeaAccountInput[],
  portfolioAccountIds: ReadonlySet<string>,
): { byAccount: PeaDeposits[]; unattributedCents: bigint } {
  const peas = accounts.filter(isPea);
  const peaIds = new Set(peas.map((a) => a.id));
  const institutionOf = new Map(accounts.map((a) => [a.id, a.institutionId]));
  const peaOfInstitution = new Map<string, string | null>();
  for (const pea of peas) {
    if (pea.institutionId === null) continue;
    // A second PEA at the same institution makes the attribution a guess.
    peaOfInstitution.set(pea.institutionId, peaOfInstitution.has(pea.institutionId) ? null : pea.id);
  }

  const totals = new Map<string, { cents: bigint; since: Date | null }>(peas.map((a) => [a.id, { cents: ZERO, since: null }]));
  let unattributedCents = ZERO;
  const add = (accountId: string, cents: bigint, date: Date) => {
    const t = totals.get(accountId)!;
    t.cents += cents;
    if (t.since === null || date < t.since) t.since = date;
  };

  for (const tx of transactions) {
    const { kind } = classifyFlow(tx, portfolioAccountIds);
    if (peaIds.has(tx.accountId)) {
      if (tx.amountCents > ZERO && (kind === "INTERNAL_TRANSFER" || kind === "EXTERNAL_DEPOSIT")) add(tx.accountId, tx.amountCents, tx.date);
      continue;
    }
    // A pay-in debited elsewhere: only the broker's own PEA pay-in rows say where it went.
    if (kind !== "INTERNAL_TRANSFER" || !isPeaPayIn(tx) || tx.amountCents >= ZERO) continue;
    const institution = institutionOf.get(tx.accountId) ?? null;
    const pea = institution === null ? null : (peaOfInstitution.get(institution) ?? null);
    if (pea === null) unattributedCents += -tx.amountCents;
    else add(pea, -tx.amountCents, tx.date);
  }

  const byAccount = peas.map((a) => {
    const { cents, since } = totals.get(a.id)!;
    const left = PEA_DEPOSIT_CEILING_CENTS - cents;
    return { accountId: a.id, depositedCents: cents, remainingCents: left > ZERO ? left : ZERO, overCeiling: left < ZERO, since };
  });
  return { byAccount, unattributedCents };
}
