// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

// v2.26: three scenarios, current or constant euros, and the assumptions
// spelled out under the chart. Fictional figures throughout.
vi.mock("next-intl", () => ({
  useTranslations: (ns: string) => (key: string, vars?: Record<string, unknown>) =>
    vars ? `${ns}.${key}(${Object.values(vars).join("|")})` : `${ns}.${key}`,
}));

import { ProjectionChart, type ProjectionChartProps } from "@/components/analytics/projection-chart";

const PROPS: ProjectionChartProps = {
  currentNetWorthCents: BigInt(150_000_00),
  liquidCents: BigInt(25_000_00),
  investedCents: BigInt(75_000_00),
  cryptoCents: 5_000_00,
  vehicles: [{ valueCents: 20_000_00, annualDepreciationRate: 0.08 }],
  annualContributionCents: BigInt(12_000_00),
  defaultLiquidReturnPct: 2.5,
  effectiveTaxRate: 0,
  currentLatentTaxCents: 0,
};

const hypothesis = (key: string) => document.querySelector(`[data-hypothesis="${key}"]`)?.textContent ?? null;

afterEach(cleanup);

describe("ProjectionChart", () => {
  it("states every assumption under the chart", () => {
    render(<ProjectionChart {...PROPS} />);
    expect(hypothesis("invested")).toBe("projectionChart.hypotheses.invested(4|7|9)");
    expect(hypothesis("savings")).toBe("projectionChart.hypotheses.savings(2.5)");
    expect(hypothesis("crypto")).toBe("projectionChart.hypotheses.crypto");
    expect(hypothesis("vehicles")).toBe("projectionChart.hypotheses.vehicles(8 %)");
    expect(hypothesis("fixed")).toBe("projectionChart.hypotheses.fixed");
    // 75 % of today's livrets + investments are investments: savings go the same way.
    expect(hypothesis("contribution")).toMatch(/^projectionChart\.hypotheses\.contribution\(.+\|75\|25\)$/);
    expect(hypothesis("unit")).toBe("projectionChart.hypotheses.nominal(2)");
    expect(hypothesis("tax")).toBeNull();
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
});
