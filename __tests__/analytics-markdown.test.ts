import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Decimal from "decimal.js";
import { buildMarkdown, type Section, type AnalyticsExportStrings } from "@/lib/utils/analytics-markdown";
import { buildAnalyticsExport } from "@/lib/domain/analytics-export";
import { computeAnalytics, type AnalyticsInput } from "@/lib/domain/analytics";
import type { AnalyticsExportData } from "@/lib/domain/analytics-export";
import { INPUT_WITH_MARKET_DATA } from "@/__tests__/fixtures/awkward-portfolio";

/**
 * The analytics export document, at 52 cyclomatic complexity the second most
 * complex function in this repository and, until v2.10.4 moved it out of
 * components/, one that nothing could measure or reach.
 *
 * Its whole job is ten independent sections behind a DOUBLE gate: the user
 * ticked it, AND there is something to say. Getting either half wrong is
 * silent - an export is downloaded, not watched - so that pairing is what
 * these pin, along with the absent-versus-zero distinction this repo keeps
 * re-learning.
 *
 * The fixture is a real computeAnalytics result pushed through the real
 * buildAnalyticsExport rather than a hand-written payload, so a field that
 * changes shape upstream breaks these too instead of drifting past them.
 */

const ALL: Section[] = [
  "resume", "allocation", "performance", "dividendes", "revenusReels",
  "benchmark", "radar", "topActifs", "financement", "historique",
];

/** v2.25's parameterised strings, echoed the same way as those below. */
const V225_ECHOES: Record<string, (arg: unknown) => string> = {
  xirrShortSuffix: (days) => `:SHORT:${days}`,
  investedLine: (p) => `INVESTED:${JSON.stringify(p)}`,
  peaDepositsLine: (p) => `PEADEPOSITS:${JSON.stringify(p)}`,
  peaOverCeilingLine: (p) => `PEAOVER:${JSON.stringify(p)}`,
  realizedHeading: (year) => `REALIZEDHEADING:${year}`,
  colRealizedYear: (year) => `COLREALIZEDYEAR:${year}`,
  colTwrWindow: (p) => `COLTWR:${JSON.stringify(p)}`,
};

/** Every string is its own key, so an assertion names what it is looking at. */
const S = new Proxy({} as AnalyticsExportStrings, {
  get(_t, prop: string) {
    // Every parameterised string, echoed with its arguments so a test can see
    // both that it was called and what it was handed.
    if (prop === "summaryLine") return (p: Record<string, string>) => `SUMMARYLINE:${JSON.stringify(p)}`;
    if (prop === "passiveLine") return (p: Record<string, string>) => `PASSIVELINE:${JSON.stringify(p)}`;
    if (prop === "goalFmt") return (amount: string, pct: string) => `GOALFMT:${amount}:${pct}`;
    if (prop === "cagrSuffix") return (cagr: string) => `CAGRSUFFIX:${cagr}`;
    if (prop === "gainsBreakdownLine") return (p: Record<string, string | number>) => `GAINSBREAKDOWN:${JSON.stringify(p)}`;
    if (prop === "passiveMissingRates") return (p: { count: number }) => `MISSINGRATES:${p.count}`;
    if (prop === "passiveWeightedRate") return (p: { rate: string }) => `WEIGHTEDRATE:${p.rate}`;
    if (prop === "passiveYearEndEstimate") return (p: { amount: string }) => `YEAREND:${p.amount}`;
    if (prop === "twrLine") return (p: Record<string, string>) => `TWR:${JSON.stringify(p)}`;
    if (prop === "twrAnnualSuffix") return (annual: string) => `:ANNUAL:${annual}`;
    if (prop === "xirrLine") return (rate: string) => `XIRR:${rate}`;
    if (prop in V225_ECHOES) return V225_ECHOES[prop];
    if (prop === "sameFlowsHeading") return (since: string) => `SAMEFLOWS:${since}`;
    if (prop === "yearChangeFromMonth") return (month: string) => `FROMMONTH:${month}`;
    if (prop === "dataAsOf") return (when: string) => `DATAASOF:${when}`;
    return prop.toUpperCase();
  },
});

function analyticsResult(over: Partial<AnalyticsInput> = {}) {
  const settings: AnalyticsInput["settings"] = {
    salaryNetCents: BigInt(3_000_00),
    monthlyExpensesCents: BigInt(1_500_00),
    monthlySavedCents: BigInt(500_00),
    taxRatePea: 0.172,
    taxRateCto: 0.314,
  };
  return computeAnalytics({
    accounts: [
      {
        id: "cto", name: "CTO", type: "INVESTMENT", investmentSubtype: "CTO",
        investmentStartDate: new Date("2024-01-01T00:00:00.000Z"),
        taxTreatment: "TAXABLE", taxRatePct: 0.3, dividendsAlreadyNet: false,
        interestRatePct: null, manualValueCents: null, liabilityCents: null,
        syncId: null, loanAmountCents: null, loanTaeg: null, loanDurationMonths: null,
        loanDeferralMonths: null, loanStartDate: null,
        institution: { name: "Trade Republic" },
        holdings: [{
          ticker: "US0378331005", name: "Apple", quantity: new Decimal(10),
          lastPriceCents: BigInt(200_00), costBasisCents: BigInt(100_00),
        }],
        history: [],
      },
    ],
    allBalances: [],
    settings,
    goals: [{ id: "g1", name: "Patrimoine", targetCents: BigInt(500_000_00), targetDate: null, accountId: null }],
    yfData: {},
    incomeEventsYtd: [{ type: "DIVIDEND", amountCents: BigInt(100_00), taxWithheldCents: BigInt(10_00) }],
    msciWorldHistory: [
      { date: new Date("2024-01-01T00:00:00.000Z"), close: 100 },
      { date: new Date("2026-07-28T00:00:00.000Z"), close: 120 },
    ],
    sp500History: [],
    cac40History: [],
    intlLocale: "fr-FR",
    now: new Date("2026-07-28T12:00:00.000Z"),
    ...over,
  });
}

function payload(over: Partial<AnalyticsInput> = {}): AnalyticsExportData {
  return buildAnalyticsExport(analyticsResult(over), { investments: "Investissements" }, { INVESTMENT: "Titres" });
}

function build(sections: Section[], data: AnalyticsExportData = payload()) {
  return buildMarkdown(data, new Set(sections), S, "fr-FR");
}

describe("the user's section choice is honoured", () => {
  it("prints nothing but the title when nothing is selected", () => {
    const md = build([]);
    expect(md).toContain("TITLE");
    for (const heading of ["SUMMARY", "ALLOCATION", "PERFORMANCE", "TOPASSETS", "HISTORY"]) {
      expect(md).not.toContain(`## ${heading}`);
    }
  });

  it("prints one section when one is selected, and not its neighbours", () => {
    const md = build(["resume"]);
    expect(md).toContain("## SUMMARY");
    expect(md).not.toContain("## ALLOCATION");
    expect(md).not.toContain("## TOPASSETS");
  });

  it("never invents a section the caller did not ask for", () => {
    const md = build(["allocation"]);
    expect(md).not.toContain("## SUMMARY");
  });
});

describe("a selected section with nothing to say prints nothing", () => {
  it("drops the allocation heading when there are no slices", () => {
    const data = { ...payload(), allocationSlices: [] };
    expect(build(["allocation"], data)).not.toContain("## ALLOCATION");
  });

  it("drops performance, top assets, financing and history the same way", () => {
    const data = {
      ...payload(),
      investPerfRows: [], topAssets: [], debtAccounts: [], performanceRows: [],
    };
    const md = build(ALL, data);
    for (const heading of ["PERFORMANCE", "TOPASSETS", "FINANCING", "HISTORY"]) {
      expect(md).not.toContain(`## ${heading}`);
    }
  });

  it("drops the passive-income section when the estimate is zero", () => {
    const data = { ...payload(), annualPassiveCents: 0 };
    expect(build(["dividendes"], data)).not.toContain("## PASSIVE");
  });

  it("drops the real-income section when nothing was actually received", () => {
    const data = { ...payload(), realYtdPassiveNetCents: 0 };
    expect(build(["revenusReels"], data)).not.toContain("## REALINCOME");
  });

  it("drops the benchmark section when no index could be fetched", () => {
    const data = payload({ msciWorldHistory: [], sp500History: [], cac40History: [] });
    expect(data.investReturns.benchmarks?.msciWorld ?? null).toBeNull();
    expect(build(["benchmark"], data)).not.toContain("## BENCHMARK");
  });
});

// The Trade Republic sync names its accounts "PEA" / "CTO" after the subtype
// the export appends, which printed "PEA (PEA)" in two tables.
describe("an account name is never followed by the subtype it already says", () => {
  const rowsOf = (md: string) => md.split("\n").filter((l) => l.startsWith("| "));

  it("drops the subtype suffix when the name is the subtype", () => {
    const base = payload();
    const data = {
      ...base,
      investPerfRows: [{ ...base.investPerfRows[0], name: "PEA", subtype: "PEA" }],
      topAssets: [{ ...base.topAssets[0], name: "Mon pea", subtype: "PEA" }],
    };
    const md = build(["performance", "topActifs"], data);
    expect(rowsOf(md).some((r) => r.startsWith("| PEA | "))).toBe(true);
    expect(rowsOf(md).some((r) => r.startsWith("| Mon pea | "))).toBe(true);
    expect(md).not.toContain("(PEA)");
  });

  it("keeps it when the name does not say which wrapper the account is", () => {
    const base = payload();
    const data = { ...base, investPerfRows: [{ ...base.investPerfRows[0], name: "Bourso", subtype: "PEA" }] };
    expect(build(["performance"], data)).toContain("| Bourso (PEA) | ");
  });
});

describe("an absent value is never rendered as zero", () => {
  it("prints a dash for a top asset whose gain and tax are unknown", () => {
    const base = payload();
    const data = {
      ...base,
      topAssets: [{ ...base.topAssets[0], gainCents: null, taxCents: null }],
    };
    const rows = build(["topActifs"], data)
      .split("\n")
      .filter((l) => l.startsWith("|") && !l.includes("---") && !l.includes("COLASSET"));
    expect(rows).not.toHaveLength(0);
    expect(rows.every((r) => r.includes("| - |"))).toBe(true);
  });

  it("prints a zero tax as a real figure, and a positive one as a deduction", () => {
    // The nested ternary this was written from reads: unknown -> "-",
    // positive -> "-X", otherwise -> 0. All three branches are distinct and
    // only one of them means "nothing owed".
    const base = payload();
    const zero = build(["topActifs"], { ...base, topAssets: [{ ...base.topAssets[0], taxCents: 0 }] });
    const owed = build(["topActifs"], { ...base, topAssets: [{ ...base.topAssets[0], taxCents: 12_34 }] });
    expect(zero).not.toContain("| - |");
    expect(owed).toMatch(/\|\s-\d/);
  });
});

describe("the whole document", () => {
  it("renders every section together without throwing", () => {
    const md = build(ALL);
    expect(md).toContain("## SUMMARY");
    expect(md.length).toBeGreaterThan(200);
  });

  it("is deterministic for the same input", () => {
    expect(build(ALL)).toEqual(build(ALL));
  });
});

// Characterization, not specification: the WHOLE document, byte for byte,
// recorded before the v2.11 complexity split of buildMarkdown. The tests above
// pin properties; these notice any change at all. Three data shapes, because
// most of the branching is "is there anything to say" - a rich portfolio, the
// small one above, and one with no salary, savings or expenses declared.
describe("the whole document, pinned (characterization)", () => {
  beforeEach(() => {
    // The title carries today's date.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-28T12:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const rich = () =>
    buildAnalyticsExport(computeAnalytics(INPUT_WITH_MARKET_DATA), { investments: "Investissements" }, { INVESTMENT: "Titres" });
  const undeclared = () =>
    payload({
      settings: {
        salaryNetCents: BigInt(0),
        monthlyExpensesCents: BigInt(0),
        monthlySavedCents: BigInt(0),
        taxRatePea: 0.172,
        taxRateCto: 0.314,
      },
    });

  it.each([
    ["rich portfolio", rich],
    ["small portfolio", () => payload()],
    ["nothing declared", undeclared],
  ])("every section together - %s", (_name, data) => {
    expect(build(ALL, data())).toMatchSnapshot();
  });

  it.each(ALL)("section %s on its own - rich portfolio", (section) => {
    expect(build([section], rich())).toMatchSnapshot();
  });
});

// v2.20: the own-funds runway is a row only when a loan's money is flagged
// as still on the user's accounts.
describe("own-funds runway row", () => {
  it("prints it, with what was taken out, only when there is one", () => {
    const withLoan = build(["resume"], { ...payload(), ownFundsRunwayMonths: 6.55, borrowedFundsHeldCents: 5099_00 });
    const row = withLoan.split("\n").find((l) => l.startsWith("| OWNFUNDSRUNWAY |"));
    expect(row).toMatch(/\| OWNFUNDSRUNWAY \| 6 MONTHS \(.*5\s?099.*\) \|/);
    expect(build(["resume"])).not.toContain("OWNFUNDSRUNWAY");
  });
});

// v2.20: the year's change is a summary row whenever the history reaches it.
describe("year change row", () => {
  it("prints the change since the start of the year, and nothing without it", () => {
    const md = build(["resume"], { ...payload(), yearChange: { startMonth: "2025-12", startCents: 50_000_00, endCents: 59_712_00 } });
    expect(md.split("\n").find((l) => l.startsWith("| YEARCHANGE |"))).toMatch(/\+\s?9\s?712/);
    expect(build(["resume"], { ...payload(), yearChange: null })).not.toContain("YEARCHANGE");
  });
});

describe("realised gains in the performance section", () => {
  /** Intl separates thousands and the currency with no-break spaces. */
  const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");
  const sale = (date: string) => ({
    accountId: "cto", date: new Date(date), proceedsCents: BigInt(550_00), costBasisCents: BigInt(500_00),
  });

  it("adds the latent/realised breakdown once something was sold", () => {
    const md = plain(build(["performance"], payload({ sales: [sale("2026-03-02T12:00:00.000Z")] })));
    const line = md.split("\n").find((l) => l.startsWith("GAINSBREAKDOWN:"));
    expect(line).toBeDefined();
    expect(JSON.parse(line!.slice("GAINSBREAKDOWN:".length))).toEqual({
      latent: "+1 900 €", realized: "+50 €", realizedYear: "+50 €", year: 2026, heldCost: "100 €",
    });
  });

  it("counts a previous year's sale in the total, not in this year's figure", () => {
    const md = plain(build(["performance"], payload({ sales: [sale("2025-11-03T12:00:00.000Z")] })));
    expect(md).toContain('"realized":"+50 €","realizedYear":"+0 €","year":2026');
  });

  it("reports the net amount invested and the gross gain including what was realised", () => {
    const md = plain(build(["performance"], payload({ sales: [sale("2026-03-02T12:00:00.000Z")] })));
    expect(md).toContain('"invested":"50 €","value":"2 000 €","gain":"+1 950 €"');
  });

  it("prints no breakdown when nothing was ever sold", () => {
    expect(build(["performance"])).not.toContain("GAINSBREAKDOWN");
  });
});

// v2.24: TWR, XIRR and the indices fed the same flows. Existing lines are
// never reworded; the new figures only ever add lines.
describe("the returns lines (v2.24)", () => {
  const at = (iso: string) => new Date(`${iso}T12:00:00.000Z`);
  const withHistory = () =>
    payload({
      allBalances: [
        { accountId: "cto", recordedAt: at("2024-01-01"), balanceCents: BigInt(1_000_00) },
        { accountId: "cto", recordedAt: at("2025-01-01"), balanceCents: BigInt(1_600_00) },
        { accountId: "cto", recordedAt: at("2026-07-28"), balanceCents: BigInt(2_000_00) },
      ],
      // 500 put in on 1 Jan 2025, after a +10 % year.
      investmentFlows: [{ date: at("2025-01-01"), amountCents: BigInt(500_00) }],
    });
  const lines = (md: string) => md.split("\n");
  /** French formatting puts no-break spaces in amounts and before "%". */
  const plain = (md: string) => md.replaceAll(/[\u00a0\u202f]/g, " ");

  it("prints the TWR, with its annual rate past a year", () => {
    const md = plain(build(["performance"], withHistory()));
    // (1 600 - 500) / 1 000 = +10 %, then 2 000 / 1 600 = +25 %: +37.5 % in all.
    expect(md).toMatch(/TWR:\{"since":"1 janv\. 2024","cumulative":"\+37,5 %"\}:ANNUAL:\+13,/);
  });

  // v2.25: the money invested is the window's opening value plus the
  // external flows since, the base the XIRR also starts from.
  it("prints the money invested: the opening value, then the external flows since", () => {
    expect(plain(build(["performance"], withHistory()))).toContain(
      'INVESTED:{"since":"1 janv. 2024","invested":"1 500 €","opening":"1 000 €","flows":"+500 €"}',
    );
  });

  it("gives the XIRR from that base, and says how short the window is under a year", () => {
    const md = plain(build(["performance"], withHistory()));
    expect(md).toMatch(/^XIRR:\+\d+,\d %$/m);
    // The fixture's today is 28 July 2026: 208 days since 1 January.
    const recent = payload({
      allBalances: [
        { accountId: "cto", recordedAt: at("2026-01-01"), balanceCents: BigInt(1_000_00) },
        { accountId: "cto", recordedAt: at("2026-07-28"), balanceCents: BigInt(2_000_00) },
      ],
    });
    expect(plain(build(["performance"], recent))).toMatch(/^XIRR:[^\n]*:SHORT:208$/m);
  });

  it("states each index's measure in its column header: the TWR, and the same flows' end value", () => {
    const md = plain(build(["benchmark"], withHistory()));
    const header = md.split("\n").find((l) => l.startsWith("| INDICATOR |"));
    expect(header).toContain('| COLTWR:{"since":"1 janv. 2024","until":"');
    expect(header).toMatch(/\| COLSIMULATEDVALUE \|$/);
    // One table: no CAGR row left from before v2.25.
    expect(md).not.toContain("CAGR");
  });
  it("runs the index with the same money: the starting value, then the flow at that day's close", () => {
    const md = plain(build(["benchmark"], withHistory()));
    expect(md).toContain("SAMEFLOWS:1 janv. 2024");
    expect(md).toMatch(/\| YOURPORTFOLIO \| \*\*\+37,5 %\*\* \| 2 000 € \|/);
    // 1 000 at 100, then 500 at 100 (the closest earlier close): 15 units at 120.
    expect(md).toContain("| MSCIWORLD | +20,0 % | 1 800 € |");
  });

  it("only adds lines: every line of the same export without them is still there, in order", () => {
    const full = withHistory();
    const without = { ...full, investReturns: { twr: null, xirr: { status: "none" as const }, endValueCents: 0, benchmarks: null } };
    const all = lines(build(ALL, full));
    let i = 0;
    for (const line of lines(build(ALL, without))) {
      while (i < all.length && all[i] !== line) i++;
      expect(i, `missing or reordered: ${line}`).toBeLessThan(all.length);
      i++;
    }
    expect(all.length).toBeGreaterThan(lines(build(ALL, without)).length);
  });
});

// v2.24, lot 5: rows added to the summary, never in place of one.
describe("the lot 5 summary rows (v2.24)", () => {
  const row = (md: string, key: string) => md.split("\n").filter((l) => l.startsWith(`| ${key} |`));
  const car = {
    id: "car", name: "Voiture", type: "AUTOMOBILE", investmentSubtype: null, investmentStartDate: null,
    taxTreatment: "TAXABLE" as const, taxRatePct: null, dividendsAlreadyNet: false, interestRatePct: null,
    manualValueCents: BigInt(8_000_00), liabilityCents: BigInt(3_000_00), syncId: null, loanAmountCents: null,
    loanTaeg: null, loanDurationMonths: null, loanDeferralMonths: null, loanStartDate: null,
    institution: null, holdings: [], history: [],
  };

  it("says where the year's change starts: 1 January, or the first month there is", () => {
    const fromDec = build(["resume"], { ...payload(), yearChange: { startMonth: "2025-12", startCents: 1, endCents: 2 } });
    expect(row(fromDec, "YEARCHANGESTART")).toEqual(["| YEARCHANGESTART | YEARCHANGEFROMJANUARY |"]);
    const fromMarch = build(["resume"], { ...payload(), yearChange: { startMonth: "2026-03", startCents: 1, endCents: 2 } });
    expect(row(fromMarch, "YEARCHANGESTART")).toEqual(["| YEARCHANGESTART | FROMMONTH:mars 2026 |"]);
    expect(build(["resume"], { ...payload(), yearChange: null })).not.toContain("YEARCHANGESTART");
  });

  it("prints the cash the runway divides, beside the savings it used to", () => {
    const md = build(["resume"], { ...payload(), runwayMonths: 4, savingsCents: 1_000_00, liquidCents: 6_000_00 });
    expect(row(md, "LIQUIDAVAILABLE")[0]).toMatch(/6\s?000/);
    expect(row(md, "SAVINGSAVAILABLE")).toHaveLength(1);
  });

  it("prints the financial net worth only when there is a car, and says which goal tracks it", () => {
    expect(build(["resume"])).not.toContain("FINANCIALNETWORTH");
    const goals = [{ id: "g2", name: "Financier", targetCents: BigInt(10_000_00), targetDate: null, accountId: null, basis: "FINANCIAL" }];
    const md = build(["resume"], payload({ accounts: [ctoAccount(), car], goals }));
    // 2 000 of holdings for 100 paid: 0.3 x 1 900 = 570 of latent tax off,
    // and the car (8 000 less its 3 000 loan) left out.
    expect(row(md, "FINANCIALNETWORTH")[0].replaceAll(/[\u00a0\u202f]/g, " ")).toBe("| FINANCIALNETWORTH | 1 430 € |");
    expect(row(md, "GOALBASIS - Financier")).toEqual(["| GOALBASIS - Financier | FINANCIALNETWORTH |"]);
  });
});

function ctoAccount() {
  return {
    id: "cto", name: "CTO", type: "INVESTMENT", investmentSubtype: "CTO",
    investmentStartDate: new Date("2024-01-01T00:00:00.000Z"),
    taxTreatment: "TAXABLE" as const, taxRatePct: 0.3, dividendsAlreadyNet: false,
    interestRatePct: null, manualValueCents: null, liabilityCents: null,
    syncId: null, loanAmountCents: null, loanTaeg: null, loanDurationMonths: null,
    loanDeferralMonths: null, loanStartDate: null,
    institution: { name: "Trade Republic" },
    holdings: [{
      ticker: "US0378331005", name: "Apple", quantity: new Decimal(10),
      lastPriceCents: BigInt(200_00), costBasisCents: BigInt(100_00),
    }],
    history: [],
  };
}

// v2.25: each account's realised gains, the PEA pay-ins and when the tax falls due.
describe("the v2.25 export lines", () => {
  const plain = (text: string) => text.replaceAll(/[\u00a0\u202f]/g, " ");
  /** The fixture's today is in 2026. */
  const year = 2026;
  const sale = (date: string) => ({
    accountId: "cto", date: new Date(date), proceedsCents: BigInt(550_00), costBasisCents: BigInt(500_00),
  });

  it("lists the realised gain per account, this year's beside every year's", () => {
    const md = plain(build(["performance"], payload({
      sales: [sale(`${year}-03-02T12:00:00.000Z`), sale(`${year - 1}-03-02T12:00:00.000Z`)],
    })));
    expect(md).toContain(`REALIZEDHEADING:${year}`);
    expect(md).toContain(`| COLACCOUNT | COLREALIZEDYEAR:${year} | COLREALIZEDTOTAL |`);
    expect(md).toMatch(/\| CTO[^|]* \| \+50 € \| \+100 € \|/);
  });

  it("prints no realised gains table when nothing was sold", () => {
    expect(build(["performance"])).not.toContain("REALIZEDHEADING");
  });

  it("prints each PEA's pay-ins against the ceiling, and says when it is over", () => {
    const pea = { name: "PEA", depositedCents: 20_000_00, remainingCents: 130_000_00, ceilingCents: 150_000_00, overCeiling: false, since: "2024-02-01T12:00:00.000Z" };
    const over = { ...pea, name: "PEA 2", depositedCents: 151_000_00, remainingCents: 0, overCeiling: true };
    const md = plain(build(["performance"], { ...payload(), peaDeposits: [pea, over] }));
    expect(md).toContain('PEADEPOSITS:{"name":"PEA","deposited":"20 000 €","ceiling":"150 000 €","remaining":"130 000 €","since":"1 févr. 2024"}');
    expect(md).toContain('PEAOVER:{"name":"PEA 2","deposited":"151 000 €","ceiling":"150 000 €"}');
  });

  it("carries the earliest unpaid due date into the export, as the day it names", () => {
    const data = payload({ sales: [sale(`${year}-03-02T12:00:00.000Z`)], taxContext: { country: "FR", paidYears: new Set() } });
    expect(data.unsettledTaxDue).toBeGreaterThan(0);
    expect(data.taxDueBy).toBe(`${year + 1}-09-30T12:00:00.000Z`);
    const paid = payload({ sales: [sale(`${year}-03-02T12:00:00.000Z`)], taxContext: { country: "FR", paidYears: new Set([year]) } });
    expect(paid.taxDueBy).toBeNull();
  });

  it("dates the tax owed by the day it names, whatever the reader's time zone", () => {
    const data = { ...payload(), unsettledTaxDue: 100_00, taxDueBy: "2027-09-30T12:00:00.000Z" };
    const rows = build(["resume"], data).split("\n").filter((l) => l.startsWith("| TAXDUEBY |"));
    expect(rows.map(plain)).toEqual(["| TAXDUEBY | 30 sept. 2027 |"]);
    // The amount to the cent: it is what will be debited.
    expect(build(["resume"], { ...data, unsettledTaxDue: 123_45 }).split("\n").filter((l) => l.startsWith("| TAXDUE |")).map(plain))
      .toEqual(["| TAXDUE | 123,45 € |"]);
    expect(build(["resume"], { ...data, unsettledTaxDue: 0 })).not.toContain("TAXDUEBY");
  });
});
