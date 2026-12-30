/**
 * What a ledger row is to the investment portfolio (v2.24): a deposit or a
 * withdrawal from outside the user's accounts, a transfer between two of
 * them, a purchase, a sale, a dividend, a fee or a tax.
 *
 * Inferred every time from the markers the sync already stores (the bank's
 * event type, the securities-movement and internal-transfer flags, the label
 * as a last resort), never stored: a stored kind would drift from those at
 * the next sync. What the user confirms is stored instead, in
 * `Transaction.flowKindOverride`, and always wins.
 *
 * Two levels, as the user sees them: a sale in the CTO paid to the broker's
 * cash account and re-invested in the PEA is SELL, INTERNAL_TRANSFER and BUY
 * row by row, none of them money from outside, so the portfolio's invested
 * amount does not move (lib/domain/investment-flows.ts); the PEA pay-in is
 * still a pay-in for the PEA's own 150 000 EUR ceiling (lib/domain/pea-deposits.ts).
 *
 * A row the rules cannot settle is flagged `ambiguous` rather than guessed:
 * scripts/reclassify-flows.ts asks the user about each one.
 */
import type { FlowKind } from "@/app/generated/prisma/enums";
import {
  isPeaPayIn,
  isPendingPlan,
  isPlanExecution,
  type FlowTransaction,
} from "@/lib/domain/investment-flows";

export type { FlowKind };

export const FLOW_KINDS = [
  "EXTERNAL_DEPOSIT",
  "EXTERNAL_WITHDRAWAL",
  "INTERNAL_TRANSFER",
  "BUY",
  "SELL",
  "DIVIDEND",
  "FEE",
  "TAX",
] as const satisfies readonly FlowKind[];

export function isFlowKind(value: unknown): value is FlowKind {
  return (FLOW_KINDS as readonly unknown[]).includes(value);
}

/**
 * Why a row needs the user:
 * - NO_COUNTERPART: money in or out of an investment account that is neither a
 *   trade nor a transfer the detector paired: a deposit from an account the
 *   app does not track, or a transfer it missed. Not counted as a flow until
 *   the user says which.
 * - UNKNOWN_EVENT: a securities movement whose event type (or, for older
 *   rows, label) none of the rules below knows. Counted by its sign, as
 *   before, but worth a look.
 */
export type FlowAmbiguity = "NO_COUNTERPART" | "UNKNOWN_EVENT";

export interface ClassifiedFlow {
  /** Null: not an investment flow at all (a card payment on a current account). */
  kind: FlowKind | null;
  ambiguous: FlowAmbiguity | null;
  /** The user's own word (flowKindOverride), never ambiguous. */
  confirmed: boolean;
}

// The bank's securities event types the rules know, by meaning.
const TRADE_EVENT_TYPES = new Set(["TRADING_TRADE_EXECUTED", "PRIVATE_MARKET_FUND_TRADE_EXECUTED"]);
const BUY_EVENT_TYPES = new Set(["SAVEBACK_AGGREGATE", "DIVIDEND_REINVESTMENT_TRADE_EXECUTED"]);
const DIVIDEND_EVENT_TYPES = new Set(["SSP_CORPORATE_ACTION_CASH", "DIVIDEND", "CREDIT"]);
// The label endings Trade Republic's German timeline used before the event
// type was stored (sync/sync_tr_timeline.py's _SECURITIES_LABEL_MARKERS).
const KNOWN_LABEL_ENDINGS = ["kauforder", "verkaufsorder", "saveback"];

const DIVIDEND_LABEL = /\b(dividende?s?|ausschüttung|coupons?)\b/i;
const FEE_LABEL = /\b(frais|fees?|gebühr(en)?|commissions?|droits de garde)\b/i;
const TAX_LABEL = /\b(steuern?|imp[oô]ts?|pr[ée]l[èe]vements? sociaux|withholding tax|taxe)\b/i;

function hasKnownLabel(tx: FlowTransaction): boolean {
  const label = tx.label.toLowerCase();
  return KNOWN_LABEL_ENDINGS.some((ending) => label.endsWith(ending));
}

function isKnownSecuritiesRow(tx: FlowTransaction): boolean {
  if (isPeaPayIn(tx) || isPlanExecution(tx) || isPendingPlan(tx)) return true;
  if (tx.sourceEventType !== null) return TRADE_EVENT_TYPES.has(tx.sourceEventType) || BUY_EVENT_TYPES.has(tx.sourceEventType);
  return hasKnownLabel(tx);
}

function isDividend(tx: FlowTransaction): boolean {
  return (tx.sourceEventType !== null && DIVIDEND_EVENT_TYPES.has(tx.sourceEventType)) || DIVIDEND_LABEL.test(tx.label);
}

const inferred = (kind: FlowKind | null, ambiguous: FlowAmbiguity | null = null): ClassifiedFlow => ({ kind, ambiguous, confirmed: false });

function classifySecuritiesMovement(tx: FlowTransaction): ClassifiedFlow {
  if (tx.sourceEventType !== null && BUY_EVENT_TYPES.has(tx.sourceEventType)) return inferred("BUY");
  const kind = tx.amountCents < BigInt(0) ? "BUY" : "SELL";
  return inferred(kind, isKnownSecuritiesRow(tx) ? null : "UNKNOWN_EVENT");
}

/** A row on an investment account's own cash. */
function classifyPortfolioCash(tx: FlowTransaction): ClassifiedFlow {
  if (isDividend(tx)) return inferred("DIVIDEND");
  if (TAX_LABEL.test(tx.label)) return inferred("TAX");
  if (FEE_LABEL.test(tx.label)) return inferred("FEE");
  return inferred(tx.amountCents >= BigInt(0) ? "EXTERNAL_DEPOSIT" : "EXTERNAL_WITHDRAWAL", "NO_COUNTERPART");
}

/**
 * The kind of one ledger row. `portfolioAccountIds` are the investment
 * accounts (INVESTMENT and CRYPTO): a row on any other account is an
 * investment flow only when it is a securities movement or a transfer.
 */
export function classifyFlow(tx: FlowTransaction, portfolioAccountIds: ReadonlySet<string>): ClassifiedFlow {
  if (tx.flowKindOverride) return { kind: tx.flowKindOverride, ambiguous: null, confirmed: true };
  if (isPendingPlan(tx)) return inferred(null); // the executed row is the real one
  if (isPeaPayIn(tx)) return inferred("INTERNAL_TRANSFER");
  if (tx.isSecuritiesMovement) return classifySecuritiesMovement(tx);
  if (tx.isInternalTransfer) return inferred("INTERNAL_TRANSFER");
  if (!portfolioAccountIds.has(tx.accountId)) return inferred(null);
  return classifyPortfolioCash(tx);
}
