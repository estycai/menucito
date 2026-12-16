import { describe, expect, it } from "vitest";
import {
  addBillingCycle,
  billingCheckoutSchema,
  billingDaysLeft,
  billingPeriodStart,
  isPaidActive,
  PLAN_CHANGE_MIN_CHARGE_CENTS,
  prorateUpgradeCents,
} from "./billing";

describe("addBillingCycle", () => {
  it("adds one month or twelve", () => {
    expect(addBillingCycle(new Date("2026-03-15T10:00:00Z"), "monthly").toISOString()).toBe("2026-04-15T10:00:00.000Z");
    expect(addBillingCycle(new Date("2026-03-15T10:00:00Z"), "annual").toISOString()).toBe("2027-03-15T10:00:00.000Z");
  });
  it("clamps the day to the end of shorter months", () => {
    expect(addBillingCycle(new Date("2026-01-31T00:00:00Z"), "monthly").toISOString()).toBe("2026-02-28T00:00:00.000Z");
    expect(addBillingCycle(new Date("2028-02-29T00:00:00Z"), "annual").toISOString()).toBe("2029-02-28T00:00:00.000Z");
  });
});

describe("isPaidActive", () => {
  const paidUntil = new Date("2026-05-01T00:00:00Z");
  it("is active inside the period and the grace days, and not after", () => {
    expect(isPaidActive({ paidUntil }, new Date("2026-04-30T00:00:00Z"))).toBe(true);
    expect(isPaidActive({ paidUntil }, new Date("2026-05-05T23:00:00Z"))).toBe(true);
    expect(isPaidActive({ paidUntil }, new Date("2026-05-06T00:00:00Z"))).toBe(false);
    expect(isPaidActive({ paidUntil: null }, new Date())).toBe(false);
  });
});

describe("billingCheckoutSchema", () => {
  it("accepts paid plans only", () => {
    expect(billingCheckoutSchema.safeParse({ plan: "pro", cycle: "annual" }).success).toBe(true);
    expect(billingCheckoutSchema.safeParse({ plan: "free", cycle: "monthly" }).success).toBe(false);
  });
});

describe("plan change proration (26)", () => {
  const start = new Date(Date.UTC(2026, 0, 1));
  const end = new Date(Date.UTC(2026, 0, 31));

  it("charges the difference for the share of the period left, in whole pesos", () => {
    const now = new Date(Date.UTC(2026, 0, 16));
    // (9.990 - 5.990) x 15/30 = 2.000
    expect(prorateUpgradeCents({ currentAmountCents: 599_000, newAmountCents: 999_000, periodStart: start, periodEnd: end, now })).toBe(200_000);
    expect(billingDaysLeft(end, now)).toBe(15);
  });

  it("is free under the minimum, after the period or when not more expensive", () => {
    const lastHour = new Date(end.getTime() - 60 * 60 * 1000);
    expect(prorateUpgradeCents({ currentAmountCents: 599_000, newAmountCents: 999_000, periodStart: start, periodEnd: end, now: lastHour })).toBe(0);
    expect(prorateUpgradeCents({ currentAmountCents: 599_000, newAmountCents: 999_000, periodStart: start, periodEnd: end, now: end })).toBe(0);
    expect(prorateUpgradeCents({ currentAmountCents: 999_000, newAmountCents: 599_000, periodStart: start, periodEnd: end, now: start })).toBe(0);
    expect(PLAN_CHANGE_MIN_CHARGE_CENTS).toBe(10_000);
  });

  it("goes one cycle back for the period start", () => {
    expect(billingPeriodStart(new Date(Date.UTC(2026, 2, 31)), "monthly").toISOString()).toBe("2026-02-28T00:00:00.000Z");
    expect(billingPeriodStart(new Date(Date.UTC(2027, 11, 15)), "annual").toISOString()).toBe("2026-12-15T00:00:00.000Z");
  });
});
