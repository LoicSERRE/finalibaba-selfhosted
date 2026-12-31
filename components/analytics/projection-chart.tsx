"use client";

import { useMemo, useState } from "react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  CartesianGrid,
} from "recharts";
import { useTranslations } from "next-intl";
import {
  contributionInvestedShare,
  projectScenarios,
  scenarioRatesAround,
  vehiclesValueCents,
  type ProjectedVehicle,
  type ProjectionPoint,
  type ProjectionReturnBasis,
  type ScenarioRates,
} from "@/lib/domain/projection";
import { formatCurrency } from "@/lib/utils/format";
import { ProjectionHypotheses } from "@/components/analytics/projection-hypotheses";

const HORIZONS = [10, 20, 30, 40] as const;
const DEFAULT_HORIZON_YEARS = 30;
const DEFAULT_INFLATION_PCT = 2;
const SCENARIOS = ["pessimistic", "central", "optimistic"] as const;
type Scenario = (typeof SCENARIOS)[number];

type T = ReturnType<typeof useTranslations>;

export interface ProjectionChartProps {
  /** Before latent tax: what the parts below add back up to. */
  currentNetWorthCents: bigint;
  /** Savings accounts (livrets): compound at the savings rate. */
  liquidCents: bigint;
  /** Investments and company savings plans, crypto excluded. */
  investedCents: bigint;
  /** Held at today's value: no return is assumed for crypto. */
  cryptoCents: number;
  /** Each car, losing its own yearly rate. */
  vehicles: ProjectedVehicle[];
  /** null = no declared monthly savings: growth of today's assets only. */
  annualContributionCents: bigint | null;
  /** The share of it the user chose to invest (0-1), null = split as today. */
  chosenInvestedShare: number | null;
  /** The balance-weighted rate of the savings accounts, % a year. */
  defaultLiquidReturnPct: number;
  /** The starting central rate, and the measured return it comes from. */
  returnBasis: ProjectionReturnBasis;
  /** Gain-weighted latent-tax rate (0-1); 0 hides the after-tax figures. */
  effectiveTaxRate: number;
  currentLatentTaxCents: number;
}

/**
 * Long-term projection (v1.14, scenarios v2.26): an exploration tool, its
 * assumptions typed live and never stored. Three invested returns starting
 * around the portfolio's own (projectionReturnBasis), a savings return,
 * inflation for constant euros, and the assumptions spelled out under the
 * chart (lib/domain/projection.ts projectScenarios).
 */
export function ProjectionChart(props: Readonly<ProjectionChartProps>) {
  const t = useTranslations("projectionChart");
  const [rates, setRates] = useState<ScenarioRates>(() => scenarioRatesAround(props.returnBasis.centralPct));
  const [liquidReturnPct, setLiquidReturnPct] = useState(props.defaultLiquidReturnPct);
  const [inflationPct, setInflationPct] = useState(DEFAULT_INFLATION_PCT);
  const [realTerms, setRealTerms] = useState(false);
  const [horizonYears, setHorizonYears] = useState<number>(DEFAULT_HORIZON_YEARS);
  const showAfterTax = props.effectiveTaxRate > 0 || props.currentLatentTaxCents > 0;

  const liquid = Number(props.liquidCents);
  const invested = Number(props.investedCents);
  const investedShare = contributionInvestedShare({
    liquidCurrentCents: liquid,
    investedCurrentCents: invested,
    chosenInvestedShare: props.chosenInvestedShare,
  });
  const contribution = props.annualContributionCents === null ? 0 : Number(props.annualContributionCents);

  const scenarios = useMemo(
    () =>
      projectScenarios({
        liquidCurrentCents: liquid,
        investedCurrentCents: invested,
        cryptoCurrentCents: props.cryptoCents,
        vehicles: props.vehicles,
        fixedCurrentCents:
          Number(props.currentNetWorthCents) - liquid - invested - props.cryptoCents - vehiclesValueCents(props.vehicles, 0),
        annualContributionCents: contribution,
        chosenInvestedShare: props.chosenInvestedShare,
        liquidReturnRate: liquidReturnPct / 100,
        investedReturnRates: {
          pessimistic: rates.pessimistic / 100,
          central: rates.central / 100,
          optimistic: rates.optimistic / 100,
        },
        horizonYears,
        inflationRate: inflationPct / 100,
        realTerms,
        effectiveTaxRate: props.effectiveTaxRate,
        currentLatentTaxCents: props.currentLatentTaxCents,
      }),
    [liquid, invested, props.cryptoCents, props.vehicles, props.currentNetWorthCents, contribution, props.chosenInvestedShare, liquidReturnPct, rates, horizonYears, inflationPct, realTerms, props.effectiveTaxRate, props.currentLatentTaxCents],
  );

  const figure = (p: ProjectionPoint) => (showAfterTax ? p.netWorthAfterTaxCents : p.netWorthCents);

  return (
    <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl p-6">
      <div className="mb-6">
        <h2 className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider mb-1">{t("title")}</h2>
        <p className="text-xs text-[var(--muted)]">{t(realTerms ? "realTermsNote" : "nominalNote")}</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-8 lg:gap-10">
        <ProjectionControls
          t={t}
          rates={rates}
          onRates={setRates}
          returnBasis={props.returnBasis}
          liquidReturnPct={liquidReturnPct}
          onLiquidReturnPct={setLiquidReturnPct}
          inflationPct={inflationPct}
          onInflationPct={setInflationPct}
          realTerms={realTerms}
          onRealTerms={setRealTerms}
          horizonYears={horizonYears}
          onHorizonYears={setHorizonYears}
        />

        <div className="space-y-4">
          <ProjectionHero
            t={t}
            horizonYears={horizonYears}
            central={scenarios.central[horizonYears]}
            low={figure(scenarios.pessimistic[horizonYears])}
            high={figure(scenarios.optimistic[horizonYears])}
            showAfterTax={showAfterTax}
          />
          <ProjectionPlot t={t} scenarios={scenarios} figure={figure} showAfterTax={showAfterTax} />
        </div>
      </div>

      <ProjectionHypotheses
        rates={rates}
        liquidReturnPct={liquidReturnPct}
        inflationPct={inflationPct}
        realTerms={realTerms}
        vehicles={props.vehicles}
        hasCrypto={props.cryptoCents > 0}
        annualContributionCents={props.annualContributionCents}
        contributionSplit={{ investedPct: Math.round(investedShare * 100), chosen: props.chosenInvestedShare !== null }}
        effectiveTaxRate={showAfterTax ? props.effectiveTaxRate : null}
      />
    </div>
  );
}

interface RateInputProps {
  id: string;
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
}

/** No spinner on the input: it reserves the room a rate like 11.79 needs in a third of the column. */
function RateInput({ id, label, value, onChange, min = 0 }: Readonly<RateInputProps>) {
  return (
    <div>
      <label htmlFor={id} className="text-xs text-[var(--muted)]">{label}</label>
      <div className="flex items-baseline gap-1 border-b border-[var(--border)] focus-within:border-[var(--accent)] pb-1 mt-1 transition-colors">
        <input
          id={id}
          type="number"
          inputMode="decimal"
          min={min}
          max="20"
          step="0.5"
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="w-full min-w-0 min-h-[44px] bg-transparent text-lg font-semibold text-[var(--foreground)] focus:outline-none tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
        />
        <span className="text-sm text-[var(--muted)] shrink-0">%</span>
      </div>
    </div>
  );
}

interface SegmentedOption {
  value: string;
  label: string;
}

interface SegmentedProps {
  label: string;
  options: readonly SegmentedOption[];
  value: string;
  onChange: (value: string) => void;
  columns: string;
}

function Segmented({ label, options, value, onChange, columns }: Readonly<SegmentedProps>) {
  return (
    <div>
      <span className="text-xs text-[var(--muted)] block mb-1.5">{label}</span>
      <div className={`grid ${columns} gap-1 bg-[var(--surface-elevated)] rounded-lg p-1`}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            onClick={() => onChange(option.value)}
            aria-pressed={value === option.value}
            className={`text-sm font-medium whitespace-nowrap px-2 py-1.5 rounded-md min-h-[44px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
              value === option.value
                ? "bg-[var(--surface)] text-[var(--foreground)] shadow-sm"
                : "text-[var(--muted)] hover:text-[var(--foreground)]"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

interface ReturnBasisNoteProps {
  t: T;
  basis: ProjectionReturnBasis;
}

/** Where the starting central rate comes from; typing another one leaves it as is. */
function ReturnBasisNote({ t, basis }: Readonly<ReturnBasisNoteProps>) {
  return (
    <p data-return-basis className="text-xs text-[var(--muted)] mt-2">
      {basis.measured === null
        ? t("noMeasuredReturn", { reference: basis.referencePct })
        : t("measuredReturn", {
            measured: basis.measured.pct,
            months: basis.measured.months,
            central: basis.centralPct,
            reference: basis.referencePct,
          })}
    </p>
  );
}

interface ProjectionControlsProps {
  t: T;
  rates: ScenarioRates;
  onRates: (rates: ScenarioRates) => void;
  returnBasis: ProjectionReturnBasis;
  liquidReturnPct: number;
  onLiquidReturnPct: (value: number) => void;
  inflationPct: number;
  onInflationPct: (value: number) => void;
  realTerms: boolean;
  onRealTerms: (value: boolean) => void;
  horizonYears: number;
  onHorizonYears: (value: number) => void;
}

function ProjectionControls(p: Readonly<ProjectionControlsProps>) {
  const { t } = p;
  return (
    <div className="space-y-5 lg:border-r lg:border-[var(--border)] lg:pr-8">
      <fieldset>
        <legend className="text-xs text-[var(--muted)] mb-1">{t("investedReturnLabel")}</legend>
        <div className="grid grid-cols-3 gap-3">
          {SCENARIOS.map((s) => (
            <RateInput
              key={s}
              id={`projection-rate-${s}`}
              label={t(`scenario.${s}`)}
              value={p.rates[s]}
              min={-20}
              onChange={(value) => p.onRates({ ...p.rates, [s]: value })}
            />
          ))}
        </div>
        <ReturnBasisNote t={t} basis={p.returnBasis} />
      </fieldset>
      <div className="grid grid-cols-2 gap-3">
        <RateInput id="projection-return-liquid" label={t("liquidReturnLabel")} value={p.liquidReturnPct} onChange={p.onLiquidReturnPct} />
        <RateInput id="projection-inflation" label={t("inflationLabel")} value={p.inflationPct} onChange={p.onInflationPct} />
      </div>
      <Segmented
        label={t("unitLabel")}
        options={[
          { value: "nominal", label: t("unit.nominal") },
          { value: "real", label: t("unit.real") },
        ]}
        value={p.realTerms ? "real" : "nominal"}
        onChange={(v) => p.onRealTerms(v === "real")}
        columns="grid-cols-2"
      />
      <Segmented
        label={t("horizonSelectorLabel")}
        options={HORIZONS.map((years) => ({ value: String(years), label: t("horizonOption", { years }) }))}
        value={String(p.horizonYears)}
        onChange={(v) => p.onHorizonYears(Number(v))}
        columns="grid-cols-4 lg:grid-cols-2"
      />
    </div>
  );
}

interface ProjectionHeroProps {
  t: T;
  horizonYears: number;
  central: ProjectionPoint;
  low: number;
  high: number;
  showAfterTax: boolean;
}

/** The central scenario at the chosen horizon, the other two as its range. */
function ProjectionHero({ t, horizonYears, central, low, high, showAfterTax }: Readonly<ProjectionHeroProps>) {
  return (
    <div>
      <p className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider">{t("heroLabel")}</p>
      <p className="text-3xl sm:text-4xl font-bold text-[var(--accent-text)] tabular-nums mt-1 amount">
        {formatCurrency(showAfterTax ? central.netWorthAfterTaxCents : central.netWorthCents, 0)}
      </p>
      <p className="text-sm text-[var(--muted)] mt-1">{t("horizonLabel", { years: horizonYears })}</p>
      <p className="text-xs text-[var(--muted)] mt-0.5 amount">
        {t("rangeNote", { low: formatCurrency(low, 0), high: formatCurrency(high, 0) })}
      </p>
      {showAfterTax ? (
        <p className="text-xs text-[var(--muted)] mt-0.5 amount">
          {t("beforeTaxCalloutNote", { amount: formatCurrency(central.netWorthCents, 0) })}
        </p>
      ) : null}
    </div>
  );
}

interface ProjectionPlotProps {
  t: T;
  scenarios: Record<Scenario, ProjectionPoint[]>;
  figure: (p: ProjectionPoint) => number;
  showAfterTax: boolean;
}

function ProjectionPlot({ t, scenarios, figure, showAfterTax }: Readonly<ProjectionPlotProps>) {
  const currentYear = new Date().getFullYear();
  const data = scenarios.central.map((p, i) => ({
    year: currentYear + p.year,
    pessimistic: figure(scenarios.pessimistic[i]),
    central: figure(p),
    optimistic: figure(scenarios.optimistic[i]),
  }));
  const seriesName = (s: Scenario) => t(`scenario.${s}`) + (showAfterTax ? ` (${t("afterTaxShort")})` : "");
  return (
    <div role="img" aria-label={t("ariaLabel")}>
      <ResponsiveContainer width="100%" height={276}>
        {/* accessibilityLayer off: Recharts 3 would give the <svg> a tabIndex
            and leave a stuck focus ring after a tap on mobile. */}
        <AreaChart data={data} margin={{ top: 4, right: 16, left: 8, bottom: 0 }} accessibilityLayer={false}>
          <defs>
            <linearGradient id="projectionGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="var(--accent)" stopOpacity={0.25} />
              <stop offset="95%" stopColor="var(--accent)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
          <XAxis dataKey="year" tick={{ fill: "var(--muted)", fontSize: 12 }} axisLine={false} tickLine={false} />
          <YAxis tickFormatter={(v) => formatCurrency(v, 0)} tick={{ fill: "var(--muted)", fontSize: 11 }} axisLine={false} tickLine={false} width={78} />
          <Tooltip
            contentStyle={{ background: "var(--surface-elevated)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--foreground)", fontSize: 13 }}
            formatter={(value, name) => [value == null ? "-" : formatCurrency(Number(value), 0), name]}
          />
          {/* The axis' top label is centred on the edge of the plot, so half of it
              reaches up into the legend without this padding. */}
          <Legend position="top" wrapperStyle={{ fontSize: 12, color: "var(--muted)", paddingBottom: 16 }} />
          <Line type="monotone" dataKey="optimistic" name={seriesName("optimistic")} stroke="var(--positive)" strokeWidth={1.5} strokeDasharray="5 5" legendType="plainline" dot={false} isAnimationActive={false} />
          <Area type="monotone" dataKey="central" name={seriesName("central")} stroke="var(--accent)" strokeWidth={2} fill="url(#projectionGradient)" legendType="plainline" dot={false} activeDot={{ r: 4, fill: "var(--accent)" }} isAnimationActive={false} />
          <Line type="monotone" dataKey="pessimistic" name={seriesName("pessimistic")} stroke="var(--negative)" strokeWidth={1.5} strokeDasharray="5 5" legendType="plainline" dot={false} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
