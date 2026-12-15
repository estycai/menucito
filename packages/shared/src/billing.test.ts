import { describe, expect, it } from "vitest";
import { addBillingCycle, billingCheckoutSchema, isPaidActive } from "./billing";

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
