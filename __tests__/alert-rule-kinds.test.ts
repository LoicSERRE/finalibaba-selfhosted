import { describe, expect, it } from "vitest";
import {
  countExecutedPurchases,
  drawdownFromPeak,
  evaluateBands,
  evaluateDrawdown,
  evaluateShare,
  mvrvZScore,
  previousPeriod,
  reminderDue,
  reminderOccurrence,
  shareState,
} from "@/lib/domain/alert-rule-kinds";

// v2.26 alert rule kinds: the pure decisions. Fictional figures throughout.
const DAY = 86_400_000;

describe("drawdownFromPeak", () => {
  it("measures the last close against the highest one", () => {
    expect(drawdownFromPeak([{ close: 80 }, { close: 100 }, { close: 75 }])).toEqual({ peak: 100, last: 75, drawdownPct: 25 });
  });

  it("is 0 at a new high, and null without data", () => {
    expect(drawdownFromPeak([{ close: 90 }, { close: 120 }])?.drawdownPct).toBe(0);
    expect(drawdownFromPeak([])).toBeNull();
  });
});

describe("evaluateDrawdown", () => {
  const LEVELS = [10, 20, 30];

  it("records the first state without firing", () => {
    expect(evaluateDrawdown(22, LEVELS, null)).toEqual({ fire: false, band: 2 });
  });

  it("fires on each deeper level, not on the same one again", () => {
    expect(evaluateDrawdown(12, LEVELS, 0)).toEqual({ fire: true, band: 1 });
    expect(evaluateDrawdown(18, LEVELS, 1)).toEqual({ fire: false, band: 1 });
    expect(evaluateDrawdown(31, LEVELS, 1)).toEqual({ fire: true, band: 3 });
  });

  it("re-arms as the price recovers, so a fall back fires again", () => {
    expect(evaluateDrawdown(15, LEVELS, 2)).toEqual({ fire: false, band: 1 });
    expect(evaluateDrawdown(21, LEVELS, 1)).toEqual({ fire: true, band: 2 });
  });

  it("takes the levels in any order", () => {
    expect(evaluateDrawdown(25, [30, 10, 20], 0)).toEqual({ fire: true, band: 2 });
  });
});

describe("evaluateBands", () => {
  const LEVELS = [0, 3, 5, 7];

  it("fires whenever the value moves to another band, either way", () => {
    expect(evaluateBands(3.4, LEVELS, 1)).toEqual({ fire: true, band: 2 });
    expect(evaluateBands(-0.2, LEVELS, 1)).toEqual({ fire: true, band: 0 });
    expect(evaluateBands(1.5, LEVELS, 1)).toEqual({ fire: false, band: 1 });
  });

  it("records the first state without firing", () => {
    expect(evaluateBands(8, LEVELS, null)).toEqual({ fire: false, band: 4 });
  });
});

describe("shareState / evaluateShare", () => {
  it("places a share against an optional minimum and maximum", () => {
    expect(shareState(2, 5, null)).toBe("BELOW");
    expect(shareState(6, 5, null)).toBe("WITHIN");
    expect(shareState(3.5, null, 3)).toBe("ABOVE");
    expect(shareState(4, 2, 5)).toBe("WITHIN");
  });

  it("fires on leaving the range and on coming back, never on the first check", () => {
    expect(evaluateShare("ABOVE", null)).toBe(false);
    expect(evaluateShare("ABOVE", "WITHIN")).toBe(true);
    expect(evaluateShare("WITHIN", "ABOVE")).toBe(true);
    expect(evaluateShare("ABOVE", "ABOVE")).toBe(false);
  });
});

describe("reminderOccurrence / reminderDue", () => {
  const now = new Date("2026-05-10T08:00:00.000Z");

  it("takes this year's date until the day has passed, then next year's", () => {
    expect(reminderOccurrence({ source: "FIXED_DATE", month: 5, day: 15 }, now)?.toISOString()).toBe("2026-05-15T00:00:00.000Z");
    expect(reminderOccurrence({ source: "FIXED_DATE", month: 5, day: 10 }, now)?.toISOString()).toBe("2026-05-10T00:00:00.000Z");
    expect(reminderOccurrence({ source: "FIXED_DATE", month: 1, day: 2 }, now)?.toISOString()).toBe("2027-01-02T00:00:00.000Z");
  });

  it("keeps a 29 February to the last day of February in other years", () => {
    expect(reminderOccurrence({ source: "FIXED_DATE", month: 2, day: 29 }, now)?.toISOString()).toBe("2027-02-28T00:00:00.000Z");
  });

  it("dates a PEA's reminder on its fifth anniversary, once", () => {
    const start = new Date("2021-05-12T00:00:00.000Z");
    expect(reminderOccurrence({ source: "PEA_FIFTH_ANNIVERSARY", peaStart: start }, now)?.toISOString()).toBe("2026-05-12T00:00:00.000Z");
    expect(reminderOccurrence({ source: "PEA_FIFTH_ANNIVERSARY", peaStart: start }, new Date("2026-06-01T00:00:00.000Z"))).toBeNull();
    expect(reminderOccurrence({ source: "PEA_FIFTH_ANNIVERSARY", peaStart: null }, now)).toBeNull();
  });

  it("is due from leadDays before the date, once per occurrence", () => {
    const occurrence = new Date("2026-05-15T00:00:00.000Z");
    expect(reminderDue(now, occurrence, 0, null)).toBe(false);
    expect(reminderDue(now, occurrence, 7, null)).toBe(true);
    expect(reminderDue(now, occurrence, 7, new Date(now.getTime() - DAY))).toBe(false);
    // Told last year: this year's occurrence is still due.
    expect(reminderDue(now, occurrence, 7, new Date("2025-05-14T00:00:00.000Z"))).toBe(true);
  });
});

describe("previousPeriod", () => {
  const now = new Date("2026-11-20T12:00:00.000Z");

  it("names the last closed month, quarter and year with their bounds", () => {
    expect(previousPeriod(now, "MONTH")).toEqual({ key: "2026-10", start: new Date("2026-10-01T00:00:00.000Z"), end: new Date("2026-11-01T00:00:00.000Z") });
    expect(previousPeriod(now, "QUARTER")).toEqual({ key: "2026-Q3", start: new Date("2026-07-01T00:00:00.000Z"), end: new Date("2026-10-01T00:00:00.000Z") });
    expect(previousPeriod(now, "YEAR")).toEqual({ key: "2025", start: new Date("2025-01-01T00:00:00.000Z"), end: new Date("2026-01-01T00:00:00.000Z") });
  });

  it("goes back across a year boundary", () => {
    expect(previousPeriod(new Date("2027-01-05T00:00:00.000Z"), "MONTH").key).toBe("2026-12");
    expect(previousPeriod(new Date("2027-02-05T00:00:00.000Z"), "QUARTER").key).toBe("2026-Q4");
  });
});

describe("countExecutedPurchases", () => {
  const tx = (label: string, amountCents: number, sourceEventType: string | null = null) => ({
    label, amountCents: BigInt(amountCents), sourceEventType,
  });

  it("counts the debits labelled with the position's name, pending plans left out", () => {
    const rows = [
      tx("World Fund - Sparplan ausgeführt", -50_00),
      tx("World Fund - Kauforder", -200_00),
      tx("world fund - Sparplan ausgeführt", -50_00, "TRADING_SAVINGSPLAN_EXECUTED"),
      tx("World Fund - Sparplan ausstehend", -50_00),
      tx("World Fund - Sparplan", -50_00, "TRADING_SAVINGSPLAN_EXECUTION_PENDING"),
      tx("World Fund - Verkaufsorder", 300_00),
      tx("World Fund Plus - Kauforder", -50_00),
    ];
    expect(countExecutedPurchases(rows, "World Fund")).toBe(3);
  });
});

describe("mvrvZScore", () => {
  it("is (market cap - realised cap) over the standard deviation of every market cap", () => {
    // Caps 100, 200, 300 (population std 81.65); the last MVRV of 1.5 puts the
    // realised cap at 200.
    const z = mvrvZScore([
      { marketCap: 100, mvrv: 1 },
      { marketCap: 200, mvrv: 1.2 },
      { marketCap: 300, mvrv: 1.5 },
    ]);
    expect(z).toBeCloseTo(100 / Math.sqrt(20_000 / 3), 10);
  });

  it("needs two points and a positive MVRV", () => {
    expect(mvrvZScore([{ marketCap: 100, mvrv: 1 }])).toBeNull();
    expect(mvrvZScore([{ marketCap: 100, mvrv: 1 }, { marketCap: 200, mvrv: 0 }])).toBeNull();
  });
});
