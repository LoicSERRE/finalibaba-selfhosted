/**
 * The analytics markdown document. Pure: data in, one string out.
 *
 * Split out of components/shared/export-analytics-button.tsx at v2.10.3, where
 * 639 lines were 230 of string building, 120 of type declarations and a button.
 * Those types moved to lib/domain/analytics-export.ts, which returns them -
 * lib/ was importing them back out of a component, the wrong way round.
 */
import { dataAsOfLines, exportFormat, nameMentions, type ExportFormat } from "@/lib/utils/markdown-export";
import type { AnalyticsExportData, SimulatedIndexExport } from "@/lib/domain/analytics-export";

// ── Sections ──────────────────────────────────────────────────────────────────

export type Section =
  | "resume"
  | "allocation"
  | "performance"
  | "dividendes"
  | "revenusReels"
  | "benchmark"
  | "radar"
  | "topActifs"
  | "financement"
  | "historique";

// ── Markdown strings interface ────────────────────────────────────────────────

export interface AnalyticsExportStrings {
  title: string;
  summary: string;
  allocation: string;
  performance: string;
  passive: string;
  realIncome: string;
  benchmark: string;
  radar: string;
  topAssets: string;
  financing: string;
  history: string;
  netWorthAfterTax: string;
  /** v2.24: the before-tax row was labelled plain "net worth", next to the after-tax one. */
  netWorthBeforeTax: string;
  netWorth: string;
  gross: string;
  debts: string;
  taxes: string;
  /** v2.24 row: tax owed on realised gains, not settled yet. */
  taxDue: string;
  investedRate: string;
  savingsRate: string;
  salary: string;
  monthlySaved: string;
  momDelta: string;
  runway: string;
  ownFundsRunway: string;
  yearChange: string;
  savingsAvailable: string;
  monthlyExpenses: string;
  goal: string;
  goalRemaining: string;
  indicator: string;
  value: string;
  category: string;
  pct: string;
  colAccount: string;
  colInvested: string;
  colValue: string;
  colGrossGain: string;
  colTax: string;
  colPerf: string;
  colNetWorth: string;
  colChange: string;
  colAsset: string;
  colEnvelope: string;
  colYield: string;
  colAnnualGross: string;
  colAnnualNet: string;
  colExDiv: string;
  colMonth: string;
  colGain: string;
  colLoan: string;
  colEquity: string;
  colLtv: string;
  months: string;
  ytdDividends: string;
  ytdInterest: string;
  ytdTotal: string;
  yourPortfolio: string;
  msciWorld: string;
  sp500: string;
  cac40: string;
  safeVsRisky: string;
  safe: string;
  risky: string;
  totalLiabilities: string;
  debtRatio: string;
  equity: string;
  goalFmt: (amount: string, pct: string) => string;
  summaryLine: (params: {
    invested: string;
    value: string;
    gain: string;
    netGain: string;
    perf: string;
    cagr: string;
  }) => string;
  cagrSuffix: (cagr: string) => string;
  gainsBreakdownLine: (params: {
    latent: string;
    realized: string;
    realizedYear: string;
    year: number;
    heldCost: string;
  }) => string;
  passiveLine: (params: {
    annual: string;
    monthly: string;
    dividends: string;
    interest: string;
  }) => string;
  passiveMissingRates: (params: { count: number }) => string;
  passiveWeightedRate: (params: { rate: string }) => string;
  passiveYearEndEstimate: (params: { amount: string }) => string;
  // v2.24 - TWR, XIRR and the indices fed the same flows: new lines only.
  twrLine: (params: { since: string; cumulative: string }) => string;
  twrAnnualSuffix: (annual: string) => string;
  xirrLine: (rate: string) => string;
  sameFlowsHeading: (since: string) => string;
  // v2.25 - the money invested from the opening value, PEA pay-ins, the
  // realised gain per account, when the tax falls due, one index table.
  investedLine: (params: { since: string; invested: string; opening: string; flows: string }) => string;
  xirrShortSuffix: (days: number) => string;
  peaDepositsLine: (params: { name: string; deposited: string; ceiling: string; remaining: string; since: string }) => string;
  peaOverCeilingLine: (params: { name: string; deposited: string; ceiling: string }) => string;
  realizedHeading: (year: number) => string;
  colRealizedYear: (year: number) => string;
  colRealizedTotal: string;
  taxDueBy: string;
  colTwrWindow: (params: { since: string; until: string }) => string;
  colSimulatedValue: string;
  dataAsOf: (when: string) => string;
  liquidAvailable: string;
  yearChangeStart: string;
  financialNetWorth: string;
  goalBasis: string;
  yearChangeFromJanuary: string;
  yearChangeFromMonth: (month: string) => string;
}

// ── Markdown generation ───────────────────────────────────────────────────────

// One pure function per toggleable section, each answering "what does this
// section print" and nothing else - including the empty answer when there is
// nothing to say. buildMarkdown only decides which sections were asked for,
// in a fixed order, so the "ticked AND non-empty" double gate the tests pin
// lives in exactly one place per section. Same section list as
// __tests__/export-completeness.test.ts checks against.
//
// Every renderer returns its own lines including the trailing blank line, so
// the document is the plain concatenation of what each one returns - which is
// what the characterization snapshots in __tests__/analytics-markdown.test.ts
// hold it to, byte for byte.

type Renderer = (data: AnalyticsExportData, s: AnalyticsExportStrings, f: ExportFormat) => string[];

/**
 * Where the year's change is measured from (v2.24), as the page's card says
 * it: the 1 January when there is history before the year, otherwise the
 * first month there is.
 */
function yearChangeStartLabel(startMonth: string, year: number, s: AnalyticsExportStrings, f: ExportFormat): string {
  const [y, m] = startMonth.split("-").map(Number);
  return y < year ? s.yearChangeFromJanuary : s.yearChangeFromMonth(f.monthYear(new Date(Date.UTC(y, m - 1, 1))));
}

function summaryCashFlowRows(data: AnalyticsExportData, s: AnalyticsExportStrings, f: ExportFormat): string[] {
  const rows: string[] = [];
  if (data.savingsRate !== null) {
    rows.push(`| ${s.savingsRate} | ${f.signedPct(data.savingsRate, 1)} |`);
  }
  if (data.salaryNetCents > 0) rows.push(`| ${s.salary} | ${f.money(data.salaryNetCents)} |`);
  // Declared monthly savings win over the month-on-month delta, which is
  // distorted by transfers and market moves.
  if (data.monthlySavedCents > 0) {
    rows.push(`| ${s.monthlySaved} | ${f.money(data.monthlySavedCents)} |`);
  } else if (data.momDeltaCents !== null) {
    rows.push(`| ${s.momDelta} | ${f.signedMoney(data.momDeltaCents)} |`);
  }
  if (data.yearChange) {
    rows.push(`| ${s.yearChange} | ${f.signedMoney(data.yearChange.endCents - data.yearChange.startCents)} |`);
    rows.push(`| ${s.yearChangeStart} | ${yearChangeStartLabel(data.yearChange.startMonth, data.yearChangeYear, s, f)} |`);
  }
  if (data.runwayMonths !== null) {
    rows.push(`| ${s.runway} | ${Math.floor(data.runwayMonths)} ${s.months} |`);
    if (data.ownFundsRunwayMonths !== null) {
      rows.push(`| ${s.ownFundsRunway} | ${Math.floor(data.ownFundsRunwayMonths)} ${s.months} (${f.signedMoney(-data.borrowedFundsHeldCents)}) |`);
    }
    rows.push(`| ${s.savingsAvailable} | ${f.money(data.savingsCents)} |`);
    // v2.24: what the runway divides now, current accounts included.
    rows.push(`| ${s.liquidAvailable} | ${f.money(data.liquidCents)} |`);
    rows.push(`| ${s.monthlyExpenses} | ${f.money(data.monthlyExpensesCents)} |`);
  }
  return rows;
}

function summaryGoalRows(data: AnalyticsExportData, s: AnalyticsExportStrings, f: ExportFormat): string[] {
  return data.goals.flatMap((goal) => {
    const rows = [`| ${s.goal} - ${goal.name} | ${s.goalFmt(f.money(goal.targetCents), f.pct(goal.pct))} |`];
    if (goal.remainingCents > 0) rows.push(`| ${s.goalRemaining} - ${goal.name} | ${f.money(goal.remainingCents)} |`);
    if (goal.financial) rows.push(`| ${s.goalBasis} - ${goal.name} | ${s.financialNetWorth} |`);
    return rows;
  });
}

const renderSummary: Renderer = (data, s, f) => {
  // data.netWorth is already net of latent tax; the label only says so
  // explicitly when there is a deduction to speak of.
  const netLabel = data.hasTaxData ? s.netWorthAfterTax : s.netWorth;
  const taxRows = data.hasTaxData
    ? [`| ${s.taxes} | ${f.money(data.totalLatentTax)} |`, `| ${s.netWorthBeforeTax} | ${f.money(data.netWorthBeforeTax)} |`]
    : [];
  // Added after the existing rows, and only when there is something owed.
  // To the cent (v2.25): it is what the tax office will debit.
  if (data.unsettledTaxDue > 0) taxRows.push(`| ${s.taxDue} | ${f.money(data.unsettledTaxDue, 2)} |`);
  // v2.25: when that tax falls due.
  if (data.unsettledTaxDue > 0 && data.taxDueBy) taxRows.push(`| ${s.taxDueBy} | ${f.shortDate(new Date(data.taxDueBy))} |`);
  // v2.24, added after them too, and only when there is a car to leave out.
  if (data.financialNetWorth !== null) taxRows.push(`| ${s.financialNetWorth} | ${f.money(data.financialNetWorth)} |`);
  return [
    `## ${s.summary}`, "",
    `| ${s.indicator} | ${s.value} |`,
    "|---|---|",
    `| ${netLabel} | **${f.money(data.netWorth)}** |`,
    `| ${s.gross} | ${f.money(data.grossAssets)} |`,
    `| ${s.debts} | ${f.money(data.totalLiabilities)} |`,
    ...taxRows,
    `| ${s.investedRate} | ${f.pct(data.investedPct)} |`,
    ...summaryCashFlowRows(data, s, f),
    ...summaryGoalRows(data, s, f),
    "",
  ];
};

const renderAllocation: Renderer = (data, s, f) => {
  if (data.allocationSlices.length === 0) return [];
  return [
    `## ${s.allocation}`, "",
    `| ${s.category} | ${s.value} | ${s.pct} |`,
    "|---|---|---|",
    ...data.allocationSlices.map((slice) => `| ${slice.name} | ${f.money(slice.valueCents)} | ${f.pct(slice.pct)} |`),
    "",
  ];
};

function labelWithSubtype(name: string, subtype: string | null): string {
  return subtype && !nameMentions(name, subtype) ? `${name} (${subtype})` : name;
}

/** Same line as ever; "invested" is the net money put in and the gross gain
 *  includes what sales locked in, so value - invested = gross gain still holds. */
function performanceSummaryLine(data: AnalyticsExportData, s: AnalyticsExportStrings, f: ExportFormat): string {
  const totalGain = data.investTotalGainCents + data.investTotalRealizedGainCents;
  const netGain = totalGain - data.investTotalTaxCents;
  const cagrSuffix = data.investCAGR !== null ? s.cagrSuffix(f.signedPct(data.investCAGR, 1)) : "";
  return s.summaryLine({
    invested: f.money(data.investTotalInvestedCents),
    value: f.money(data.investTotalValueCents),
    gain: f.signedMoney(totalGain),
    netGain: f.signedMoney(netGain),
    perf: f.signedPct(data.investReturnPct, 1),
    cagr: cagrSuffix,
  });
}

/** Only once something was sold: without a sale the gross gain is all latent,
 *  and an export with nothing new to say stays exactly what it was. */
function gainsBreakdown(data: AnalyticsExportData, s: AnalyticsExportStrings, f: ExportFormat): string[] {
  if (data.investTotalRealizedGainCents === 0) return [];
  return [
    s.gainsBreakdownLine({
      latent: f.signedMoney(data.investTotalGainCents),
      realized: f.signedMoney(data.investTotalRealizedGainCents),
      realizedYear: f.signedMoney(data.investRealizedGainThisYearCents),
      year: data.investRealizedYear,
      heldCost: f.money(data.investTotalCostBasisCents),
    }),
  ];
}

/** The money invested since the window opened, then every PEA's pay-ins against its ceiling. */
function investedLines(data: AnalyticsExportData, s: AnalyticsExportStrings, f: ExportFormat): string[] {
  const lines: string[] = [];
  const opening = data.investReturns.opening;
  if (opening) {
    lines.push(s.investedLine({
      since: f.shortDate(new Date(opening.since)),
      invested: f.money(opening.investedCents),
      opening: f.money(opening.openingValueCents),
      flows: f.signedMoney(opening.netFlowsCents),
    }));
  }
  for (const pea of data.peaDeposits ?? []) {
    const deposited = f.money(pea.depositedCents);
    const ceiling = f.money(pea.ceilingCents);
    lines.push(pea.overCeiling
      ? s.peaOverCeilingLine({ name: pea.name, deposited, ceiling })
      : s.peaDepositsLine({ name: pea.name, deposited, ceiling, remaining: f.money(pea.remainingCents), since: pea.since ? f.shortDate(new Date(pea.since)) : "-" }));
  }
  return lines;
}

/** TWR and XIRR, each only when there is one to give. */
function returnsLines(data: AnalyticsExportData, s: AnalyticsExportStrings, f: ExportFormat): string[] {
  const { twr, xirr } = data.investReturns;
  const lines: string[] = investedLines(data, s, f);
  if (twr) {
    const annual = twr.annualizedPct === null ? "" : s.twrAnnualSuffix(f.signedPct(twr.annualizedPct, 1));
    lines.push(s.twrLine({ since: f.shortDate(new Date(twr.since)), cumulative: f.signedPct(twr.cumulativePct, 1) }) + annual);
  }
  if (xirr.status === "ok") lines.push(s.xirrLine(f.signedPct(xirr.pct, 1)) + (xirr.days >= 365 ? "" : s.xirrShortSuffix(xirr.days)));
  return lines;
}

/** Each account's realised gain, this calendar year and all years: only once something was sold. */
function realizedByAccount(data: AnalyticsExportData, s: AnalyticsExportStrings, f: ExportFormat): string[] {
  const sold = data.investPerfRows.filter((r) => (r.realizedGainCents ?? 0) !== 0);
  if (sold.length === 0) return [];
  const year = data.investRealizedYear;
  return [
    s.realizedHeading(year), "",
    `| ${s.colAccount} | ${s.colRealizedYear(year)} | ${s.colRealizedTotal} |`,
    "|---|---|---|",
    ...sold.map((r) => `| ${labelWithSubtype(r.name, r.subtype)} | ${f.signedMoney(r.realizedGainThisYearCents ?? 0)} | ${f.signedMoney(r.realizedGainCents ?? 0)} |`),
    "",
  ];
}

const renderPerformance: Renderer = (data, s, f) => {
  if (data.investPerfRows.length === 0) return [];
  return [
    `## ${s.performance}`, "",
    `| ${s.colAccount} | ${s.colValue} | ${s.colInvested} | ${s.colGrossGain} | ${s.colTax} | ${s.colPerf} |`,
    "|---|---|---|---|---|---|",
    ...data.investPerfRows.map(
      (r) =>
        `| ${labelWithSubtype(r.name, r.subtype)} | ${f.money(r.valueCents)} | ${f.money(r.costBasisCents)} | ${f.signedMoney(r.gainCents)} | -${f.money(r.taxCents)} | ${f.signedPct(r.returnPct, 1)} |`
    ),
    "",
    performanceSummaryLine(data, s, f),
    ...gainsBreakdown(data, s, f),
    ...returnsLines(data, s, f),
    "",
    ...realizedByAccount(data, s, f),
  ];
};

// A document someone plans with must not quietly under-report. The interest
// half of the passive figure only counts accounts whose rate is set, and an
// unset rate is invisible everywhere else in the app - so if any are missing,
// the export says so rather than presenting a partial total as a complete one.
function passiveNotes(data: AnalyticsExportData, s: AnalyticsExportStrings, f: ExportFormat): string[] {
  const notes: string[] = [];
  if (data.accountsMissingInterestRate > 0) {
    notes.push("", `> ${s.passiveMissingRates({ count: data.accountsMissingInterestRate })}`);
  }
  if (data.weightedSavingsRatePct !== null) {
    notes.push("", s.passiveWeightedRate({ rate: f.pct(data.weightedSavingsRatePct * 100, 2) }));
  }
  if (data.estimatedYearEndSavingsInterestCents > 0) {
    notes.push("", s.passiveYearEndEstimate({ amount: f.money(data.estimatedYearEndSavingsInterestCents) }));
  }
  return notes;
}

function exDividendCell(date: AnalyticsExportData["dividendRows"][number]["exDividendDate"], f: ExportFormat): string {
  if (!date) return "-";
  return f.shortDate(new Date(date));
}

function dividendTable(data: AnalyticsExportData, s: AnalyticsExportStrings, f: ExportFormat): string[] {
  if (data.dividendRows.length === 0) return [];
  return [
    `| ${s.colAsset} | ${s.colEnvelope} | ${s.colYield} | ${s.colAnnualGross} | ${s.colAnnualNet} | ${s.colExDiv} |`,
    "|---|---|---|---|---|---|",
    ...data.dividendRows.map(
      (r) =>
        `| ${r.name} | ${r.subtype ?? "CTO"} | ${f.pct(r.divYield * 100, 2)} | ${f.money(r.annualEstCents)} | ${f.money(r.annualNetCents)} | ${exDividendCell(r.exDividendDate, f)} |`
    ),
    "",
  ];
}

const renderPassive: Renderer = (data, s, f) => {
  if (data.annualPassiveCents <= 0) return [];
  return [
    `## ${s.passive}`, "",
    s.passiveLine({
      annual: f.money(data.annualPassiveCents),
      monthly: f.money(data.monthlyPassiveCents),
      dividends: f.money(data.annualDividendsCents),
      interest: f.money(data.annualInterestCents),
    }),
    ...passiveNotes(data, s, f),
    "",
    ...dividendTable(data, s, f),
  ];
};

const renderRealIncome: Renderer = (data, s, f) => {
  if (data.realYtdPassiveNetCents <= 0) return [];
  return [
    `## ${s.realIncome}`, "",
    `| ${s.indicator} | ${s.value} |`,
    "|---|---|",
    `| ${s.ytdDividends} | ${f.money(data.realYtdDividendsNetCents)} |`,
    `| ${s.ytdInterest} | ${f.money(data.realYtdInterestNetCents)} |`,
    `| ${s.ytdTotal} | **${f.money(data.realYtdPassiveNetCents)}** |`,
    "",
  ];
};

/**
 * The portfolio and each index on one measure (v2.25): the TWR over the same
 * window, and what the window's opening value plus every flow since, put into
 * the index on the same days, would be worth at its end.
 */
const renderBenchmark: Renderer = (data, s, f) => {
  const { twr, benchmarks, endValueCents } = data.investReturns;
  if (twr === null || benchmarks === null) return [];
  const indices: [string, SimulatedIndexExport | null][] = [
    [s.msciWorld, benchmarks.msciWorld],
    [s.sp500, benchmarks.sp500],
    [s.cac40, benchmarks.cac40],
  ];
  // An index with no history is left out rather than shown as 0 %.
  const known = indices.filter((row): row is [string, SimulatedIndexExport] => row[1] !== null);
  if (known.length === 0) return [];
  const since = new Date(twr.since);
  const until = new Date(since.getTime() + twr.days * 86_400_000);
  return [
    `## ${s.benchmark}`, "",
    s.sameFlowsHeading(f.shortDate(since)), "",
    `| ${s.indicator} | ${s.colTwrWindow({ since: f.shortDate(since), until: f.shortDate(until) })} | ${s.colSimulatedValue} |`,
    "|---|---|---|",
    `| ${s.yourPortfolio} | **${f.signedPct(twr.cumulativePct, 1)}** | ${f.money(endValueCents)} |`,
    ...known.map(([label, v]) => `| ${label} | ${f.signedPct(v.cumulativePct, 1)} | ${f.money(v.valueCents)} |`),
    "",
  ];
};

const renderRadar: Renderer = (data, s, f) => [
  `## ${s.radar}`, "",
  `| ${s.indicator} | ${s.value} |`,
  "|---|---|",
  `| ${s.safeVsRisky} | ${s.safe} ${f.money(data.garantisCents)} (${f.pct(data.garantisPct)}) · ${s.risky} ${f.money(data.risquesCents)} (${f.pct(100 - data.garantisPct)}) |`,
  "",
];

function topAssetTaxCell(taxCents: number | null, f: ExportFormat): string {
  if (taxCents === null) return "-";
  return taxCents > 0 ? `-${f.money(taxCents)}` : f.money(0);
}

const renderTopAssets: Renderer = (data, s, f) => {
  if (data.topAssets.length === 0) return [];
  return [
    `## ${s.topAssets}`, "",
    `| ${s.colAsset} | ${s.category} | ${s.colValue} | ${s.colGain} | ${s.colTax} | ${s.pct} |`,
    "|---|---|---|---|---|---|",
    ...data.topAssets.map((a) => {
      const gainStr = a.gainCents !== null ? f.signedMoney(a.gainCents) : "-";
      return `| ${labelWithSubtype(a.name, a.subtype)} | ${a.typeLabel} | ${f.money(a.valueCents)} | ${gainStr} | ${topAssetTaxCell(a.taxCents, f)} | ${f.pct(a.pct)} |`;
    }),
    "",
  ];
};

const renderFinancing: Renderer = (data, s, f) => {
  if (data.debtAccounts.length === 0) return [];
  return [
    `## ${s.financing}`, "",
    `| ${s.indicator} | ${s.value} |`,
    "|---|---|",
    `| ${s.totalLiabilities} | ${f.money(data.totalLiabilities)} |`,
    `| ${s.debtRatio} | ${f.pct(data.debtRatio)} |`,
    `| ${s.equity} | ${f.money(data.grossAssets - data.totalLiabilities)} |`,
    "",
    `| ${s.colAsset} | ${s.colValue} | ${s.colLoan} | ${s.colEquity} | ${s.colLtv} |`,
    "|---|---|---|---|---|",
    ...data.debtAccounts.map(
      (a) => `| ${a.name} | ${f.money(a.valueCents)} | ${f.money(a.liabilityCents)} | ${f.money(a.equityCents)} | ${f.pct(a.ltv)} |`
    ),
    "",
  ];
};

const renderHistory: Renderer = (data, s, f) => {
  if (data.performanceRows.length === 0) return [];
  return [
    `## ${s.history}`, "",
    `| ${s.colMonth} | ${s.colNetWorth} | ${s.colChange} | ${s.pct} |`,
    "|---|---|---|---|",
    ...data.performanceRows.map((r) => {
      const delta = r.delta !== null ? f.signedMoney(r.delta) : "-";
      const deltaPct = r.deltaPct !== null ? f.signedPct(r.deltaPct, 1) : "-";
      return `| ${r.date} | ${f.money(r.netWorth)} | ${delta} | ${deltaPct} |`;
    }),
    "",
  ];
};

// Document order. A Section missing here would never print; the type makes
// adding one to the union without a renderer a compile error.
const RENDERERS: Record<Section, Renderer> = {
  resume: renderSummary,
  allocation: renderAllocation,
  performance: renderPerformance,
  dividendes: renderPassive,
  revenusReels: renderRealIncome,
  benchmark: renderBenchmark,
  radar: renderRadar,
  topActifs: renderTopAssets,
  financement: renderFinancing,
  historique: renderHistory,
};

export function buildMarkdown(
  data: AnalyticsExportData,
  sections: Set<Section>,
  s: AnalyticsExportStrings,
  intlLocale: string,
  /** ISO instant the data was last recorded (lib/services/data-as-of.ts). */
  dataAsOf?: string | null
): string {
  const f = exportFormat(intlLocale);
  const body = (Object.keys(RENDERERS) as Section[])
    .filter((section) => sections.has(section))
    .flatMap((section) => RENDERERS[section](data, s, f));
  return [`# ${s.title} - ${f.longDate(new Date())}`, "", ...dataAsOfLines(dataAsOf, s.dataAsOf, f), ...body].join("\n");
}
