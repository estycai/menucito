import { describe, expect, it } from "vitest";
import {
  localesUsage,
  maxLocalesFor,
  pickLocalesToKeep,
  planAnnualSavingsCents,
  planChargeCents,
  planLimitsFor,
  planMonthlyEquivalentCents,
} from "./plans";

describe("plan prices", () => {
  it("charges the monthly price once a month", () => {
    expect(planChargeCents("pro", "monthly")).toBe(800_000);
    expect(planMonthlyEquivalentCents("pro", "monthly")).toBe(800_000);
  });

  it("gives 20% off when billed yearly", () => {
    expect(planChargeCents("pro", "annual")).toBe(7_680_000);
    expect(planMonthlyEquivalentCents("pro", "annual")).toBe(640_000);
    expect(planAnnualSavingsCents("pro")).toBe(1_920_000);
  });

  it("keeps the free plan free in both cycles", () => {
    expect(planChargeCents("basic", "monthly")).toBe(0);
    expect(planChargeCents("basic", "annual")).toBe(0);
    expect(planAnnualSavingsCents("basic")).toBe(0);
  });

  it("includes Reports only in Pro", () => {
    expect(planLimitsFor("basic").reports).toBe(false);
    expect(planLimitsFor("pro").reports).toBe(true);
  });

  it("caps locales by plan and honors manual override", () => {
    expect(maxLocalesFor({ plan: "basic" })).toBe(1);
    expect(maxLocalesFor({ plan: "pro" })).toBe(2);
    expect(maxLocalesFor({ plan: "unknown" })).toBe(1);
    expect(maxLocalesFor({ plan: "basic", maxLocalesOverride: 5 })).toBe(5);
    expect(maxLocalesFor({ plan: "pro", maxLocalesOverride: null })).toBe(2);
  });

  it("does not count paused locales as used", () => {
    const free = { plan: "basic" };
    expect(localesUsage(free, [{ paused: false }])).toEqual({ used: 1, max: 1, canAdd: false });
    expect(localesUsage(free, [{ paused: false }, { paused: true }])).toEqual({ used: 1, max: 1, canAdd: false });
    expect(localesUsage({ plan: "pro" }, [{ paused: false }, { paused: true }])).toEqual({ used: 1, max: 2, canAdd: true });
  });

  it("keeps canAdd true up to the override on a Pro plan", () => {
    const account = { plan: "pro", maxLocalesOverride: 5 };
    const locales = (n: number) => Array.from({ length: n }, () => ({ paused: false }));
    expect(localesUsage(account, locales(4)).canAdd).toBe(true);
    expect(localesUsage(account, locales(5))).toEqual({ used: 5, max: 5, canAdd: false });
  });
});

describe("pickLocalesToKeep", () => {
  const locales = [{ id: "a" }, { id: "b" }, { id: "c" }];
  it("keeps the oldest ones", () => {
    expect(pickLocalesToKeep(locales, 1)).toEqual(["a"]);
    expect(pickLocalesToKeep(locales, 2)).toEqual(["a", "b"]);
  });
  it("keeps all when unlimited or when there is room, and none at 0", () => {
    expect(pickLocalesToKeep(locales, null)).toEqual(["a", "b", "c"]);
    expect(pickLocalesToKeep(locales, 9)).toEqual(["a", "b", "c"]);
    expect(pickLocalesToKeep(locales, 0)).toEqual([]);
  });
});