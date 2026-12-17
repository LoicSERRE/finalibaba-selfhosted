import { describe, expect, it } from "vitest";
import { classifyFlow } from "@/lib/domain/flows";
import { externalInvestmentFlows, type FlowTransaction } from "@/lib/domain/investment-flows";
import { peaDeposits, PEA_DEPOSIT_CEILING_CENTS } from "@/lib/domain/pea-deposits";

const day = (iso: string) => new Date(`${iso}T12:00:00.000Z`);
let n = 0;
function tx(over: Partial<FlowTransaction>): FlowTransaction {
  n += 1;
  return {
    id: `t${n}`, accountId: "cash", date: day("2026-12-17"), label: "x", amountCents: BigInt(0),
    isSecuritiesMovement: false, isInternalTransfer: false, internalTransferPairId: null, sourceEventType: null,
    ...over,
  };
}
const PORTFOLIO = new Set(["cto", "pea"]);
const kind = (t: FlowTransaction) => classifyFlow(t, PORTFOLIO);

// The 17/12 shape, fictional amounts: a CTO sale paid to the broker's cash
// account, the cash moved into the PEA, a purchase inside it.
describe("classifyFlow", () => {
  it("reads a sale, a PEA pay-in and a purchase off the broker's markers", () => {
    expect(kind(tx({ isSecuritiesMovement: true, amountCents: BigInt(10_000_00), sourceEventType: "TRADING_TRADE_EXECUTED", label: "Fonds A - Verkaufsorder" })))
      .toEqual({ kind: "SELL", ambiguous: null, confirmed: false });
    expect(kind(tx({ isSecuritiesMovement: true, amountCents: BigInt(-10_000_00), sourceEventType: "PEA_DEPOSIT_DEBIT", label: "Fonds B - PEA" })).kind)
      .toBe("INTERNAL_TRANSFER");
    expect(kind(tx({ isSecuritiesMovement: true, amountCents: BigInt(-50_00), label: "Fonds B - Sparplan ausgeführt" })).kind).toBe("BUY");
    expect(kind(tx({ isSecuritiesMovement: true, amountCents: BigInt(-3_00), sourceEventType: "SAVEBACK_AGGREGATE" })).kind).toBe("BUY");
  });

  it("ignores a pending plan row and anything that is not an investment flow", () => {
    expect(kind(tx({ isSecuritiesMovement: true, amountCents: BigInt(-50_00), sourceEventType: "TRADING_SAVINGSPLAN_EXECUTION_PENDING" })).kind).toBeNull();
    expect(kind(tx({ amountCents: BigInt(-12_00), label: "Boulangerie" })).kind).toBeNull();
  });

  it("reads an investment account's own cash: dividend, tax, fee", () => {
    expect(kind(tx({ accountId: "cto", amountCents: BigInt(4_00), label: "Dividende Fonds A" })).kind).toBe("DIVIDEND");
    expect(kind(tx({ accountId: "cto", amountCents: BigInt(-1_00), label: "Prélèvements sociaux" })).kind).toBe("TAX");
    expect(kind(tx({ accountId: "cto", amountCents: BigInt(-2_00), label: "Droits de garde" })).kind).toBe("FEE");
    expect(kind(tx({ accountId: "cto", amountCents: BigInt(-2_00), label: "Taxi" })).kind).not.toBe("TAX");
  });

  it("flags what it cannot settle instead of guessing", () => {
    expect(kind(tx({ accountId: "pea", amountCents: BigInt(500_00), label: "VIR RECU" })))
      .toEqual({ kind: "EXTERNAL_DEPOSIT", ambiguous: "NO_COUNTERPART", confirmed: false });
    expect(kind(tx({ isSecuritiesMovement: true, amountCents: BigInt(-9_00), sourceEventType: "SOMETHING_NEW" })).ambiguous).toBe("UNKNOWN_EVENT");
    expect(kind(tx({ isSecuritiesMovement: true, amountCents: BigInt(-9_00), label: "Mystery" })).ambiguous).toBe("UNKNOWN_EVENT");
  });

  it("lets the user's word win", () => {
    expect(kind(tx({ accountId: "pea", amountCents: BigInt(500_00), flowKindOverride: "INTERNAL_TRANSFER" })))
      .toEqual({ kind: "INTERNAL_TRANSFER", ambiguous: null, confirmed: true });
  });
});

describe("externalInvestmentFlows with confirmed kinds", () => {
  const deposit = tx({ accountId: "pea", amountCents: BigInt(500_00), label: "VIR RECU" });

  it("does not count a deposit without counterpart until the user confirms it", () => {
    expect(externalInvestmentFlows([deposit], PORTFOLIO)).toEqual([]);
    expect(externalInvestmentFlows([{ ...deposit, flowKindOverride: "EXTERNAL_DEPOSIT" }], PORTFOLIO))
      .toEqual([{ date: deposit.date, amountCents: BigInt(500_00) }]);
  });

  it("drops a row the user says is internal, and leaves every other row as the rules count it", () => {
    const buy = tx({ isSecuritiesMovement: true, amountCents: BigInt(-200_00), sourceEventType: "TRADING_TRADE_EXECUTED" });
    const gift = tx({ isSecuritiesMovement: true, amountCents: BigInt(-3_00), sourceEventType: "SAVEBACK_AGGREGATE" });
    const flows = externalInvestmentFlows([buy, { ...gift, flowKindOverride: "INTERNAL_TRANSFER" }], PORTFOLIO);
    expect(flows).toEqual([{ date: buy.date, amountCents: BigInt(200_00) }]);
  });

  it("counts a confirmed withdrawal out, whatever its sign", () => {
    const out = tx({ accountId: "cto", amountCents: BigInt(-100_00), flowKindOverride: "EXTERNAL_WITHDRAWAL" });
    expect(externalInvestmentFlows([out], PORTFOLIO)).toEqual([{ date: out.date, amountCents: BigInt(-100_00) }]);
  });

  it("never counts a transfer twice when its cash leg is already counted", () => {
    const cashLeg = tx({ id: "leg-cash", isSecuritiesMovement: true, amountCents: BigInt(-300_00), sourceEventType: "TRADING_TRADE_EXECUTED", internalTransferPairId: "leg-pea" });
    const peaLeg = tx({ id: "leg-pea", accountId: "pea", amountCents: BigInt(300_00), internalTransferPairId: "leg-cash", flowKindOverride: "INTERNAL_TRANSFER" });
    expect(externalInvestmentFlows([cashLeg, peaLeg], PORTFOLIO)).toHaveLength(1);
  });
});

describe("peaDeposits", () => {
  const accounts = [
    { id: "cash", type: "CHECKING", investmentSubtype: null, institutionId: "broker" },
    { id: "pea", type: "INVESTMENT", investmentSubtype: "PEA", institutionId: "broker" },
    { id: "cto", type: "INVESTMENT", investmentSubtype: "CTO", institutionId: "broker" },
  ];

  it("counts the broker's PEA pay-ins to its PEA, a transfer the portfolio did not notice", () => {
    const rows = [
      tx({ isSecuritiesMovement: true, amountCents: BigInt(-10_000_00), sourceEventType: "PEA_DEPOSIT_DEBIT", date: day("2026-12-17") }),
      tx({ isSecuritiesMovement: true, amountCents: BigInt(-50_00), label: "Fonds B - PEA", date: day("2025-06-02") }),
      // The CTO sale that funded it, and a plan execution: not pay-ins.
      tx({ isSecuritiesMovement: true, amountCents: BigInt(10_000_00), sourceEventType: "TRADING_TRADE_EXECUTED" }),
      tx({ isSecuritiesMovement: true, amountCents: BigInt(-50_00), label: "Fonds B - Sparplan ausgeführt" }),
    ];
    const { byAccount, unattributedCents } = peaDeposits(rows, accounts, PORTFOLIO);
    expect(byAccount).toEqual([{
      accountId: "pea", depositedCents: BigInt(10_050_00), remainingCents: PEA_DEPOSIT_CEILING_CENTS - BigInt(10_050_00),
      overCeiling: false, since: day("2025-06-02"),
    }]);
    expect(unattributedCents).toBe(BigInt(0));
  });

  it("counts credits on the PEA's own cash, but never withdrawals back", () => {
    const rows = [
      tx({ accountId: "pea", amountCents: BigInt(160_000_00), label: "VIR RECU" }),
      tx({ accountId: "pea", amountCents: BigInt(-20_000_00), label: "VIR EMIS", flowKindOverride: "EXTERNAL_WITHDRAWAL" }),
      tx({ accountId: "pea", amountCents: BigInt(30_00), label: "Dividende" }),
      // Money moved back out to the user's own current account: still not a pay-in given back.
      tx({ accountId: "pea", amountCents: BigInt(-5_000_00), isInternalTransfer: true, label: "VIR VERS COURANT" }),
    ];
    const [pea] = peaDeposits(rows, accounts, PORTFOLIO).byAccount;
    expect(pea.depositedCents).toBe(BigInt(160_000_00));
    expect(pea.overCeiling).toBe(true);
    expect(pea.remainingCents).toBe(BigInt(0));
  });

  it("does not guess which PEA a pay-in went to when the institution has two", () => {
    const two = [...accounts, { id: "pea2", type: "INVESTMENT", investmentSubtype: "PEA", institutionId: "broker" }];
    const rows = [tx({ isSecuritiesMovement: true, amountCents: BigInt(-100_00), sourceEventType: "PEA_DEPOSIT_DEBIT" })];
    const result = peaDeposits(rows, two, new Set(["pea", "pea2", "cto"]));
    expect(result.unattributedCents).toBe(BigInt(100_00));
    expect(result.byAccount.every((d) => d.depositedCents === BigInt(0) && d.since === null)).toBe(true);
  });
});
