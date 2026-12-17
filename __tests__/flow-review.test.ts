import { describe, expect, it } from "vitest";
import { instrumentOf, planReview, reviewFlows, type ReviewAccount } from "@/lib/domain/flow-review";
import type { FlowTransaction } from "@/lib/domain/investment-flows";

const day = (iso: string) => new Date(`${iso}T12:00:00.000Z`);
const accounts: ReviewAccount[] = [
  { id: "cash", name: "Espèces", type: "CHECKING", investmentSubtype: null, institutionId: "broker", userId: "u" },
  { id: "cto", name: "CTO", type: "INVESTMENT", investmentSubtype: "CTO", institutionId: "broker", userId: "u" },
  { id: "pea", name: "PEA", type: "INVESTMENT", investmentSubtype: "PEA", institutionId: "broker", userId: "u" },
  { id: "bank", name: "Courant", type: "CHECKING", investmentSubtype: null, institutionId: "bank", userId: "u" },
];
function tx(id: string, over: Partial<FlowTransaction>): FlowTransaction {
  return {
    id, accountId: "cash", date: day("2026-12-17"), label: "x", amountCents: BigInt(0), isSecuritiesMovement: false,
    isInternalTransfer: false, internalTransferPairId: null, sourceEventType: null, ...over,
  };
}
// Fictional: an old sale credit, one already recorded, a deposit nobody paired, a card payment.
const oldSale = tx("old", { date: day("2026-03-02"), label: "Fonds A - Verkaufsorder", amountCents: BigInt(1_200_00), isSecuritiesMovement: true });
const recorded = tx("rec", { label: "Fonds B - Verkaufsorder", amountCents: BigInt(900_00), isSecuritiesMovement: true, sourceEventType: "TRADING_TRADE_EXECUTED" });
const deposit = tx("dep", { accountId: "pea", date: day("2026-01-05"), label: "VIR RECU", amountCents: BigInt(500_00) });
const card = tx("card", { label: "Boulangerie", amountCents: BigInt(-3_00) });
const sales = [{ accountId: "cto", date: day("2026-12-17"), transactionId: "rec", estimated: false }];

describe("reviewFlows", () => {
  it("asks about the unpaired deposit and the sale without a Sale, oldest first, and nothing else", () => {
    const items = reviewFlows([card, recorded, oldSale, deposit], accounts, sales);
    expect(items.map((i) => [i.type, i.tx.id])).toEqual([["FLOW", "dep"], ["SALE", "old"]]);
    const sale = items[1];
    expect(sale.type === "SALE" && [sale.instrument, sale.candidates.map((c) => c.id)]).toEqual(["Fonds A", ["cto", "pea"]]);
  });

  it("leaves a credit the sync is still about to match to the sync", () => {
    const waiting = [{ accountId: "cto", date: day("2026-03-04"), transactionId: null, estimated: true }];
    expect(reviewFlows([oldSale], accounts, waiting)).toEqual([]);
    const tooFar = [{ accountId: "cto", date: day("2026-04-04"), transactionId: null, estimated: true }];
    expect(reviewFlows([oldSale], accounts, tooFar)).toHaveLength(1);
  });

  it("keeps to the credited user's accounts at a broker other users share", () => {
    const other: ReviewAccount = { id: "cto-2", name: "CTO", type: "INVESTMENT", investmentSubtype: "CTO", institutionId: "broker", userId: "v" };
    const [sale] = reviewFlows([oldSale], [...accounts, other], []);
    expect(sale.type === "SALE" && sale.candidates.map((c) => c.id)).toEqual(["cto", "pea"]);
    // Nor can that user's synced sale claim this user's credit.
    const theirs = [{ accountId: "cto-2", date: day("2026-03-04"), transactionId: null, estimated: true }];
    expect(reviewFlows([oldSale], [...accounts, other], theirs)).toHaveLength(1);
  });

  it("does not ask again about a row the user already answered", () => {
    expect(reviewFlows([{ ...deposit, flowKindOverride: "EXTERNAL_DEPOSIT" }], accounts, [])).toEqual([]);
  });
});

describe("planReview", () => {
  const items = reviewFlows([oldSale, deposit], accounts, []);

  it("turns answers into kinds and sales", () => {
    const plan = planReview(items, {
      dep: { kind: "EXTERNAL_DEPOSIT" },
      old: { account: "cto", costBasis: "1 000,50", quantity: "3" },
    });
    expect(plan.errors).toEqual([]);
    expect(plan.overrides).toEqual([{ transactionId: "dep", kind: "EXTERNAL_DEPOSIT" }]);
    expect(plan.sales).toHaveLength(1);
    expect(plan.sales[0]).toMatchObject({
      accountId: "cto", ticker: "Fonds A", name: "Fonds A", proceedsCents: BigInt(1_200_00),
      costBasisCents: BigInt(1_000_50), date: day("2026-03-02"), transactionId: "old",
    });
    expect(plan.sales[0].quantity.toString()).toBe("3");
  });

  it("refuses what it cannot use, so that nothing half-right is written", () => {
    const plan = planReview(items, {
      dep: { kind: "SAVINGS" },
      old: { account: "bank", costBasis: "1000" },
      ghost: { skip: true },
    });
    expect(plan.errors).toHaveLength(3);
    expect(planReview(items, { old: { account: "cto", costBasis: "abc" } }).errors[0]).toMatch(/not an amount/);
    expect(planReview(items, { old: { account: "cto", costBasis: "-5" } }).errors[0]).toMatch(/not an amount/);
  });

  it("skips what the user skipped or did not answer", () => {
    expect(planReview(items, { dep: { skip: true } })).toEqual({ overrides: [], sales: [], errors: [] });
  });
});

describe("instrumentOf", () => {
  it("cuts the broker's suffix, keeping a dash inside the name", () => {
    expect(instrumentOf("Core MSCI World USD (Acc) - Verkaufsorder")).toBe("Core MSCI World USD (Acc)");
    expect(instrumentOf("S&P 500 - EUR - Verkaufsorder")).toBe("S&P 500 - EUR");
    expect(instrumentOf("Vente")).toBe("Vente");
  });
});
