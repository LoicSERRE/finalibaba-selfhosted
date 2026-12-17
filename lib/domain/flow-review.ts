/**
 * What scripts/reclassify-flows.ts asks the user about (v2.24), and what it
 * writes once they have answered. Pure: the script reads and writes, this
 * decides.
 *
 * Two kinds of question:
 * - FLOW: a ledger row classifyFlow (lib/domain/flows.ts) could not settle.
 *   The answer is a kind, stored in Transaction.flowKindOverride.
 * - SALE: a sale credit on a broker's cash account with no Sale behind it,
 *   i.e. a sale from before the sync recorded them (or one it could not see:
 *   the position was already gone). Without it the realised gain is lost and
 *   the money looks withdrawn. The answer is the wrapper it was sold from and
 *   the cost basis of what was sold - the broker's app shows it on the order -
 *   and becomes a Sale linked to the credit.
 *
 * A credit the sync is still about to match (an estimated SYNC sale of the
 * same institution within its matching window) is not asked about.
 */
import Decimal from "decimal.js";
import { classifyFlow, isFlowKind, type FlowAmbiguity, type FlowKind } from "@/lib/domain/flows";
import type { FlowTransaction } from "@/lib/domain/investment-flows";
import { parseCents } from "@/lib/utils/format";

export interface ReviewAccount {
  id: string;
  name: string;
  type: string;
  investmentSubtype: string | null;
  institutionId: string | null;
  /** An institution is shared by every user: a sale is matched within one user's accounts. */
  userId: string;
}

export interface ReviewSale {
  accountId: string;
  date: Date;
  transactionId: string | null;
  estimated: boolean;
}

export type ReviewItem =
  | { type: "FLOW"; tx: FlowTransaction; proposed: FlowKind; reason: FlowAmbiguity }
  | { type: "SALE"; tx: FlowTransaction; instrument: string; candidates: ReviewAccount[] };

const AMOUNT = /^\d+([.,]\d{1,2})?$/;

/** Days either side of a credit an unmatched synced sale may still claim it (sync/disposals.py MATCH_WINDOW_DAYS). */
const SYNC_MATCH_WINDOW_MS = 5 * 86_400_000;

/** "Fonds A - Verkaufsorder" -> "Fonds A". */
export function instrumentOf(label: string): string {
  const cut = label.lastIndexOf(" - ");
  return (cut > 0 ? label.slice(0, cut) : label).trim();
}

export function reviewFlows(
  transactions: readonly FlowTransaction[],
  accounts: readonly ReviewAccount[],
  sales: readonly ReviewSale[],
): ReviewItem[] {
  const portfolio = new Set(accounts.filter((a) => a.type === "INVESTMENT" || a.type === "CRYPTO").map((a) => a.id));
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const linked = new Set(sales.flatMap((s) => (s.transactionId ? [s.transactionId] : [])));
  const pendingSync = sales.filter((s) => s.estimated && s.transactionId === null);

  const items: ReviewItem[] = [];
  for (const tx of [...transactions].sort((a, b) => a.date.getTime() - b.date.getTime())) {
    const flow = classifyFlow(tx, portfolio);
    if (flow.ambiguous && flow.kind) {
      items.push({ type: "FLOW", tx, proposed: flow.kind, reason: flow.ambiguous });
      continue;
    }
    if (flow.kind !== "SELL" || portfolio.has(tx.accountId) || linked.has(tx.id)) continue;
    const credited = byId.get(tx.accountId);
    const candidates = accounts.filter(
      (a) => portfolio.has(a.id) && a.institutionId === (credited?.institutionId ?? null) && a.userId === credited?.userId,
    );
    const claimed = pendingSync.some(
      (s) => candidates.some((c) => c.id === s.accountId) && Math.abs(s.date.getTime() - tx.date.getTime()) <= SYNC_MATCH_WINDOW_MS,
    );
    if (!claimed) items.push({ type: "SALE", tx, instrument: instrumentOf(tx.label), candidates });
  }
  return items;
}

/** One answer per transaction id; an item with none is left as it is. */
export type ReviewAnswer =
  | { skip: true }
  | { kind: string }
  | { account: string; costBasis: string; quantity?: string; ticker?: string };

export interface ReviewPlan {
  overrides: { transactionId: string; kind: FlowKind }[];
  sales: {
    accountId: string; ticker: string; name: string; quantity: Decimal; proceedsCents: bigint;
    costBasisCents: bigint; date: Date; transactionId: string;
  }[];
  /** Answers that could not be used, with why: nothing is written while there is one. */
  errors: string[];
}

function planSale(item: Extract<ReviewItem, { type: "SALE" }>, answer: Extract<ReviewAnswer, { account: string }>, plan: ReviewPlan) {
  const id = item.tx.id;
  if (!item.candidates.some((c) => c.id === answer.account)) {
    plan.errors.push(`${id}: account ${answer.account} is not an investment account of this broker`);
    return;
  }
  // parseCents reads anything it cannot parse as 0: a typo would become a
  // zero cost basis, the whole proceeds a gain.
  if (!AMOUNT.test(answer.costBasis.replace(/\s/g, ""))) {
    plan.errors.push(`${id}: cost basis "${answer.costBasis}" is not an amount (e.g. 1234.56)`);
    return;
  }
  const costBasisCents = parseCents(answer.costBasis);
  let quantity: Decimal;
  try {
    quantity = new Decimal(answer.quantity?.trim() || "0");
  } catch {
    plan.errors.push(`${id}: quantity "${answer.quantity}" is not a number`);
    return;
  }
  plan.sales.push({
    accountId: answer.account,
    ticker: answer.ticker?.trim() || item.instrument,
    name: item.instrument,
    quantity,
    proceedsCents: item.tx.amountCents,
    costBasisCents,
    date: item.tx.date,
    transactionId: id,
  });
}

export function planReview(items: readonly ReviewItem[], answers: Readonly<Record<string, ReviewAnswer>>): ReviewPlan {
  const plan: ReviewPlan = { overrides: [], sales: [], errors: [] };
  const known = new Set(items.map((i) => i.tx.id));
  for (const id of Object.keys(answers)) if (!known.has(id)) plan.errors.push(`${id}: not one of the rows to review`);
  for (const item of items) {
    const answer = answers[item.tx.id];
    if (!answer || "skip" in answer) continue;
    if (item.type === "FLOW") {
      if (!("kind" in answer) || !isFlowKind(answer.kind)) plan.errors.push(`${item.tx.id}: expected a kind, got ${JSON.stringify(answer)}`);
      else plan.overrides.push({ transactionId: item.tx.id, kind: answer.kind });
    } else if (!("account" in answer) || typeof answer.costBasis !== "string") {
      plan.errors.push(`${item.tx.id}: expected an account and a cost basis, got ${JSON.stringify(answer)}`);
    } else {
      planSale(item, answer, plan);
    }
  }
  return plan;
}
