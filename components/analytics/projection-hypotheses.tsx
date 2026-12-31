"use client";

import { useTranslations } from "next-intl";
import type { ProjectedVehicle, ScenarioRates } from "@/lib/domain/projection";
import { formatCurrency } from "@/lib/utils/format";

export interface ProjectionHypothesesProps {
  /** % a year, as typed. */
  rates: ScenarioRates;
  liquidReturnPct: number;
  inflationPct: number;
  realTerms: boolean;
  vehicles: ProjectedVehicle[];
  hasCrypto: boolean;
  annualContributionCents: bigint | null;
  /** Where the contributions go: chosen in Settings, or as today's savings. */
  contributionSplit: { investedPct: number; chosen: boolean };
  /** The rate on projected gains (0-1), or null when no after-tax figure is shown. */
  effectiveTaxRate: number | null;
}

const pct = (value: number) => Math.round(value * 10) / 10;

/** Every assumption behind the projection, under the chart (v2.26). */
export function ProjectionHypotheses(p: Readonly<ProjectionHypothesesProps>) {
  const t = useTranslations("projectionChart.hypotheses");
  const carRates = p.vehicles.filter((v) => v.annualDepreciationRate > 0).map((v) => pct(v.annualDepreciationRate * 100));
  const lines: { key: string; text: string }[] = [
    { key: "invested", text: t("invested", { pessimistic: p.rates.pessimistic, central: p.rates.central, optimistic: p.rates.optimistic }) },
    { key: "savings", text: t("savings", { rate: p.liquidReturnPct }) },
  ];
  if (p.hasCrypto) lines.push({ key: "crypto", text: t("crypto") });
  if (p.vehicles.length > 0) {
    lines.push({
      key: "vehicles",
      text: carRates.length > 0 ? t("vehicles", { rates: carRates.map((rate) => t("vehicleRate", { rate })).join(", ") }) : t("vehiclesNoRate"),
    });
  }
  lines.push({ key: "fixed", text: t("fixed") });
  const after = [{ key: "unit", text: t(p.realTerms ? "realTerms" : "nominal", { rate: p.inflationPct }) }];
  if (p.effectiveTaxRate !== null) after.push({ key: "tax", text: t("tax", { rate: pct(p.effectiveTaxRate * 100) }) });

  return (
    <div className="mt-6 border-t border-[var(--border)] pt-4">
      <h3 className="text-xs font-medium text-[var(--muted)] uppercase tracking-wider mb-2">{t("title")}</h3>
      <ul className="space-y-1 text-xs text-[var(--muted)] list-disc pl-4">
        {lines.map((line) => (
          <li key={line.key} data-hypothesis={line.key}>{line.text}</li>
        ))}
        {p.annualContributionCents === null ? (
          <li data-hypothesis="contribution">{t("noContribution")}</li>
        ) : (
          <li data-hypothesis="contribution" className="amount">
            {t(p.contributionSplit.chosen ? "contributionChosen" : "contribution", {
              amount: formatCurrency(p.annualContributionCents, 0),
              investedPct: p.contributionSplit.investedPct,
              liquidPct: 100 - p.contributionSplit.investedPct,
            })}
          </li>
        )}
        {after.map((line) => (
          <li key={line.key} data-hypothesis={line.key}>{line.text}</li>
        ))}
      </ul>
      <p className="text-xs text-[var(--muted)] mt-2">{t("disclaimer")}</p>
    </div>
  );
}
