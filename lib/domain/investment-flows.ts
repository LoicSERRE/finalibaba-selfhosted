/**
 * The money that entered or left the investment portfolio (every INVESTMENT
 * and CRYPTO account), read from the ledger. This is what a time-weighted or
 * money-weighted return needs: a purchase paid from a cash account brings
 * money in, a sale credited to it takes money out, and a sale reinvested the
 * same day in another wrapper nets to nothing.
 *
 * Two sources:
 * - a securities movement (`isSecuritiesMovement`) on an account OUTSIDE the
 *   portfolio, e.g. a broker's cash account: its debit is money going in;
 * - an internal transfer landing ON a portfolio account (a PEA that holds its
 *   own cash): its credit is money going in.
 *
 * Trade Republic reports some savings-plan money twice, and both rows are
 * securities movements on the cash account:
 * - a plan "pending" row, then the "executed" row for the same order;
 * - a PEA pay-in ("<name> - PEA"), then the plan execution it funded, same
 *   day, same amount.
 * Counting both would double every PEA savings plan. Rows synced before the
 * bank's event type was stored carry only their label, hence the label
 * fallback, in the German wording the timeline uses (the same markers as
 * sync/sync_tr_timeline.py's `_SECURITIES_LABEL_MARKERS`).
 */

import type { FlowKind } from "@/app/generated/prisma/enums";

export interface FlowTransaction {
  id: string;
  accountId: string;
  date: Date;
  label: string;
  amountCents: bigint;
  isSecuritiesMovement: boolean;
  isInternalTransfer: boolean;
  /** The other leg, when the transfer detector paired one. */
  internalTransferPairId: string | null;
  sourceEventType: string | null;
  /** What the user said this row is (v2.24, lib/domain/flows.ts); wins over every rule below. */
  flowKindOverride?: FlowKind | null;
}

/** Money into the portfolio is positive, money out negative. */
export interface ExternalFlow {
  date: Date;
  amountCents: bigint;
}

const PENDING_EVENT_TYPES = new Set(["TRADING_SAVINGSPLAN_EXECUTION_PENDING"]);
const PEA_PAY_IN_EVENT_TYPES = new Set(["PEA_SAVINGS_PLAN_PAY_IN", "PEA_DEPOSIT_DEBIT"]);
const PLAN_EXECUTED_EVENT_TYPES = new Set(["TRADING_SAVINGSPLAN_EXECUTED", "SAVINGS_PLAN_EXECUTED"]);

/** What the plan and pay-in checks below read of a transaction. */
type LabelledEvent = Pick<FlowTransaction, "label" | "sourceEventType">;

function hasLabelSuffix(tx: LabelledEvent, suffix: string): boolean {
  return tx.sourceEventType === null && tx.label.toLowerCase().endsWith(suffix);
}

export function isPendingPlan(tx: LabelledEvent): boolean {
  return (tx.sourceEventType !== null && PENDING_EVENT_TYPES.has(tx.sourceEventType)) || hasLabelSuffix(tx, "sparplan ausstehend");
}

export function isPeaPayIn(tx: FlowTransaction): boolean {
  return (tx.sourceEventType !== null && PEA_PAY_IN_EVENT_TYPES.has(tx.sourceEventType)) || hasLabelSuffix(tx, " - pea");
}

export function isPlanExecution(tx: FlowTransaction): boolean {
  return (tx.sourceEventType !== null && PLAN_EXECUTED_EVENT_TYPES.has(tx.sourceEventType)) || hasLabelSuffix(tx, "sparplan ausgeführt");
}

const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/** Drops the plan executions a same-day, same-amount PEA pay-in already counted. */
function withoutFundedExecutions(movements: FlowTransaction[]): FlowTransaction[] {
  const payIns = new Map<string, FlowTransaction[]>();
  for (const tx of movements) {
    if (!isPeaPayIn(tx)) continue;
    const key = `${tx.accountId}|${dayKey(tx.date)}|${tx.amountCents}`;
    payIns.set(key, [...(payIns.get(key) ?? []), tx]);
  }
  return movements.filter((tx) => {
    if (!isPlanExecution(tx)) return true;
    const key = `${tx.accountId}|${dayKey(tx.date)}|${tx.amountCents}`;
    const candidates = payIns.get(key);
    if (!candidates?.length) return true;
    candidates.pop(); // one pay-in funds one execution
    return false;
  });
}

const abs = (cents: bigint) => (cents < BigInt(0) ? -cents : cents);

/**
 * The flow a row the user classified brings to the portfolio: a deposit or a
 * withdrawal always (the user says the money came from, or went to, outside);
 * a trade paid from a cash account outside the portfolio, as the rules would
 * count it; a transfer when it lands on an investment account, or is a PEA
 * pay-in (whose destination is the PEA); a dividend, a fee or a tax never.
 */
function flowOf(tx: FlowTransaction, amountCents: bigint): ExternalFlow[] {
  return [{ date: tx.date, amountCents }];
}

function confirmedFlow(tx: FlowTransaction, portfolioAccountIds: ReadonlySet<string>): ExternalFlow[] {
  const inPortfolio = portfolioAccountIds.has(tx.accountId);
  switch (tx.flowKindOverride) {
    case "EXTERNAL_DEPOSIT":
      return flowOf(tx, abs(tx.amountCents));
    case "EXTERNAL_WITHDRAWAL":
      return flowOf(tx, -abs(tx.amountCents));
    case "BUY":
    case "SELL":
      return inPortfolio ? [] : flowOf(tx, -tx.amountCents);
    case "INTERNAL_TRANSFER":
      if (inPortfolio) return flowOf(tx, tx.amountCents);
      return isPeaPayIn(tx) ? flowOf(tx, -tx.amountCents) : [];
    default:
      return [];
  }
}

/**
 * External flows of the portfolio made of `portfolioAccountIds`, oldest
 * first. `transactions` may hold any ledger rows of the user's accounts;
 * the rest are ignored.
 */
export function externalInvestmentFlows(
  allTransactions: readonly FlowTransaction[],
  portfolioAccountIds: ReadonlySet<string>,
): ExternalFlow[] {
  // What the user confirmed is read on its own terms; the rules below only
  // see the rest, so a confirmed row can neither be counted twice nor fund a
  // plan execution it was not.
  const transactions = allTransactions.filter((tx) => !tx.flowKindOverride);
  const outsideMovements = transactions.filter(
    (tx) => tx.isSecuritiesMovement && !portfolioAccountIds.has(tx.accountId) && !isPendingPlan(tx),
  );
  const counted = withoutFundedExecutions(outsideMovements);
  const countedIds = new Set(counted.map((tx) => tx.id));
  const confirmed = allTransactions.flatMap((tx) =>
    // A transfer's portfolio leg is not counted again when the rules already counted its cash leg.
    tx.flowKindOverride && tx.internalTransferPairId && countedIds.has(tx.internalTransferPairId) ? [] : confirmedFlow(tx, portfolioAccountIds),
  );
  const flows: ExternalFlow[] = [...confirmed, ...counted.map((tx) => ({ date: tx.date, amountCents: -tx.amountCents }))];
  for (const tx of transactions) {
    const inPortfolio = portfolioAccountIds.has(tx.accountId) && tx.isInternalTransfer && !tx.isSecuritiesMovement;
    // Both legs of one transfer are never counted: the cash side already was.
    if (inPortfolio && !(tx.internalTransferPairId && countedIds.has(tx.internalTransferPairId))) {
      flows.push({ date: tx.date, amountCents: tx.amountCents });
    }
  }
  return flows.sort((a, b) => a.date.getTime() - b.date.getTime());
}
