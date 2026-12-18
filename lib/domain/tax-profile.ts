import { FR_INCOME_TAX_PFU_RATE } from "@/lib/domain/tax-locale";

/**
 * A French tax profile, and the rates it SUGGESTS (v2.24).
 *
 * Like the country presets (lib/domain/tax-locale.ts) this never computes a
 * figure by itself: each account keeps its own `taxRatePct`, the only rate the
 * latent tax and the tax due ever read. The profile fills the three suggested
 * rates of Settings → Fiscalité and lists the accounts whose rate differs, so
 * the user can copy it over in one click, or not.
 *
 * - PFU: the flat 12.8 % income tax plus the social levies (31.4 % in 2026).
 * - BAREME: the progressive scale, ticked in box 2OP, at the household's
 *   marginal rate - 0 % for a student or an apprentice, which leaves the
 *   social levies alone.
 * - A PEA is taxed only when money leaves it: social levies after 5 years,
 *   income tax on top before (art. 150-0 A II 2 CGI). Its latent tax, "what
 *   would I owe if I closed it today", follows that date.
 */

export type IncomeTaxOption = "PFU" | "BAREME";

export interface TaxProfile {
  incomeTaxOption: IncomeTaxOption;
  marginalIncomeTaxRate: number;
  socialLeviesRate: number;
}

/** The brackets of the French progressive scale, as ratios. */
export const FR_MARGINAL_RATES = [0, 0.11, 0.3, 0.41, 0.45] as const;

export const PEA_TAX_FREE_AFTER_YEARS = 5;

/** Ratios like 0.128 + 0.186 come out as 0.31400000000000006 otherwise. */
const ratio = (value: number) => Math.round(value * 10_000) / 10_000;

export function incomeTaxRate(profile: TaxProfile): number {
  return profile.incomeTaxOption === "PFU" ? FR_INCOME_TAX_PFU_RATE : profile.marginalIncomeTaxRate;
}

/** The rate on a gain taxed now: a sale on a CTO, a crypto disposal. */
export function taxableGainRate(profile: TaxProfile): number {
  return ratio(incomeTaxRate(profile) + profile.socialLeviesRate);
}

/** The day a PEA whose first pay-in was on `startDate` reaches 5 years. */
export function peaFifthAnniversary(startDate: Date): Date {
  const fifth = new Date(startDate);
  fifth.setUTCFullYear(fifth.getUTCFullYear() + PEA_TAX_FREE_AFTER_YEARS);
  return fifth;
}

/** Whether a PEA started on this date can be closed with social levies only. */
export function peaPastFiveYears(startDate: Date, now: Date): boolean {
  return now >= peaFifthAnniversary(startDate);
}

/**
 * What closing a PEA would cost on its gain. No start date: the favourable
 * rate, as before v2.24 (the user can still set the date). `keptPastFiveYears`
 * (v2.25.1): its owner means to close it only after 5 years, so the latent tax
 * is the social levies alone whatever its age.
 */
export function peaRate(profile: TaxProfile, startDate: Date | null, now: Date, keptPastFiveYears = false): number {
  if (!keptPastFiveYears && startDate && !peaPastFiveYears(startDate, now)) return taxableGainRate(profile);
  return ratio(profile.socialLeviesRate);
}

/** The three suggested rates of Settings → Fiscalité, from the profile. */
export function suggestedRates(profile: TaxProfile): { cto: number; crypto: number; pea: number } {
  const taxed = taxableGainRate(profile);
  return { cto: taxed, crypto: taxed, pea: ratio(profile.socialLeviesRate) };
}

export interface RateAccount {
  type: string;
  investmentSubtype: string | null;
  taxTreatment: string;
  investmentStartDate: Date | null;
  peaKeptPastFiveYears?: boolean;
}

/** The rate the profile suggests for one account, or null when it has no say
 *  (a wrapper it does not model, an account not taxed on gains). */
export function suggestedAccountRate(
  profile: TaxProfile,
  account: RateAccount,
  now: Date,
): number | null {
  if (account.taxTreatment !== "TAXABLE") return null;
  if (account.type === "CRYPTO") return taxableGainRate(profile);
  if (account.type !== "INVESTMENT") return null;
  if (account.investmentSubtype === "CTO") return taxableGainRate(profile);
  if (account.investmentSubtype === "PEA") return peaRate(profile, account.investmentStartDate, now, account.peaKeptPastFiveYears);
  return null;
}
