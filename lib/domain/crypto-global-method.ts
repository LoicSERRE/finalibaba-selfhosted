/**
 * The French "portefeuille global" method for crypto disposals (art. 150 VH
 * bis of the French tax code), v2.24:
 *
 *   gain = proceeds - A x proceeds / V
 *
 * V is the value of the WHOLE crypto portfolio just before the disposal, A
 * its total acquisition price, less the fractions earlier disposals already
 * took out of it. Not the cost of the coin sold: selling the one coin bought
 * cheap does not make the gain larger.
 *
 * What the app knows at each sale (Sale.portfolioValueBeforeCents and
 * Sale.portfolioCostBeforeCents, captured by the sell dialog and by the sync)
 * is V and C: the summed cost basis of every crypto position held, by the
 * average-cost-per-coin rule the brokers report. C and A move together with
 * every purchase; they part only at a disposal, where the per-coin rule takes
 * out the sold coin's cost and the global method takes out A x proceeds / V.
 * So A = C + the sum, over earlier disposals, of (cost taken out - fraction
 * taken out), carried from one disposal to the next: exact whatever happened
 * in between, as long as every disposal carries its two figures.
 *
 * A disposal without them (recorded before v2.24) falls back to its own cost
 * basis and is flagged `approximate`; it adds nothing to the carry, so the
 * disposals after it are as exact as their own figures allow. Several sales
 * the sync saw in the same pass share V and C: they are one disposal to the
 * tax code, so they are priced together and the gain split back by proceeds.
 *
 * Not handled: a coin-for-coin exchange is not taxable, but the sync would
 * see it as a position that shrank (no broker this app syncs offers one).
 */

import type Decimal from "decimal.js";
import { holdingMarketValue } from "@/lib/domain/analytics-market";

export interface CryptoDisposal {
  date: Date;
  proceedsCents: bigint;
  /** Cost of the coins sold, per-coin average: the fallback. */
  costBasisCents: bigint;
  portfolioValueBeforeCents?: bigint | null;
  portfolioCostBeforeCents?: bigint | null;
}

export interface CryptoGain {
  gainCents: bigint;
  approximate: boolean;
}

const ZERO = BigInt(0);

function groupKey(d: CryptoDisposal): string | null {
  if (d.portfolioValueBeforeCents == null || d.portfolioCostBeforeCents == null) return null;
  return `${d.date.getTime()}|${d.portfolioValueBeforeCents}|${d.portfolioCostBeforeCents}`;
}

/** Gains in the order of `disposals` (which may come in any order). */
export function cryptoGlobalGains(disposals: readonly CryptoDisposal[]): CryptoGain[] {
  const order = disposals.map((_, i) => i).sort((a, b) => disposals[a].date.getTime() - disposals[b].date.getTime());
  const gains: CryptoGain[] = disposals.map((d) => ({ gainCents: d.proceedsCents - d.costBasisCents, approximate: true }));

  // One taxable disposal = the sales that share their pass's V and C.
  const groups: number[][] = [];
  for (const i of order) {
    const key = groupKey(disposals[i]);
    const last = groups.at(-1);
    if (key !== null && last && groupKey(disposals[last[0]]) === key) last.push(i);
    else groups.push([i]);
  }

  let carry = ZERO; // A - C
  for (const group of groups) {
    const first = disposals[group[0]];
    const proceeds = group.reduce((s, i) => s + disposals[i].proceedsCents, ZERO);
    const costOut = group.reduce((s, i) => s + disposals[i].costBasisCents, ZERO);
    const value = first.portfolioValueBeforeCents ?? null;
    const held = first.portfolioCostBeforeCents ?? null;
    // Without both figures, or with a value the proceeds exceed, the formula has nothing sound to read.
    if (value === null || held === null || value <= ZERO || proceeds > value) continue;
    const acquisition = held + carry > ZERO ? held + carry : ZERO;
    const fraction = BigInt(Math.round((Number(acquisition) * Number(proceeds)) / Number(value)));
    carry += costOut - fraction;
    const gain = proceeds - fraction;
    // Split back by proceeds; the last sale takes the rounding.
    const divisor = proceeds === ZERO ? BigInt(1) : proceeds;
    let given = ZERO;
    group.forEach((i, k) => {
      const share = k === group.length - 1 ? gain - given : (gain * disposals[i].proceedsCents) / divisor;
      given += share;
      gains[i] = { gainCents: share, approximate: false };
    });
  }
  return gains;
}

/**
 * V and C for a sale about to be recorded: every crypto position the user
 * holds, the one being sold included, valued at its last price. Null when a
 * position has no cost basis: C would then be understated, and the gain
 * overstated, so the sale falls back to its own cost basis instead.
 */
export function cryptoPortfolioFigures(
  holdings: readonly { quantity: Decimal; lastPriceCents: bigint; costBasisCents: bigint | null }[],
): { valueCents: bigint; costCents: bigint } | null {
  if (holdings.length === 0 || holdings.some((h) => h.costBasisCents === null)) return null;
  return {
    valueCents: holdings.reduce((s, h) => s + holdingMarketValue(h), ZERO),
    costCents: holdings.reduce((s, h) => s + (h.costBasisCents ?? ZERO), ZERO),
  };
}
