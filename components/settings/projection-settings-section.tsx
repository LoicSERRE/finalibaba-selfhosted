import { getTranslations } from "next-intl/server";
import { updateProjectionSettings } from "@/lib/actions/user-settings";
import { DEFAULT_RETURN_REFERENCE, MAX_REFERENCE_RATE, MAX_REFERENCE_YEARS } from "@/lib/domain/projection";
import { SaveSettingsButton } from "@/components/settings/save-settings-button";

interface ReferenceFieldProps {
  name: string;
  label: string;
  hint: string;
  unit: string;
  max: number;
  step: string;
  value: number;
  placeholder: number;
}

function ReferenceField({ name, label, hint, unit, max, step, value, placeholder }: Readonly<ReferenceFieldProps>) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={name} className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider">
        {label}
      </label>
      <div className="relative">
        <input
          id={name}
          name={name}
          type="number"
          inputMode="decimal"
          autoComplete="off"
          min="0"
          max={max}
          step={step}
          defaultValue={value}
          placeholder={String(placeholder)}
          aria-describedby={`${name}-hint`}
          className="w-full bg-[var(--surface-elevated)] border border-[var(--border)] rounded-lg px-3 py-2 pr-14 text-sm text-[var(--foreground)] focus:outline-none focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent)]/30 tabular-nums"
        />
        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[var(--muted)]">{unit}</span>
      </div>
      <p id={`${name}-hint`} className="text-xs text-[var(--muted)]">{hint}</p>
    </div>
  );
}

interface ProjectionSettingsSectionProps {
  settings: { projectionReferenceRate: number; projectionReferenceYears: number };
}

/** The reference the long-term projection blends the measured return with. */
export async function ProjectionSettingsSection({ settings }: Readonly<ProjectionSettingsSectionProps>) {
  const t = await getTranslations("settings.projection");
  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-base font-semibold text-[var(--foreground)]">{t("title")}</h2>
        <p className="text-xs text-[var(--muted)] mt-0.5">{t("subtitle")}</p>
      </div>
      <form action={updateProjectionSettings} className="bg-[var(--surface)] border border-[var(--border)] rounded-xl p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <ReferenceField
            name="projectionReferenceRate"
            label={t("referenceRate")}
            hint={t("referenceRateHint")}
            unit="%"
            max={MAX_REFERENCE_RATE * 100}
            step="0.1"
            value={+(settings.projectionReferenceRate * 100).toFixed(2)}
            placeholder={+(DEFAULT_RETURN_REFERENCE.referenceRate * 100).toFixed(2)}
          />
          <ReferenceField
            name="projectionReferenceYears"
            label={t("referenceYears")}
            hint={t("referenceYearsHint")}
            unit={t("yearsUnit")}
            max={MAX_REFERENCE_YEARS}
            step="0.5"
            value={settings.projectionReferenceYears}
            placeholder={DEFAULT_RETURN_REFERENCE.referenceYears}
          />
        </div>
        <div className="flex justify-end">
          <SaveSettingsButton />
        </div>
      </form>
    </section>
  );
}
