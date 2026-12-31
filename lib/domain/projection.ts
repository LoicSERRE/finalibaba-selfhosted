import { YEAR_DAYS, type TwrResult } from "@/lib/domain/investment-returns";

// Long-term net worth projection: closed-form per year rather than an
// iterative simulation, which avoids float drift across 30 iterations.
//
// Plain `number` cents, not `bigint` - this runs client-side on every keystroke
// of a live input, and the caller converts once at the boundary.
export interface ProjectionPoint {
  year: number; // 0 = today
  netWorthCents: number;
  // Same figure with estimated latent tax on projected *gain* deducted -
  // see effectiveTaxRate below. Equals netWorthCents whenever effectiveTaxRate
  // is 0 (the default) or the position hasn't gained yet.
  netWorthAfterTaxCents: number;
}

// NW(t) = N0*(1+r)^t + C*(((1+r)^t - 1)/r) - future value of a lump sum
// plus an ordinary annuity of C contributed at the end of each year. The
// r=0 case is handled separately since the annuity term divides by r.
export function projectNetWorth(params: {
  currentCents: number;
  annualContributionCents: number; // 0 when no declared savings
  annualReturnRate: number; // e.g. 0.05 for 5%
  horizonYears: number;
  // Blended latent-tax rate (0-1 ratio, see lib/domain/analytics.ts's
  // effectiveTaxRate) applied only to projected *gain*, never to fresh
  // contributions - mirrors totalLatentTax's own "only gains are taxed"
  // logic elsewhere in this app. gain(t) = NW(t) - N0 - C*t (growth
  // attributable to returns, not money put in). Defaults to 0 (no tax
  // modeled) so existing pre-tax-only callers are unaffected.
  effectiveTaxRate?: number;
}): ProjectionPoint[] {
  const { currentCents, annualContributionCents: C, annualReturnRate: r, horizonYears, effectiveTaxRate = 0 } = params;
  const points: ProjectionPoint[] = [];
  for (let t = 0; t <= horizonYears; t++) {
    const netWorthCents =
      r === 0 ? currentCents + C * t : currentCents * (1 + r) ** t + (C * ((1 + r) ** t - 1)) / r;
    const gainCents = netWorthCents - currentCents - C * t;
    const netWorthAfterTaxCents = gainCents > 0 ? netWorthCents - gainCents * effectiveTaxRate : netWorthCents;
    points.push({
      year: t,
      netWorthCents: Math.round(netWorthCents),
      netWorthAfterTaxCents: Math.round(netWorthAfterTaxCents),
    });
  }
  return points;
}

/** Today's savings accounts and investments, and the share of new savings the
 *  user chose to invest (UserSettings.projectionInvestedShare). */
export interface ContributionSplit {
  liquidCurrentCents: number;
  investedCurrentCents: number;
  /** 0-1; null = never chosen. */
  chosenInvestedShare: number | null;
}

/**
 * The share of each contribution that goes to investments, 0-1. The app does
 * not track where declared savings land, so without a choice "the same habit
 * as today" is the grounded default rather than assuming it is all invested.
 * With no savings account or investment yet (a portfolio that is only real
 * estate) there is no habit either: savings accounts, rather than a guess.
 */
export function contributionInvestedShare(split: ContributionSplit): number {
  const { liquidCurrentCents, investedCurrentCents, chosenInvestedShare } = split;
  if (chosenInvestedShare !== null) return chosenInvestedShare;
  const growingTotal = liquidCurrentCents + investedCurrentCents;
  return growingTotal > 0 ? investedCurrentCents / growingTotal : 0;
}

// One blended rate over the ENTIRE net worth assumes cash in a current account
// compounds like a PEA. This splits today's net worth and the future
// contribution into two growing buckets - invested (the only one
// effectiveTaxRate applies to) and liquid - plus a non-compounding fixedCents
// offset for property and vehicles, frozen because this app models no
// home-price appreciation anywhere and inventing one would be optimistic.
//
// The contribution splits as contributionInvestedShare says.
export function projectNetWorthSplit(params: {
  liquidCurrentCents: number;
  investedCurrentCents: number;
  fixedCurrentCents: number;
  annualContributionCents: number;
  /** See ContributionSplit. */
  chosenInvestedShare?: number | null;
  liquidReturnRate: number;
  investedReturnRate: number;
  horizonYears: number;
  effectiveTaxRate?: number;
  /** Latent tax already owed on today's gains, deducted at every point
   *  INCLUDING year 0. Taxing only future gains made year 0 equal the pre-tax
   *  figure, so the chart opened on a number the card above it had already
   *  reduced by exactly this amount. */
  currentLatentTaxCents?: number;
}): ProjectionPoint[] {
  const {
    liquidCurrentCents,
    investedCurrentCents,
    fixedCurrentCents,
    annualContributionCents: C,
    chosenInvestedShare = null,
    liquidReturnRate,
    investedReturnRate,
    horizonYears,
    effectiveTaxRate = 0,
    currentLatentTaxCents = 0,
  } = params;

  const investedShare = contributionInvestedShare({ liquidCurrentCents, investedCurrentCents, chosenInvestedShare });
  const investedContributionCents = C * investedShare;
  const liquidContributionCents = C - investedContributionCents;

  const investedPoints = projectNetWorth({
    currentCents: investedCurrentCents,
    annualContributionCents: investedContributionCents,
    annualReturnRate: investedReturnRate,
    horizonYears,
    effectiveTaxRate,
  });
  const liquidPoints = projectNetWorth({
    currentCents: liquidCurrentCents,
    annualContributionCents: liquidContributionCents,
    annualReturnRate: liquidReturnRate,
    horizonYears,
  });

  return investedPoints.map((invested, i) => ({
    year: invested.year,
    netWorthCents: Math.round(fixedCurrentCents + invested.netWorthCents + liquidPoints[i].netWorthCents),
    netWorthAfterTaxCents: Math.round(
      fixedCurrentCents
        + invested.netWorthAfterTaxCents
        + liquidPoints[i].netWorthAfterTaxCents
        - currentLatentTaxCents,
    ),
  }));
}

/** A car in the projection: its value today and its yearly loss of value. */
export interface ProjectedVehicle {
  valueCents: number;
  /** 0-1 a year; 0 = keeps its value. */
  annualDepreciationRate: number;
}

export interface ScenarioRates {
  pessimistic: number;
  central: number;
  optimistic: number;
}

/**
 * v2.26. Investments compound at one of three rates, savings at their own;
 * crypto is held at today's value (no return assumed, no share of future
 * savings); each car loses its own yearly rate; everything else (current
 * accounts, property, debts, the cars' own loans) stays as it is today.
 */
export interface ScenarioParams {
  liquidCurrentCents: number;
  /** Investments and company savings plans, crypto excluded. */
  investedCurrentCents: number;
  cryptoCurrentCents: number;
  vehicles: ProjectedVehicle[];
  /** The rest of today's net worth, cars' values excluded, held constant. */
  fixedCurrentCents: number;
  annualContributionCents: number;
  /** See ContributionSplit. */
  chosenInvestedShare?: number | null;
  liquidReturnRate: number;
  investedReturnRates: ScenarioRates;
  horizonYears: number;
  inflationRate: number;
  /** Constant euros: every point divided by (1 + inflation)^year. */
  realTerms: boolean;
  effectiveTaxRate?: number;
  currentLatentTaxCents?: number;
}

export interface ScenarioProjection {
  pessimistic: ProjectionPoint[];
  central: ProjectionPoint[];
  optimistic: ProjectionPoint[];
}

/** The cars' combined value after `years` of each one's own depreciation. */
export function vehiclesValueCents(vehicles: ProjectedVehicle[], years: number): number {
  return vehicles.reduce(
    (sum, v) => sum + v.valueCents * (1 - Math.min(Math.max(v.annualDepreciationRate, 0), 1)) ** years,
    0,
  );
}

function projectScenario(p: ScenarioParams, investedReturnRate: number): ProjectionPoint[] {
  const points = projectNetWorthSplit({
    liquidCurrentCents: p.liquidCurrentCents,
    investedCurrentCents: p.investedCurrentCents,
    fixedCurrentCents: p.fixedCurrentCents + p.cryptoCurrentCents,
    annualContributionCents: p.annualContributionCents,
    chosenInvestedShare: p.chosenInvestedShare,
    liquidReturnRate: p.liquidReturnRate,
    investedReturnRate,
    horizonYears: p.horizonYears,
    effectiveTaxRate: p.effectiveTaxRate,
    currentLatentTaxCents: p.currentLatentTaxCents,
  });
  return points.map((point) => {
    const cars = vehiclesValueCents(p.vehicles, point.year);
    const deflator = p.realTerms ? (1 + p.inflationRate) ** point.year : 1;
    return {
      year: point.year,
      netWorthCents: Math.round((point.netWorthCents + cars) / deflator),
      netWorthAfterTaxCents: Math.round((point.netWorthAfterTaxCents + cars) / deflator),
    };
  });
}

export function projectScenarios(p: ScenarioParams): ScenarioProjection {
  return {
    pessimistic: projectScenario(p, p.investedReturnRates.pessimistic),
    central: projectScenario(p, p.investedReturnRates.central),
    optimistic: projectScenario(p, p.investedReturnRates.optimistic),
  };
}

/** What the measured return is blended with: UserSettings.projectionReference*. */
export interface ReturnReference {
  /** A year, 0-1 ratio. */
  referenceRate: number;
  /** How many years of history the reference counts for. */
  referenceYears: number;
}

export const DEFAULT_RETURN_REFERENCE: ReturnReference = { referenceRate: 0.07, referenceYears: 10 };
/** What Settings accepts. */
export const MAX_REFERENCE_RATE = 0.2;
export const MAX_REFERENCE_YEARS = 50;

/**
 * (n * r + k * ref) / (n + k): the measured return weighs its own years of
 * history, the reference k years. A lucky first year then barely moves a
 * 30-year projection, and a long history ends up speaking for itself.
 */
export function blendedReturnRate(
  params: ReturnReference & { historyYears: number; measuredRate: number },
): number {
  const { historyYears: n, measuredRate: r, referenceRate: ref, referenceYears: k } = params;
  if (n <= 0) return ref;
  return (n * r + k * ref) / (n + k);
}

/**
 * Under a month, annualising explodes faster than the small weight of the
 * history shrinks it: +5 % in two days would give a central rate above 400 %.
 */
const MIN_MEASURED_DAYS = 30;

/**
 * The TWR as an annual rate (0-1 ratio), under a year of history too: here it
 * only ever counts for the time it covers, unlike TwrResult.annualizedPct,
 * which is shown on its own and stays null under a year.
 */
export function annualizedTwr(twr: TwrResult | null): number | null {
  if (twr === null || twr.days < MIN_MEASURED_DAYS) return null;
  const growth = 1 + twr.cumulativePct / 100;
  if (Number.isNaN(growth) || growth < 0) return null;
  return growth ** (YEAR_DAYS / twr.days) - 1;
}

/** Where the projection's central rate comes from, in % a year, ready to show. */
export interface ProjectionReturnBasis {
  /** null = not enough history: the central rate is the reference. */
  measured: { pct: number; months: number } | null;
  referencePct: number;
  centralPct: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

export function projectionReturnBasis(twr: TwrResult | null, reference: ReturnReference): ProjectionReturnBasis {
  const referencePct = round2(reference.referenceRate * 100);
  const measuredRate = annualizedTwr(twr);
  if (twr === null || measuredRate === null) return { measured: null, referencePct, centralPct: referencePct };
  const historyYears = twr.days / YEAR_DAYS;
  return {
    measured: { pct: round2(measuredRate * 100), months: Math.round(historyYears * 12) },
    referencePct,
    centralPct: round2(blendedReturnRate({ historyYears, measuredRate, ...reference }) * 100),
  };
}

const PESSIMISTIC_GAP_PCT = 3;
const OPTIMISTIC_GAP_PCT = 2;

/** The three starting rates, % a year. */
export function scenarioRatesAround(centralPct: number): ScenarioRates {
  return {
    pessimistic: round2(centralPct - PESSIMISTIC_GAP_PCT),
    central: centralPct,
    optimistic: round2(centralPct + OPTIMISTIC_GAP_PCT),
  };
}
