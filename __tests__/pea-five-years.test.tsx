// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

// v2.25.1: a PEA's fifth anniversary and the "kept past 5 years" choice.
vi.mock("@/lib/actions/tax-profile", () => ({ setPeaKeptPastFiveYears: vi.fn() }));

import { PeaFiveYears } from "@/components/account-detail/pea-five-years";

/** Echoes its interpolation values, so the date the component computed is visible. */
const td = ((key: string, vars?: Record<string, unknown>) =>
  vars ? `${key}(${Object.values(vars).join("|")})` : key) as unknown as Parameters<typeof PeaFiveYears>[0]["td"];

const NOW = new Date("2026-12-18T12:00:00.000Z");

function show(firstPayIn: Date | null, kept = false) {
  render(<PeaFiveYears td={td} accountId="pea" firstPayIn={firstPayIn} keptPastFiveYears={kept} intlLocale="fr-FR" now={NOW} />);
}

afterEach(cleanup);

describe("PeaFiveYears", () => {
  it("names the day the 5 years are reached, from the first pay-in", () => {
    show(new Date("2025-01-15T00:00:00.000Z"));
    expect(screen.getByText("pea.fiveYearsOn(15 janvier 2030)")).toBeTruthy();
  });

  it("says when they were reached once they have been", () => {
    show(new Date("2021-03-01T00:00:00.000Z"));
    expect(screen.getByText("pea.fiveYearsReached(1 mars 2026)")).toBeTruthy();
  });

  it("asks for the first pay-in when there is none", () => {
    show(null);
    expect(screen.getByText("pea.noFirstPayIn")).toBeTruthy();
  });

  it("shows the choice as saved, and sends it under the name the action reads", () => {
    show(null, true);
    const box = screen.getByRole("checkbox") as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.name).toBe("peaKeptPastFiveYears");
    expect((document.querySelector('input[name="id"]') as HTMLInputElement).value).toBe("pea");
  });
});
