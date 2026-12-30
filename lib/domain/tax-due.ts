import type { TaxTreatment } from "@/app/generated/prisma/enums";

/**
 * Tax owed on the gains the user has already realised, year by year.
 *
 * Before v2.24 a sale's gain simply left the net worth: the position's latent
 * tax vanished with the position and nothing took its place, so selling at a
 * gain made the user richer on paper by exactly the tax they now owed. A
 * realised gain is taxed in the year of the sale and paid the year after; until
 * then it is a debt, and net worth after tax counts it as one.
 *
 * Like the latent tax, this is NOT a tax engine (lib/domain/tax-locale.ts):
 * each account's own `taxRatePct` stays the only rate. What this adds are the
 * two French rules that decide the BASE, applied only when the profile's
 * country is FR:
 *  - net losses of a year offset gains of the next 10 years (art. 150-0 D, 11
 *    CGI), oldest first;
 *  - a year whose crypto disposals total 305 EUR or less is exempt (art. 150
 *    VH bis CGI), and crypto losses never carry over.
 * Elsewhere gains and losses are only netted within the year.
 */
import { cryptoGlobalGains } from "@/lib/domain/crypto-global-method";

export const FR_LOSS_CARRY_YEARS = 10;
export const FR_CRYPTO_EXEMPTION_CENTS = BigInt(30_500); // 305 EUR

/**
 * Wrappers taxed when money LEAVES them, never on a sale inside. They are
 * often TAXABLE here all the same - a PEA at 18.6 % so that its latent tax
 * counts the social levies due on withdrawal - so the treatment alone would
 * tax every rebalancing inside a PEA.
 */
const TAXED_ON_WITHDRAWAL = new Set(["PEA", "PEA-PME", "Assurance-vie"]);

/** Whether a sale on this account is taxed in the year of the sale. */
export function isTaxedOnSale(account: Pick<TaxDueAccount, "taxTreatment" | "investmentSubtype">): boolean {
  if (account.taxTreatment !== "TAXABLE") return false;
  return !(account.investmentSubtype && TAXED_ON_WITHDRAWAL.has(account.investmentSubtype));
}

export interface TaxDueSale {
  accountId: string;
  date: Date;
  proceedsCents: bigint;
  costBasisCents: bigint;
  /** Crypto only, captured at the sale (v2.24): what the global method reads (lib/domain/crypto-global-method.ts). */
  portfolioValueBeforeCents?: bigint | null;
  portfolioCostBeforeCents?: bigint | null;
}

export interface TaxDueAccount {
  id: string;
  type: string;
  investmentSubtype: string | null;
  taxTreatment: TaxTreatment;
  taxRatePct: number | null;
}

/**
 * A due date as the day it names, at noon UTC (v2.25): the instant itself is
 * the last second of that day in UTC, which a local-time formatter east of
 * Greenwich would print as the next day.
 */
export function dueDayIso(dueDate: Date): string {
  return `${dueDate.toISOString().slice(0, 10)}T12:00:00.000Z`;
}

export interface TaxYear {
  year: number;
  /** Net realised gain of the year on taxable accounts, before any carried loss. */
  realizedGainCents: bigint;
  /** Earlier losses used up against this year's gains (FR only). */
  lossUsedCents: bigint;
  /** Proceeds of the year's crypto disposals, what the 305 EUR threshold reads. */
  cryptoProceedsCents: bigint;
  cryptoExempt: boolean;
  /** FR: a crypto disposal of the year predates the figures the global method
   *  needs, so its own cost basis stood in for the portfolio's (v2.24). */
  cryptoApproximate: boolean;
  taxCents: bigint;
  /** Last day to pay, France only: the balance is collected in September N+1. */
  dueDate: Date | null;
  /** Marked paid by the user, or past the day it was due. */
  settled: boolean;
  /** Some gain sat on a taxable account with no rate: the tax is understated. */
  hasUnratedGain: boolean;
}

export interface TaxDueResult {
  years: TaxYear[];
  /** What net worth after tax deducts: the tax of every year not yet settled. */
  unsettledCents: bigint;
}

const ZERO = BigInt(0);

/** The tax of a year is debited by 30 September N+1 in France (a balance up
 *  to 300 EUR is collected at the end of September). */
function frenchDueDate(year: number): Date {
  return new Date(Date.UTC(year + 1, 8, 30, 23, 59, 59));
}

/** Elsewhere the date is unknown and the debt is dropped once year N+1 is over. */
function endOfNextYear(year: number): Date {
  return new Date(Date.UTC(year + 1, 11, 31, 23, 59, 59));
}

/** One pool of gains and losses that net against each other at one rate. */
interface Pool {
  crypto: boolean;
  rate: number | null;
  byYear: Map<number, { gain: bigint; proceeds: bigint }>;
}

function poolsOf(sales: readonly TaxDueSale[], accounts: readonly TaxDueAccount[], gainOf: (sale: TaxDueSale) => bigint): Map<string, Pool> {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const pools = new Map<string, Pool>();
  for (const sale of sales) {
    const account = byId.get(sale.accountId);
    // A PEA, a PER, an ISA: what happens inside the wrapper is not taxed.
    if (!account || !isTaxedOnSale(account)) continue;
    const crypto = account.type === "CRYPTO";
    const key = `${crypto ? "crypto" : "securities"}:${account.taxRatePct ?? "none"}`;
    const pool = pools.get(key) ?? { crypto, rate: account.taxRatePct, byYear: new Map() };
    const year = sale.date.getUTCFullYear();
    const row = pool.byYear.get(year) ?? { gain: ZERO, proceeds: ZERO };
    row.gain += gainOf(sale);
    row.proceeds += sale.proceedsCents;
    pool.byYear.set(year, row);
    pools.set(key, pool);
  }
  return pools;
}

/** Use carried losses (oldest first) against a gain; returns what was used. */
function applyCarriedLosses(carried: { year: number; left: bigint }[], year: number, gain: bigint): bigint {
  let used = ZERO;
  for (const loss of carried) {
    if (loss.year < year - FR_LOSS_CARRY_YEARS || loss.left === ZERO || used === gain) continue;
    const take = loss.left < gain - used ? loss.left : gain - used;
    loss.left -= take;
    used += take;
  }
  return used;
}

/** Record the year's crypto disposals on its row; true when they are exempt. */
function markCryptoExemption(row: TaxYear, proceeds: bigint, france: boolean): boolean {
  row.cryptoProceedsCents = proceeds;
  row.cryptoExempt = france && proceeds <= FR_CRYPTO_EXEMPTION_CENTS;
  return row.cryptoExempt;
}

/** Tax what is left of a year's gain, or say that no rate covers it. */
function addTax(row: TaxYear, taxable: bigint, rate: number | null) {
  if (rate !== null) row.taxCents += BigInt(Math.round(Number(taxable) * rate));
  else if (taxable > ZERO) row.hasUnratedGain = true;
}

/** Tax one pool year by year, adding its figures to the year rows. */
function taxPool(pool: Pool, france: boolean, cryptoProceeds: ReadonlyMap<number, bigint>, yearRow: (year: number) => TaxYear) {
  // Only securities losses carry forward, and only under French rules.
  const carriesLosses = france && !pool.crypto;
  const carried: { year: number; left: bigint }[] = [];
  for (const year of [...pool.byYear.keys()].sort((a, b) => a - b)) {
    const { gain } = pool.byYear.get(year)!;
    const row = yearRow(year);
    row.realizedGainCents += gain;
    if (pool.crypto && markCryptoExemption(row, cryptoProceeds.get(year) ?? ZERO, france)) continue;
    if (gain < ZERO) {
      if (carriesLosses) carried.push({ year, left: -gain });
      continue;
    }
    const used = carriesLosses ? applyCarriedLosses(carried, year, gain) : ZERO;
    row.lossUsedCents += used;
    addTax(row, gain - used, pool.rate);
  }
}

export function computeTaxDue(
  sales: readonly TaxDueSale[],
  accounts: readonly TaxDueAccount[],
  opts: { country: string | null; paidYears: ReadonlySet<number>; now: Date },
): TaxDueResult {
  const france = opts.country === "FR";
  const years = new Map<number, TaxYear>();
  const yearRow = (year: number): TaxYear => {
    let row = years.get(year);
    if (!row) {
      const dueDate = france ? frenchDueDate(year) : null;
      const settled = opts.paidYears.has(year) || opts.now > (dueDate ?? endOfNextYear(year));
      row = {
        year, realizedGainCents: ZERO, lossUsedCents: ZERO, cryptoProceedsCents: ZERO, cryptoExempt: false, cryptoApproximate: false,
        taxCents: ZERO, dueDate, settled, hasUnratedGain: false,
      };
      years.set(year, row);
    }
    return row;
  };

  // French crypto gains follow the global-portfolio method, chained over
  // every crypto disposal whatever the account; elsewhere, and for any other
  // sale, the gain is the sale's own.
  const gains = new Map<TaxDueSale, bigint>();
  if (france) {
    const cryptoIds = new Set(accounts.filter((a) => a.type === "CRYPTO").map((a) => a.id));
    const disposals = sales.filter((sale) => cryptoIds.has(sale.accountId));
    cryptoGlobalGains(disposals).forEach(({ gainCents, approximate }, i) => {
      gains.set(disposals[i], gainCents);
      if (approximate) yearRow(disposals[i].date.getUTCFullYear()).cryptoApproximate = true;
    });
  }
  const gainOf = (sale: TaxDueSale) => gains.get(sale) ?? sale.proceedsCents - sale.costBasisCents;

  // The crypto threshold reads the year's disposals across every crypto
  // account, whatever its rate.
  const cryptoProceeds = new Map<number, bigint>();
  for (const pool of poolsOf(sales, accounts, gainOf).values()) {
    if (!pool.crypto) continue;
    for (const [year, { proceeds }] of pool.byYear) cryptoProceeds.set(year, (cryptoProceeds.get(year) ?? ZERO) + proceeds);
  }

  for (const pool of poolsOf(sales, accounts, gainOf).values()) taxPool(pool, france, cryptoProceeds, yearRow);

  const sorted = [...years.values()].sort((a, b) => a.year - b.year);
  const unsettledCents = sorted.reduce((sum, y) => (y.settled ? sum : sum + y.taxCents), ZERO);
  return { years: sorted, unsettledCents };
}
