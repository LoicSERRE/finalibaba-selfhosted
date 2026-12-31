// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

// v2.26: three scenarios, current or constant euros, and the assumptions
// spelled out under the chart. Fictional figures throughout.
vi.mock("next-intl", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next-intl")>()),
  useTranslations: (ns: string) => (key: string, vars?: Record<string, unknown>) =>
    vars ? `${ns}.${key}(${Object.values(vars).join("|")})` : `${ns}.${key}`,
}));

import { createTranslator } from "next-intl";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";
import { ProjectionChart, type ProjectionChartProps } from "@/components/analytics/projection-chart";

const PROPS: ProjectionChartProps = {
  currentNetWorthCents: BigInt(150_000_00),
  liquidCents: BigInt(25_000_00),
  investedCents: BigInt(75_000_00),
  cryptoCents: 5_000_00,
  vehicles: [{ valueCents: 20_000_00, annualDepreciationRate: 0.08 }],
  annualContributionCents: BigInt(12_000_00),
  chosenInvestedShare: null,
  defaultLiquidReturnPct: 2.5,
  returnBasis: { measured: null, referencePct: 7, centralPct: 7 },
  effectiveTaxRate: 0,
  currentLatentTaxCents: 0,
};

const hypothesis = (key: string) => document.querySelector(`[data-hypothesis="${key}"]`)?.textContent ?? null;

const returnBasis = () => document.querySelector("[data-return-basis]")?.textContent ?? null;

afterEach(cleanup);

describe("ProjectionChart", () => {
  it("states every assumption under the chart", () => {
    render(<ProjectionChart {...PROPS} />);
    expect(hypothesis("invested")).toBe("projectionChart.hypotheses.invested(4|7|9)");
    expect(hypothesis("savings")).toBe("projectionChart.hypotheses.savings(2.5)");
    expect(hypothesis("crypto")).toBe("projectionChart.hypotheses.crypto");
    expect(hypothesis("vehicles")).toBe("projectionChart.hypotheses.vehicles(projectionChart.hypotheses.vehicleRate(8))");
    expect(hypothesis("fixed")).toBe("projectionChart.hypotheses.fixed");
    // 75 % of today's livrets + investments are investments: savings go the same way.
    expect(hypothesis("contribution")).toMatch(/^projectionChart\.hypotheses\.contribution\(.+\|75\|25\)$/);
    expect(hypothesis("unit")).toBe("projectionChart.hypotheses.nominal(2)");
    expect(hypothesis("tax")).toBeNull();
  });

  it("splits the contributions as chosen, 0 % included, and says so", () => {
    const hero = () => document.querySelector("p.text-3xl")?.textContent ?? "";
    render(<ProjectionChart {...PROPS} />);
    const asToday = hero();
    cleanup();
    render(<ProjectionChart {...PROPS} chosenInvestedShare={1} />);
    expect(hypothesis("contribution")).toMatch(/^projectionChart\.hypotheses\.contributionChosen\(.+\|100\|0\)$/);
    expect(hero()).not.toBe(asToday);
    cleanup();
    render(<ProjectionChart {...PROPS} chosenInvestedShare={0} />);
    expect(hypothesis("contribution")).toMatch(/^projectionChart\.hypotheses\.contributionChosen\(.+\|0\|100\)$/);
  });

  it("follows the rates as they are typed", () => {
    render(<ProjectionChart {...PROPS} />);
    fireEvent.change(screen.getByLabelText("projectionChart.scenario.pessimistic"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("projectionChart.inflationLabel"), { target: { value: "3.5" } });
    expect(hypothesis("invested")).toBe("projectionChart.hypotheses.invested(3|7|9)");
    expect(hypothesis("unit")).toBe("projectionChart.hypotheses.nominal(3.5)");
  });

  it("switches to constant euros and lowers the central figure", () => {
    render(<ProjectionChart {...PROPS} />);
    const hero = () => document.querySelector("p.text-3xl")?.textContent ?? "";
    const nominal = hero();
    fireEvent.click(screen.getByText("projectionChart.unit.real"));
    expect(hypothesis("unit")).toBe("projectionChart.hypotheses.realTerms(2)");
    expect(hero()).not.toBe(nominal);
  });

  it("leaves out the crypto and vehicle lines when there are none, and adds the tax line when it applies", () => {
    render(<ProjectionChart {...PROPS} cryptoCents={0} vehicles={[]} annualContributionCents={null} effectiveTaxRate={0.3} />);
    expect(hypothesis("crypto")).toBeNull();
    expect(hypothesis("vehicles")).toBeNull();
    expect(hypothesis("contribution")).toBe("projectionChart.hypotheses.noContribution");
    expect(hypothesis("tax")).toBe("projectionChart.hypotheses.tax(30)");
  });

  it("starts from the measured rate, 3 points under and 2 above, still editable", () => {
    render(<ProjectionChart {...PROPS} returnBasis={{ measured: { pct: 20, months: 24 }, referencePct: 7, centralPct: 9.17 }} />);
    expect(hypothesis("invested")).toBe("projectionChart.hypotheses.invested(6.17|9.17|11.17)");
    expect(returnBasis()).toBe("projectionChart.measuredReturn(20|24|9.17|7)");
    fireEvent.change(screen.getByLabelText("projectionChart.scenario.central"), { target: { value: "5" } });
    expect(hypothesis("invested")).toBe("projectionChart.hypotheses.invested(6.17|5|11.17)");
  });

  it("says so when there is not enough history to measure a return", () => {
    render(<ProjectionChart {...PROPS} />);
    expect(returnBasis()).toBe("projectionChart.noMeasuredReturn(7)");
  });
});

// The real strings: a rate with decimals has to read as one in each language.
describe("measured return wording", () => {
  const vars = { measured: 20, months: 24, central: 9.17, reference: 7 };

  it("reads as asked in French", () => {
    const t = createTranslator({ locale: "fr", messages: fr, namespace: "projectionChart" });
    expect(t("measuredReturn", vars)).toBe(
      "Ton rendement mesuré : 20 %/an sur 24 mois. Taux retenu : 9,17 %, mélangé avec une référence de 7 %.",
    );
    expect(t("hypotheses.invested", { pessimistic: 6.17, central: 9.17, optimistic: 11.17 })).toContain("9,17 % (central)");
  });

  it("reads the same in English, one month in the singular", () => {
    const t = createTranslator({ locale: "en", messages: en, namespace: "projectionChart" });
    expect(t("measuredReturn", vars)).toBe(
      "Your measured return: 20%/year over 24 months. Rate used: 9.17%, blended with a reference of 7%.",
    );
    expect(t("measuredReturn", { ...vars, months: 1 })).toContain("over 1 month.");
  });
});

describe("the assumptions' figures", () => {
  // [key, extra values, French, English]
  const LINES: [string, Record<string, string | number>, string, string][] = [
    ["savings", { rate: 2.1 }, "2,1 %", "2.1%"],
    ["tax", { rate: 18.6 }, "18,6 %", "18.6%"],
    ["nominal", { rate: 2.5 }, "2,5 %", "2.5%"],
    ["realTerms", { rate: 2.5 }, "2,5 %", "2.5%"],
    ["vehicleRate", { rate: 12.5 }, "12,5 %", "12.5%"],
    ["invested", { pessimistic: 4.25, central: 7.25, optimistic: 9.25 }, "7,25 %", "7.25%"],
  ];

  it.each(LINES)("%s follows the language's decimal separator", (key, vars, french, english) => {
    const inFrench = createTranslator({ locale: "fr", messages: fr, namespace: "projectionChart.hypotheses" });
    const inEnglish = createTranslator({ locale: "en", messages: en, namespace: "projectionChart.hypotheses" });
    expect(inFrench(key as "tax", vars as { rate: number })).toContain(french);
    expect(inEnglish(key as "tax", vars as { rate: number })).toContain(english);
  });

  it("states a chosen split in full", () => {
    const t = createTranslator({ locale: "fr", messages: fr, namespace: "projectionChart.hypotheses" });
    expect(t("contributionChosen", { amount: "12 000 €", investedPct: 80, liquidPct: 20 })).toBe(
      "Versements : 12 000 € par an (épargne mensuelle déclarée), répartis selon ton réglage : 80 % en placements, 20 % en livrets.",
    );
  });
});
