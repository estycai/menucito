import { describe, expect, it } from "vitest";
import {
  localesUsage,
  maxLocalesFor,
  pickLocalesToKeep,
  planAnnualSavingsCents,
  planChargeCents,
  planLimitsFor,
  planMonthlyEquivalentCents,
  planName,
  PLAN_LIMITS,
} from "./plans";

describe("plan prices", () => {
  it("uses the explicit monthly prices", () => {
    expect(planChargeCents("basic", "monthly")).toBe(699_000);
    expect(planChargeCents("pro", "monthly")).toBe(1_399_000);
    expect(planMonthlyEquivalentCents("pro", "monthly")).toBe(1_399_000);
  });

  it("charges the annual price per month times twelve", () => {
    expect(planChargeCents("basic", "annual")).toBe(7_308_000);
    expect(planChargeCents("pro", "annual")).toBe(14_628_000);
    expect(planMonthlyEquivalentCents("pro", "annual")).toBe(1_219_000);
    expect(planAnnualSavingsCents("pro")).toBe(1_399_000 * 12 - 14_628_000);
  });

  it("adds extra locales only on Pro", () => {
    expect(planChargeCents("pro", "monthly", 0)).toBe(1_399_000);
    expect(planChargeCents("pro", "monthly", 1)).toBe(1_399_000 + 699_000);
    expect(planChargeCents("pro", "monthly", 3)).toBe(1_399_000 + 3 * 699_000);
    expect(planChargeCents("pro", "annual", 1)).toBe(14_628_000 + 7_308_000);
    expect(planChargeCents("basic", "monthly", 2)).toBe(699_000);
  });

  it("keeps the free plan free in both cycles", () => {
    expect(planChargeCents("free", "monthly")).toBe(0);
    expect(planChargeCents("free", "annual")).toBe(0);
    expect(planAnnualSavingsCents("free")).toBe(0);
  });

  it("includes Reports only in Pro", () => {
    expect(planLimitsFor("basic").reports).toBe(false);
    expect(planLimitsFor("pro").reports).toBe(true);
  });

  it("gives unknown plans the free limits", () => {
    expect(planLimitsFor("enterprise")).toBe(PLAN_LIMITS.free);
    expect(planLimitsFor("")).toBe(PLAN_LIMITS.free);
    expect(planName("enterprise")).toBe("Gratis");
    expect(planName("basic")).toBe("Común");
  });

  it("caps locales by plan, extra locales only on Pro, and honors manual override", () => {
    expect(maxLocalesFor({ plan: "free" })).toBe(1);
    expect(maxLocalesFor({ plan: "basic" })).toBe(1);
    expect(maxLocalesFor({ plan: "pro" })).toBe(2);
    expect(maxLocalesFor({ plan: "pro", extraLocales: 2 })).toBe(4);
    expect(maxLocalesFor({ plan: "basic", extraLocales: 2 })).toBe(1);
    expect(maxLocalesFor({ plan: "unknown" })).toBe(1);
    expect(maxLocalesFor({ plan: "basic", maxLocalesOverride: 5 })).toBe(5);
    expect(maxLocalesFor({ plan: "pro", maxLocalesOverride: null })).toBe(2);
  });

  it("does not count paused locales as used", () => {
    const free = { plan: "free" };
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