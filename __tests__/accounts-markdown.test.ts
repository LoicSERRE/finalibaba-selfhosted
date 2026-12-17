import { describe, expect, it } from "vitest";
import { buildMarkdown, type ExportStrings } from "@/lib/utils/accounts-markdown";
import { exportFormat } from "@/lib/utils/markdown-export";
import type {
  FiatAccountExport,
  InvestAccountExport,
  RealEstateAccountExport,
  AutomobileAccountExport,
  LoanAccountExport,
  TaxDueExport,
} from "@/lib/domain/accounts-export";

/**
 * The accounts export document.
 *
 * This function had never been tested, and could not be: it lived inside
 * components/shared/export-accounts-button.tsx, which sonar.coverage.exclusions
 * drops wholesale, so it reported no coverage rather than 0%. v2.10.4 moved it
 * to lib/utils, which is the only reason this file can exist.
 *
 * What it pins is what an export actually gets wrong. Not the currency
 * formatting - Intl owns that - but the builder's own decisions: which
 * sections appear, how many decimals a figure is asked for, and above all
 * what an ABSENT value renders as. This repo has already shipped both halves
 * of that last one: a real 0,46 EUR dividend printed as "0 €" in the tax
 * report while the page beside it showed the cents, and the recurring
 * "an absent value rendered as a legitimate zero" pattern the release audit
 * names in its own right.
 */

const S: ExportStrings = {
  title: "TITLE", dataAsOf: (when) => `ASOF:${when}`, cash: "CASH", investments: "INVEST", realEstate: "REALESTATE",
  autos: "AUTOS", loans: "LOANS", balance: "BALANCE", delta: "DELTA", total: "TOTAL",
  gain: "GAIN", tax: "TAX", value: "VALUE", liability: "LIABILITY", equity: "EQUITY",
  purchasePrice: "PURCHASE", currentValue: "CURRENT", netValue: "NETVALUE",
  institution: "INSTITUTION", loanDue: "LOANDUE", colAsset: "ASSET", colIsin: "ISIN",
  colQty: "QTY", colPrice: "PRICE", colValue: "VAL", colPct: "PCT", colGain: "G",
  colTarget: "TGT", amountBorrowed: "BORROWED", remaining: "REMAINING", taeg: "TAEG",
  duration: "DURATION", months: "MONTHS", currentPayment: "PAYMENT", totalCost: "COST",
  projectedEnd: "END", progress: "PROGRESS",
  taxDue: "TAXDUE", taxOfYear: (year) => `TAXOF:${year}`, dueBy: "DUEBY",
  typeLabels: { CHECKING: "Compte courant", INVESTMENT: "Titres", CRYPTO: "Crypto" },
  field: (label, value) => `**${label}** : ${value}`,
};

// The document is built in fr-FR below; expectations go through the same
// formatter rather than literals, so an ICU data change cannot fail a test
// while the code is still right.
const F = exportFormat("fr-FR");
const fmt = (cents: number, decimals = 0) => F.money(cents, decimals);

const FIAT: FiatAccountExport = {
  id: "f1", name: "Courant", institutionName: "LCL", type: "CHECKING",
  balanceCents: 123_456, deltaCents: 0,
};

const HOLDING = {
  ticker: "IE00B4L5Y983", name: "iShares Core MSCI World", quantity: "12.5",
  lastPriceCents: 9_876, valueCents: 123_450, pct: 80,
  costBasisCents: 100_000, gainCents: 23_450, gainPct: 23.45,
  taxCents: 7_363, currency: "EUR", targetPct: 60,
};

const INVEST: InvestAccountExport = {
  id: "i1", name: "PEA", institutionName: "Bourso", type: "INVESTMENT",
  investmentSubtype: "PEA", totalCents: 123_450, gainCents: 23_450, taxCents: 7_363,
  holdings: [HOLDING],
};

function build(over: Partial<{
  fiat: FiatAccountExport[]; invest: InvestAccountExport[];
  realEstate: RealEstateAccountExport[]; automobiles: AutomobileAccountExport[];
  loans: LoanAccountExport[];
}> = {}, strings: ExportStrings = S, intlLocale = "fr-FR") {
  return buildMarkdown(
    over.fiat ?? [], over.invest ?? [], over.realEstate ?? [],
    over.automobiles ?? [], over.loans ?? [], strings, intlLocale
  );
}

describe("section gating", () => {
  it("omits a section entirely rather than printing an empty heading", () => {
    const md = build();
    for (const heading of ["CASH", "INVEST", "REALESTATE", "AUTOS", "LOANS"]) {
      expect(md).not.toContain(`## ${heading}`);
    }
    // The document still exists - a portfolio with nothing in it is a valid
    // export, not an error.
    expect(md).toContain("# TITLE");
  });

  it("prints only the sections that have accounts", () => {
    const md = build({ fiat: [FIAT] });
    expect(md).toContain("## CASH");
    expect(md).not.toContain("## INVEST");
  });
});

describe("an absent value is never rendered as zero", () => {
  it("prints a dash for an unknown holding gain, not 0 EUR", () => {
    const md = build({
      invest: [{ ...INVEST, holdings: [{ ...HOLDING, gainCents: null, gainPct: null }] }],
    });
    const row = md.split("\n").find((l) => l.includes("IE00B4L5Y983"))!;
    expect(row).toContain("| - |");
    expect(row).not.toContain(fmt(0));
  });

  it("prints a dash for an unset rebalancing target, not 0%", () => {
    const md = build({ invest: [{ ...INVEST, holdings: [{ ...HOLDING, targetPct: null }] }] });
    // Asserted on the last cell rather than by searching for "0 %": the
    // weight column next to it legitimately reads "80 %", which contains it.
    const row = md.split("\n").find((l) => l.includes("IE00B4L5Y983"))!;
    expect(row.endsWith("| - |")).toBe(true);
    expect(build({ invest: [INVEST] }).split("\n").find((l) => l.includes("IE00B4L5Y983"))!.endsWith(`| ${F.pct(60)} |`)).toBe(true);
  });

  it("omits the account gain line entirely when the gain is unknown", () => {
    const md = build({ invest: [{ ...INVEST, gainCents: null }] });
    expect(md).not.toContain("**GAIN**");
    // The total is still stated - only the unknown figure disappears.
    expect(md).toContain(`**TOTAL** : ${fmt(123_450)}`);
  });
});

describe("figures that are zero, which is not the same thing", () => {
  it("omits the delta line when a balance did not move", () => {
    expect(build({ fiat: [FIAT] })).not.toContain("**DELTA**");
  });

  it("prints the delta with an explicit plus when it did", () => {
    const md = build({ fiat: [{ ...FIAT, deltaCents: 5_000 }] });
    expect(md).toContain(`**DELTA** : ${F.signedMoney(5_000)}`);
    expect(F.signedMoney(5_000).startsWith("+")).toBe(true);
  });

  it("prints a negative delta without inventing a sign", () => {
    const md = build({ fiat: [{ ...FIAT, deltaCents: -5_000 }] });
    expect(md).toContain(`**DELTA** : ${fmt(-5_000)}`);
    expect(md).not.toContain("+-");
  });

  it("omits tax when none is owed rather than printing -0 EUR", () => {
    const md = build({ invest: [{ ...INVEST, taxCents: 0 }] });
    expect(md).not.toContain("**TAX**");
    expect(md).not.toContain(`-${fmt(0)}`);
  });
});

describe("decimals", () => {
  it("asks for cents on a unit price and not on a total", () => {
    // The bug this guards against is one this repo has already shipped: a real
    // 0,46 EUR figure printed as "0 €" because the export took fmt's 0-decimal
    // default while the screen beside it showed two.
    const md = build({ invest: [{ ...INVEST, holdings: [{ ...HOLDING, lastPriceCents: 46 }] }] });
    const row = md.split("\n").find((l) => l.includes("IE00B4L5Y983"))!;
    expect(row).toContain(fmt(46, 2));
    expect(fmt(46, 2)).not.toEqual(fmt(46));
  });
});

describe("labels and fallbacks", () => {
  it("falls back to the ticker when a holding has no name", () => {
    const md = build({ invest: [{ ...INVEST, holdings: [{ ...HOLDING, name: null }] }] });
    const row = md.split("\n").find((l) => l.includes("IE00B4L5Y983"))!;
    expect(row).toContain("| IE00B4L5Y983 | IE00B4L5Y983 |");
  });

  it("marks a foreign-currency holding and leaves a euro one unmarked", () => {
    const usd = build({ invest: [{ ...INVEST, holdings: [{ ...HOLDING, currency: "USD" }] }] });
    expect(usd).toContain("· USD |");
    expect(build({ invest: [INVEST] })).not.toContain("· EUR |");
  });

  it("falls back to the raw type when no label was translated for it", () => {
    const md = build({ fiat: [{ ...FIAT, type: "MEAL_VOUCHER" }] });
    expect(md).toContain("MEAL_VOUCHER");
  });

  it("appends the wrapper subtype for securities but never for crypto", () => {
    expect(build({ invest: [{ ...INVEST, name: "Mon portefeuille" }] })).toContain(
      "### Bourso · Titres · PEA - Mon portefeuille"
    );
    const crypto = build({
      invest: [{ ...INVEST, name: "Wallet", type: "CRYPTO", investmentSubtype: "PEA" }],
    });
    expect(crypto).toContain("### Bourso · Crypto - Wallet");
  });

  // The Trade Republic sync names its accounts "PEA", "CTO" and "Crypto" -
  // the very qualifiers the heading appends - which printed "PEA - PEA".
  it("does not repeat a type or subtype the account name already says", () => {
    expect(build({ invest: [INVEST] })).toContain("### Bourso · Titres - PEA\n");
    expect(build({ invest: [{ ...INVEST, name: "Mon pea" }] })).toContain("### Bourso · Titres - Mon pea\n");
    const crypto = build({ invest: [{ ...INVEST, name: "Crypto", type: "CRYPTO", investmentSubtype: null }] });
    expect(crypto).toContain("### Bourso - Crypto\n");
    expect(build({ fiat: [{ ...FIAT, name: "Compte courant" }] })).toContain("### LCL - Compte courant\n");
  });

  it("only drops a qualifier the name says as a whole word", () => {
    // "PEA" inside "PEAGE" is not the wrapper.
    expect(build({ invest: [{ ...INVEST, name: "PEAGE" }] })).toContain("### Bourso · Titres · PEA - PEAGE\n");
  });
});

describe("real estate and automobiles", () => {
  const HOUSE: RealEstateAccountExport = {
    id: "r1", name: "Appartement", institutionName: "-",
    valueCents: 30_000_000, liabilityCents: 0, equityCents: 30_000_000, ltv: 0,
  };

  it("hides liability, equity and LTV for a property owned outright", () => {
    const md = build({ realEstate: [HOUSE] });
    expect(md).toContain(`**VALUE** : ${fmt(30_000_000)}`);
    expect(md).not.toContain("**LIABILITY**");
    expect(md).not.toContain("**LTV**");
  });

  it("shows them as soon as something is owed", () => {
    const md = build({
      realEstate: [{ ...HOUSE, liabilityCents: 20_000_000, equityCents: 10_000_000, ltv: 67 }],
    });
    expect(md).toContain("**LIABILITY**");
    expect(md).toContain(`**LTV** : ${F.pct(67)}`);
  });

  it("omits a purchase price nobody entered", () => {
    const car: AutomobileAccountExport = {
      id: "a1", name: "Voiture", institutionName: "-", valueCents: 1_000_000,
      purchasePriceCents: 0, liabilityCents: 0, equityCents: 1_000_000,
      depreciationCents: null, depreciationPct: null,
    };
    const md = build({ automobiles: [car] });
    expect(md).not.toContain("**PURCHASE**");
    expect(md).toContain("**CURRENT**");
  });
});

describe("loans", () => {
  const LOAN: LoanAccountExport = {
    id: "l1", name: "Prêt immo", institutionName: "LCL",
    amountBorrowedCents: 20_000_000, remainingCapitalCents: 15_000_000,
    taeg: 1.9, durationMonths: 240, currentPaymentCents: 95_000,
    totalCostCents: 2_800_000, progressPct: 25, projectedEnd: "mars 2044",
  };

  it("states every figure a loan is judged on", () => {
    const md = build({ loans: [LOAN] });
    for (const expected of [
      `**BORROWED** : ${fmt(20_000_000)}`,
      `**REMAINING** : ${fmt(15_000_000)}`,
      `**TAEG** : ${F.pct(1.9, 2)}`, // a rate is quoted to the hundredth: "1,90 %"
      "**DURATION** : 240 MONTHS",
      `**PAYMENT** : ${fmt(95_000)}`,
      `**COST** : ${fmt(2_800_000)}`,
      "**END** : mars 2044",
      `**PROGRESS** : ${F.pct(25)}`,
    ]) {
      expect(md).toContain(expected);
    }
  });
});

// Until v2.12.5 the labels followed the UI language while every figure stayed
// fr-FR, and the date came from the browser rather than the app.
describe("an English export is English throughout", () => {
  const EN: ExportStrings = { ...S, field: (label, value) => `**${label}**: ${value}` };
  const md = build({
    fiat: [{ ...FIAT, deltaCents: -5_000 }],
    invest: [{ ...INVEST, name: "Mon portefeuille" }],
    loans: [{
      id: "l1", name: "Mortgage", institutionName: "LCL",
      amountBorrowedCents: 20_000_000, remainingCapitalCents: 15_000_000,
      taeg: 1.9, durationMonths: 240, currentPaymentCents: 95_000,
      totalCostCents: 2_800_000, progressPct: 25, projectedEnd: "March 2044",
    }],
  }, EN, "en-US");

  it("formats amounts, percentages and quantities the English way", () => {
    expect(md).toContain("**BALANCE**: €1,235");
    expect(md).toContain("**DELTA**: -€50");
    expect(md).toContain("**TAEG**: 1.90%");
    expect(md).toContain("**PROGRESS**: 25%");
    const row = md.split("\n").find((l) => l.includes("IE00B4L5Y983"))!;
    expect(row).toContain("| 12.5 | €98.76 | €1,235 | 80% | +€235 (+23.4%) | 60% |");
  });

  it("dates the document in the app's language", () => {
    const today = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "long", year: "numeric" }).format(new Date());
    expect(md.split("\n")[0]).toBe(`# TITLE - ${today}`);
  });

  it("never leaves a French figure or separator behind", () => {
    expect(md).not.toMatch(/\d,\d{2} ?€|\d €| %|\*\* :/);
  });

  it("formats the same holding the French way in a French export", () => {
    const fr = build({ invest: [{ ...INVEST, name: "Mon portefeuille" }] });
    const row = fr.split("\n").find((l) => l.includes("IE00B4L5Y983"))!;
    expect(row).toContain(`| ${F.quantity("12.5")} | ${fmt(9_876, 2)} |`);
    expect(F.quantity("12.5")).toBe("12,5");
    expect(row).toContain(`(${F.signedPct(23.45, 1)})`);
  });
});

// v2.24: both exports print when their data was last recorded, so two files
// can be checked against the same instant.
describe("the data-as-of line", () => {
  const plain = (md: string) => md.replaceAll(/[\u00a0\u202f]/g, " ");

  it("comes right under the title, and only when there is an instant to name", () => {
    const md = buildMarkdown([], [], [], [], [], S, "fr-FR", "2026-12-17T13:05:00.000Z");
    const lines = plain(md).split("\n");
    expect(lines[0]).toMatch(/^# TITLE - /);
    expect(lines[2]).toMatch(/^> ASOF:17 décembre 2026 (à )?\d{2}:05$/);
    expect(build()).not.toContain("ASOF");
  });

  it("is the very line the analytics export prints for the same instant", async () => {
    const { buildMarkdown: buildAnalytics } = await import("@/lib/utils/analytics-markdown");
    const asOf = "2026-12-17T13:05:00.000Z";
    const accounts = buildMarkdown([], [], [], [], [], S, "fr-FR", asOf).split("\n")[2];
    const strings = new Proxy({}, { get: (_t, p) => (p === "dataAsOf" ? (w: string) => `ASOF:${w}` : String(p)) });
    const analytics = buildAnalytics({} as never, new Set(), strings as never, "fr-FR", asOf).split("\n")[2];
    expect(analytics).toBe(accounts);
  });
});

// v2.25: tax on realised gains still owed is a debt, listed after the loans.
describe("tax due", () => {
  const taxDue: TaxDueExport[] = [{ year: 2026, taxCents: 41_250, dueDate: "2027-09-15T12:00:00.000Z" }];
  const withTax = (rows = taxDue) => buildMarkdown([], [], [], [], [], S, "fr-FR", null, rows);

  it("lists each year's tax still owed with the day it falls due", () => {
    const md = withTax();
    expect(md).toContain("## TAXDUE");
    expect(md).toContain(`- **TAXOF:2026** : ${fmt(41_250, 2)}  ·  **DUEBY** : ${F.shortDate(new Date("2027-09-15T12:00:00.000Z"))}`);
  });

  it("comes after the loans, the other debts", () => {
    const loan: LoanAccountExport = {
      id: "l1", name: "Prêt", institutionName: "LCL", amountBorrowedCents: 1_000_000, remainingCapitalCents: 500_000,
      taeg: 2, durationMonths: 120, currentPaymentCents: 10_000, totalCostCents: 100_000, progressPct: 50, projectedEnd: "2030",
    };
    const md = buildMarkdown([], [], [], [], [loan], S, "fr-FR", null, taxDue);
    expect(md.indexOf("## TAXDUE")).toBeGreaterThan(md.indexOf("## LOANS"));
  });

  it("prints no due date outside France, and no section when nothing is owed", () => {
    expect(withTax([{ year: 2026, taxCents: 100, dueDate: null }])).not.toContain("DUEBY");
    expect(withTax([])).not.toContain("TAXDUE");
    expect(buildMarkdown([], [], [], [], [], S, "fr-FR")).not.toContain("TAXDUE");
  });
});
