import { setPeaKeptPastFiveYears } from "@/lib/actions/tax-profile";
import { peaFifthAnniversary } from "@/lib/domain/tax-profile";
import type { getTranslations } from "next-intl/server";

type T = Awaited<ReturnType<typeof getTranslations>>;

interface PeaFiveYearsProps {
  td: T;
  accountId: string;
  /** The first pay-in, which starts the 5 years; null when not set yet. */
  firstPayIn: Date | null;
  keptPastFiveYears: boolean;
  intlLocale: string;
  now: Date;
}

/**
 * A PEA's fifth anniversary and the "kept past 5 years" choice (v2.25.1):
 * kept, its latent tax is the social levies alone whatever its age
 * (lib/domain/tax-profile.ts peaRate).
 */
export function PeaFiveYears({ td, accountId, firstPayIn, keptPastFiveYears, intlLocale, now }: Readonly<PeaFiveYearsProps>) {
  const fifth = firstPayIn ? peaFifthAnniversary(firstPayIn) : null;
  const date = fifth
    ? new Intl.DateTimeFormat(intlLocale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(fifth)
    : null;
  let reached: string | null = null;
  if (fifth && date) reached = td(now >= fifth ? "pea.fiveYearsReached" : "pea.fiveYearsOn", { date });
  return (
    <div className="border-t border-[var(--border)] px-6 py-4 space-y-3">
      <p className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider">{td("pea.title")}</p>
      <p className="text-sm text-[var(--foreground)]">{reached ?? td("pea.noFirstPayIn")}</p>
      <form action={setPeaKeptPastFiveYears} className="flex items-center gap-3 flex-wrap">
        <input type="hidden" name="id" value={accountId} />
        <label className="flex items-center gap-2 text-sm text-[var(--foreground)] cursor-pointer">
          <input
            type="checkbox"
            name="peaKeptPastFiveYears"
            defaultChecked={keptPastFiveYears}
            className="rounded border-[var(--border)] cursor-pointer"
          />
          {td("pea.keptPastFiveYears")}
        </label>
        <button
          type="submit"
          className="text-xs px-3 py-2 rounded-lg bg-[var(--accent)]/15 text-[var(--accent-text)] hover:bg-[var(--accent)]/25 active:scale-[0.97] transition cursor-pointer font-medium min-h-[44px]"
        >
          {td("fiscalSummary.save")}
        </button>
        <span className="text-xs text-[var(--muted)] w-full">{td("pea.keptHint")}</span>
      </form>
    </div>
  );
}
