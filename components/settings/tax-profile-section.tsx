import { getTranslations } from "next-intl/server";
import { updateTaxProfile } from "@/lib/actions/tax-profile";
import { FR_MARGINAL_RATES, suggestedRates, type TaxProfile } from "@/lib/domain/tax-profile";
import { SaveSettingsButton } from "@/components/settings/save-settings-button";
import { ApplyTaxProfileButton } from "@/components/settings/apply-tax-profile-button";

const FIELD =
  "w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-3 py-2 text-sm text-[var(--foreground)] focus:outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/30";
const LABEL = "text-xs font-medium text-[var(--muted)] uppercase tracking-wider";

const pct = (ratio: number) => `${+(ratio * 100).toFixed(1)} %`;

/**
 * The French tax profile (v2.24): flat tax or progressive scale, marginal
 * rate, social levies. It only fills the suggested rates of the card below
 * and can copy them onto the user's accounts - see lib/domain/tax-profile.ts.
 * Shown for a French profile only: elsewhere these choices do not exist.
 */
export async function TaxProfileSection({ settings }: Readonly<{ settings: TaxProfile & { country: string | null } }>) {
  if (settings.country !== "FR") return null;
  const t = await getTranslations("settings.taxProfile");
  const rates = suggestedRates(settings);

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-base font-semibold text-[var(--foreground)]">{t("title")}</h2>
        <p className="text-xs text-[var(--muted)] mt-0.5">{t("subtitle")}</p>
      </div>
      <form action={updateTaxProfile} className="bg-[var(--surface)] border border-[var(--border)] rounded-xl p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="incomeTaxOption" className={LABEL}>{t("option")}</label>
            <select id="incomeTaxOption" name="incomeTaxOption" defaultValue={settings.incomeTaxOption} className={FIELD}>
              <option value="PFU">{t("optionPfu")}</option>
              <option value="BAREME">{t("optionBareme")}</option>
            </select>
            <p className="text-xs text-[var(--muted)]">{t("optionHint")}</p>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="marginalIncomeTaxRate" className={LABEL}>{t("marginal")}</label>
            <select id="marginalIncomeTaxRate" name="marginalIncomeTaxRate" defaultValue={String(settings.marginalIncomeTaxRate)} className={FIELD}>
              {FR_MARGINAL_RATES.map((rate) => (
                <option key={rate} value={String(rate)}>{pct(rate)}</option>
              ))}
            </select>
            <p className="text-xs text-[var(--muted)]">{t("marginalHint")}</p>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="socialLeviesRate" className={LABEL}>{t("levies")}</label>
            <div className="relative">
              <input
                id="socialLeviesRate"
                name="socialLeviesRate"
                type="number"
                inputMode="decimal"
                autoComplete="off"
                min="0"
                max="100"
                step="0.1"
                defaultValue={+(settings.socialLeviesRate * 100).toFixed(1)}
                className={`${FIELD} pr-8 tabular-nums`}
              />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[var(--muted)]">%</span>
            </div>
            <p className="text-xs text-[var(--muted)]">{t("leviesHint")}</p>
          </div>
        </div>
        <p className="text-xs text-[var(--muted)]">
          {t("suggested", { taxed: pct(rates.cto), pea: pct(rates.pea) })}
        </p>
        <div className="flex flex-wrap items-center justify-end gap-3">
          <ApplyTaxProfileButton />
          <SaveSettingsButton />
        </div>
      </form>
    </section>
  );
}
