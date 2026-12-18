"use client";

/**
 * Form fields of the six v2.26 AlertRule kinds, beside alert-rule-fields.tsx
 * (whose KindFields hands these kinds over here). Field names match what
 * lib/domain/alert-rule-forms.ts reads. On edit, the target stays fixed and
 * only the figures are editable, as for every other kind.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Input, Select } from "@/components/ui/input";
import { centsToEuro } from "@/lib/utils/format";
import {
  DCA_PERIODS,
  DEFAULT_DRAWDOWN_LEVELS,
  DEFAULT_MVRV_LEVELS,
  MARKET_INDICES,
  SHARE_CATEGORIES,
  type PortfolioRuleKind,
} from "@/lib/domain/alert-rule-forms";
import type { AlertRuleRow } from "@/lib/domain/alert-rule-labels";
import type { HoldingOption, InvestmentAccountOption, PickerOption } from "@/components/settings/alert-rule-fields";

type T = ReturnType<typeof useTranslations>;

interface FieldsProps {
  isEdit: boolean;
  rule?: AlertRuleRow;
  t: T;
}
interface HoldingFieldsProps extends FieldsProps {
  holdings: HoldingOption[];
}
interface AccountFieldsProps extends FieldsProps {
  accounts: PickerOption[];
}
interface ReminderFieldsProps extends FieldsProps {
  peaAccounts: PickerOption[];
}
interface FixedTargetProps {
  children: React.ReactNode;
}
interface CheckboxListProps {
  legend: string;
  name: string;
  options: { id: string; label: string }[];
}
interface LevelsInputProps {
  label: string;
  hint: string;
  defaultLevels: readonly number[];
}
interface MinMaxProps {
  rule?: AlertRuleRow;
  t: T;
}
interface ReminderDateProps {
  month: string;
  day: string;
  onMonth: (value: string) => void;
  onDay: (value: string) => void;
  t: T;
}
interface PeaSelectProps {
  peaAccounts: PickerOption[];
  t: T;
}
interface TemplateSelectProps {
  onPick: (month: number, day: number) => void;
  t: T;
}
interface PortfolioRuleFieldsProps {
  kind: PortfolioRuleKind;
  isEdit: boolean;
  rule?: AlertRuleRow;
  allAccounts: PickerOption[];
  investmentAccounts: InvestmentAccountOption[];
  holdings: HoldingOption[];
  t: T;
}

const INDEX_KEYS = { MSCI_WORLD: "indexMsciWorld", SP500: "indexSp500", CAC40: "indexCac40" } as const;
const PERIOD_KEYS = { MONTH: "periodMonth", QUARTER: "periodQuarter", YEAR: "periodYear" } as const;
const joinLevels = (levels: readonly number[]) => levels.join(", ");
const holdingLabel = (h: HoldingOption) => `${h.name ?? h.ticker} · ${h.accountName}`;

function FixedTarget({ children }: Readonly<FixedTargetProps>) {
  return <p className="text-sm text-[var(--foreground)]">{children}</p>;
}

/** A checkbox per option, submitted as repeated `name` values. */
function CheckboxList({ legend, name, options }: Readonly<CheckboxListProps>) {
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm font-medium text-[var(--foreground)] mb-1">{legend}</legend>
      <div className="max-h-56 overflow-y-auto rounded-lg border border-[var(--border)] px-3 py-1">
        {options.map((o) => (
          <label key={o.id} className="flex min-h-[44px] items-center gap-2 text-sm text-[var(--foreground)]">
            <input type="checkbox" name={name} value={o.id} className="h-4 w-4 accent-[var(--accent)]" />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function LevelsInput({ label, hint, defaultLevels }: Readonly<LevelsInputProps>) {
  return <Input required label={label} hint={hint} name="levels" type="text" defaultValue={joinLevels(defaultLevels)} />;
}

function DrawdownFields({ isEdit, rule, holdings, t }: Readonly<HoldingFieldsProps>) {
  const [targetType, setTargetType] = useState<"index" | "holding">("index");
  const levelsField = (
    <LevelsInput label={t("levelsField")} hint={t("drawdownLevelsHint")} defaultLevels={rule?.levelsPct?.length ? rule.levelsPct : DEFAULT_DRAWDOWN_LEVELS} />
  );
  if (isEdit) {
    const target = rule?.marketIndex ? t(INDEX_KEYS[rule.marketIndex]) : (rule?.holding?.name ?? rule?.holding?.ticker);
    return (
      <>
        <FixedTarget>{target}</FixedTarget>
        {levelsField}
      </>
    );
  }
  return (
    <>
      <Select
        label={t("drawdownTargetField")}
        value={targetType}
        onChange={(e) => setTargetType(e.target.value as "index" | "holding")}
        options={[
          { value: "index", label: t("drawdownTargetIndex") },
          { value: "holding", label: t("drawdownTargetHolding"), disabled: holdings.length === 0 },
        ]}
      />
      {targetType === "index" ? (
        <Select label={t("indexField")} name="marketIndex" defaultValue="MSCI_WORLD" options={MARKET_INDICES.map((i) => ({ value: i, label: t(INDEX_KEYS[i]) }))} />
      ) : (
        <Select
          label={t("holdingField")}
          name="holdingId"
          defaultValue=""
          required
          options={[{ value: "", label: t("holdingPlaceholder"), disabled: true }, ...holdings.map((h) => ({ value: h.id, label: holdingLabel(h) }))]}
        />
      )}
      {levelsField}
    </>
  );
}

function MinMaxInputs({ rule, t }: Readonly<MinMaxProps>) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Input label={t("minPctField")} name="minPct" type="text" inputMode="decimal" defaultValue={rule?.minPct ?? ""} />
      <Input label={t("maxPctField")} name="maxPct" type="text" inputMode="decimal" defaultValue={rule?.maxPct ?? ""} />
    </div>
  );
}

function CategoryShareFields({ isEdit, rule, holdings, t }: Readonly<HoldingFieldsProps>) {
  const [category, setCategory] = useState<string>("crypto");
  if (isEdit) {
    const target = rule?.shareCategory
      ? t(`shareCategories.${rule.shareCategory}`)
      : (rule?.basketHoldings ?? []).map((h) => h.name ?? h.ticker).join(", ");
    return (
      <>
        <FixedTarget>{target}</FixedTarget>
        <MinMaxInputs rule={rule} t={t} />
      </>
    );
  }
  return (
    <>
      <Select
        label={t("shareTargetField")}
        name="shareCategory"
        value={category}
        onChange={(e) => setCategory(e.target.value)}
        options={[
          ...SHARE_CATEGORIES.map((c) => ({ value: c, label: t(`shareCategories.${c}`) })),
          { value: "", label: t("shareBasket"), disabled: holdings.length === 0 },
        ]}
      />
      {category === "" && (
        <CheckboxList legend={t("basketField")} name="basketHoldingIds" options={holdings.map((h) => ({ id: h.id, label: holdingLabel(h) }))} />
      )}
      <MinMaxInputs t={t} />
      <p className="text-xs text-[var(--muted)]">{t("shareHint")}</p>
    </>
  );
}

function AggregateBalanceFields({ isEdit, rule, accounts, t }: Readonly<AccountFieldsProps>) {
  const threshold = (
    <Input
      label={t("thresholdField")}
      name="balanceThreshold"
      type="text"
      inputMode="decimal"
      required
      defaultValue={rule?.balanceThresholdCents == null ? "" : centsToEuro(rule.balanceThresholdCents)}
    />
  );
  if (isEdit) {
    return (
      <>
        <FixedTarget>{(rule?.accounts ?? []).map((a) => a.name).join(", ")}</FixedTarget>
        {threshold}
      </>
    );
  }
  return (
    <>
      <CheckboxList legend={t("accountsField")} name="accountIds" options={accounts.map((a) => ({ id: a.id, label: a.name }))} />
      {threshold}
    </>
  );
}

// Ready-made reminders: picking one fills the date and, when it is still
// empty, the dialog's message field (outside this component, so reached
// through the form).
const REMINDER_TEMPLATES = {
  january: { month: 1, day: 2 },
  taxReturn: { month: 5, day: 2 },
  taxBalance: { month: 9, day: 15 },
} as const;
type TemplateKey = keyof typeof REMINDER_TEMPLATES;

function ReminderDateInputs({ month, day, onMonth, onDay, t }: Readonly<ReminderDateProps>) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Input required label={t("reminderDayField")} name="reminderDay" type="number" min={1} max={31} value={day} onChange={(e) => onDay(e.target.value)} />
      <Input required label={t("reminderMonthField")} name="reminderMonth" type="number" min={1} max={12} value={month} onChange={(e) => onMonth(e.target.value)} />
    </div>
  );
}

/** Picking a template sets the date and fills the dialog's message when it is still empty. */
function ReminderTemplateSelect({ onPick, t }: Readonly<TemplateSelectProps>) {
  function applyTemplate(e: React.ChangeEvent<HTMLSelectElement>) {
    const key = e.target.value as TemplateKey | "";
    if (!key) return;
    onPick(REMINDER_TEMPLATES[key].month, REMINDER_TEMPLATES[key].day);
    const message = e.target.form?.elements.namedItem("message");
    if (message instanceof HTMLInputElement && !message.value) message.value = t(`reminderTemplates.${key}Message`);
  }
  return (
    <Select
      label={t("reminderTemplateField")}
      defaultValue=""
      onChange={applyTemplate}
      options={[
        { value: "", label: t("reminderTemplateNone") },
        ...(Object.keys(REMINDER_TEMPLATES) as TemplateKey[]).map((k) => ({ value: k, label: t(`reminderTemplates.${k}`) })),
      ]}
    />
  );
}

function PeaSelect({ peaAccounts, t }: Readonly<PeaSelectProps>) {
  const options = [{ value: "", label: t("accountPlaceholder"), disabled: true }, ...peaAccounts.map((a) => ({ value: a.id, label: a.name }))];
  return <Select required label={t("peaField")} name="accountId" defaultValue="" options={options} />;
}

/** A reminder's stored values, or a new one's defaults (2 January). */
const NEW_REMINDER = { source: "FIXED_DATE", month: "1", day: "2", leadDays: 0, peaName: "?" } as const;

function reminderDefaults(rule: AlertRuleRow | undefined) {
  if (!rule) return NEW_REMINDER;
  return {
    source: rule.reminderSource ?? NEW_REMINDER.source,
    month: String(rule.reminderMonth ?? 1),
    day: String(rule.reminderDay ?? 2),
    leadDays: rule.leadDays ?? 0,
    peaName: rule.account?.name ?? "?",
  };
}

function ReminderFields({ isEdit, rule, peaAccounts, t }: Readonly<ReminderFieldsProps>) {
  const initial = reminderDefaults(rule);
  const [source, setSource] = useState<"FIXED_DATE" | "PEA_FIFTH_ANNIVERSARY">(initial.source);
  const [month, setMonth] = useState(initial.month);
  const [day, setDay] = useState(initial.day);
  const pickTemplate = (m: number, d: number) => {
    setMonth(String(m));
    setDay(String(d));
  };

  const lead = <Input label={t("leadDaysField")} hint={t("leadDaysHint")} name="leadDays" type="number" min={0} max={90} defaultValue={initial.leadDays} />;
  const dateInputs = <ReminderDateInputs month={month} day={day} onMonth={setMonth} onDay={setDay} t={t} />;
  const templateSelect = <ReminderTemplateSelect onPick={pickTemplate} t={t} />;

  if (isEdit) {
    return (
      <>
        {source === "PEA_FIFTH_ANNIVERSARY" ? <FixedTarget>{t("reminderPea", { account: initial.peaName })}</FixedTarget> : dateInputs}
        {lead}
      </>
    );
  }
  return (
    <>
      <Select
        label={t("reminderSourceField")}
        name="reminderSource"
        value={source}
        onChange={(e) => setSource(e.target.value as typeof source)}
        options={[
          { value: "FIXED_DATE", label: t("reminderFixedDate") },
          { value: "PEA_FIFTH_ANNIVERSARY", label: t("reminderPeaOption"), disabled: peaAccounts.length === 0 },
        ]}
      />
      {source === "FIXED_DATE" ? <>{templateSelect}{dateInputs}</> : <PeaSelect peaAccounts={peaAccounts} t={t} />}
      {lead}
    </>
  );
}

function DcaFields({ isEdit, rule, holdings, t }: Readonly<HoldingFieldsProps>) {
  const figures = (
    <div className="grid grid-cols-2 gap-3">
      <Input required label={t("minCountField")} name="minCount" type="number" min={1} max={400} defaultValue={rule?.minCount ?? 1} />
      <Select label={t("dcaPeriodField")} name="dcaPeriod" defaultValue={rule?.dcaPeriod ?? "MONTH"} options={DCA_PERIODS.map((p) => ({ value: p, label: t(PERIOD_KEYS[p]) }))} />
    </div>
  );
  if (isEdit) {
    return (
      <>
        <FixedTarget>{rule?.holding?.name ?? rule?.holding?.ticker}</FixedTarget>
        {figures}
      </>
    );
  }
  if (holdings.length === 0) return <p className="text-xs text-[var(--muted)]">{t("noEligibleHoldings")}</p>;
  return (
    <>
      <Select
        label={t("holdingField")}
        name="holdingId"
        defaultValue=""
        required
        options={[{ value: "", label: t("holdingPlaceholder"), disabled: true }, ...holdings.map((h) => ({ value: h.id, label: holdingLabel(h) }))]}
      />
      {figures}
      <p className="text-xs text-[var(--muted)]">{t("dcaHint")}</p>
    </>
  );
}

function IndicatorFields({ rule, t }: Readonly<FieldsProps>) {
  return (
    <>
      <input type="hidden" name="indicator" value="BTC_MVRV_ZSCORE" />
      <FixedTarget>{t("indicatorMvrv")}</FixedTarget>
      <LevelsInput label={t("levelsField")} hint={t("indicatorLevelsHint")} defaultLevels={rule?.levelsPct?.length ? rule.levelsPct : DEFAULT_MVRV_LEVELS} />
      <p className="text-xs text-[var(--muted)]">{t("indicatorSource")}</p>
    </>
  );
}

export function PortfolioRuleFields({ kind, isEdit, rule, allAccounts, investmentAccounts, holdings, t }: Readonly<PortfolioRuleFieldsProps>) {
  const common = { isEdit, rule, t };
  switch (kind) {
    case "DRAWDOWN_FROM_PEAK":
      return <DrawdownFields {...common} holdings={holdings} />;
    case "CATEGORY_SHARE":
      return <CategoryShareFields {...common} holdings={holdings} />;
    case "AGGREGATE_BALANCE":
      return <AggregateBalanceFields {...common} accounts={allAccounts} />;
    case "SCHEDULED_REMINDER":
      return <ReminderFields {...common} peaAccounts={investmentAccounts.filter((a) => a.investmentSubtype === "PEA")} />;
    case "DCA_EXECUTION_COUNT":
      return <DcaFields {...common} holdings={holdings.filter((h) => h.name)} />;
    case "EXTERNAL_INDICATOR":
      return <IndicatorFields {...common} />;
  }
}
