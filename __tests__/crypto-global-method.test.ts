import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import { cryptoGlobalGains, cryptoPortfolioFigures } from "@/lib/domain/crypto-global-method";
import { computeTaxDue, type TaxDueAccount } from "@/lib/domain/tax-due";

const day = (iso: string) => new Date(`${iso}T12:00:00.000Z`);
const eur = (n: number) => BigInt(Math.round(n * 100));

// Bought 10 000 of BTC and 10 000 of ETH. BTC triples: the portfolio is worth 40 000.
const sellBtc = { date: day("2026-03-01"), proceedsCents: eur(30_000), costBasisCents: eur(10_000), portfolioValueBeforeCents: eur(40_000), portfolioCostBeforeCents: eur(20_000) };
// Then all the ETH, worth 12 000, is sold: what is left of the acquisition price is 5 000.
const sellEth = { date: day("2027-02-01"), proceedsCents: eur(12_000), costBasisCents: eur(10_000), portfolioValueBeforeCents: eur(12_000), portfolioCostBeforeCents: eur(10_000) };

describe("cryptoGlobalGains (art. 150 VH bis)", () => {
  it("takes out the portfolio's share of the acquisition price, not the coin's own cost", () => {
    // 30 000 - 20 000 x 30 000 / 40 000 = 15 000 (the coin's own cost would say 20 000).
    expect(cryptoGlobalGains([sellBtc])).toEqual([{ gainCents: eur(15_000), approximate: false }]);
  });

  it("carries what the earlier disposal took out, so a full exit totals proceeds minus purchases", () => {
    const [btc, eth] = cryptoGlobalGains([sellEth, sellBtc].reverse());
    expect(btc.gainCents).toBe(eur(15_000));
    // A = C 10 000 + (10 000 taken by the coin rule - 15 000 by the global one) = 5 000: 12 000 - 5 000.
    expect(eth.gainCents).toBe(eur(7_000));
    expect(btc.gainCents + eth.gainCents).toBe(eur(42_000 - 20_000));
  });

  it("returns the gains in the order it was given them", () => {
    const gains = cryptoGlobalGains([sellEth, sellBtc]);
    expect(gains.map((g) => g.gainCents)).toEqual([eur(7_000), eur(15_000)]);
  });

  it("prices the sales of one sync pass as one disposal, the gain split by proceeds", () => {
    const half = { ...sellBtc, proceedsCents: eur(15_000), costBasisCents: eur(5_000) };
    const gains = cryptoGlobalGains([half, half]);
    expect(gains.map((g) => g.gainCents)).toEqual([eur(7_500), eur(7_500)]);
  });

  it("falls back to the sale's own cost basis without the figures, and says so", () => {
    const old = { date: day("2025-01-01"), proceedsCents: eur(1_000), costBasisCents: eur(400) };
    expect(cryptoGlobalGains([old])).toEqual([{ gainCents: eur(600), approximate: true }]);
    const nonsense = { ...sellBtc, portfolioValueBeforeCents: eur(100) }; // proceeds above the whole portfolio
    expect(cryptoGlobalGains([nonsense])[0].approximate).toBe(true);
  });
});

describe("cryptoPortfolioFigures", () => {
  it("values and costs every position, or gives up on a missing cost basis", () => {
    const btc = { quantity: new Decimal("0.5"), lastPriceCents: eur(60_000), costBasisCents: eur(10_000) };
    const eth = { quantity: new Decimal(10), lastPriceCents: eur(1_000), costBasisCents: eur(10_000) };
    expect(cryptoPortfolioFigures([btc, eth])).toEqual({ valueCents: eur(40_000), costCents: eur(20_000) });
    expect(cryptoPortfolioFigures([btc, { ...eth, costBasisCents: null }])).toBeNull();
    expect(cryptoPortfolioFigures([])).toBeNull();
  });
});

describe("computeTaxDue with crypto under French rules", () => {
  const wallet: TaxDueAccount = { id: "w", type: "CRYPTO", investmentSubtype: null, taxTreatment: "TAXABLE", taxRatePct: 0.314 };
  const opts = (country: string) => ({ country, paidYears: new Set<number>(), now: day("2026-06-01") });

  it("taxes the global-method gain in France", () => {
    const [year] = computeTaxDue([{ accountId: "w", ...sellBtc }], [wallet], opts("FR")).years;
    expect(year.realizedGainCents).toBe(eur(15_000));
    expect(year.taxCents).toBe(eur(4_710)); // 15 000 x 31.4 %
    expect(year.cryptoApproximate).toBe(false);
  });

  it("keeps the sale's own gain elsewhere, and flags a French year it had to approximate", () => {
    expect(computeTaxDue([{ accountId: "w", ...sellBtc }], [wallet], opts("BE")).years[0].realizedGainCents).toBe(eur(20_000));
    const old = { accountId: "w", date: day("2026-01-10"), proceedsCents: eur(1_000), costBasisCents: eur(400) };
    expect(computeTaxDue([old], [wallet], opts("FR")).years[0].cryptoApproximate).toBe(true);
  });
});
