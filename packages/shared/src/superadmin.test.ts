import { describe, expect, it } from "vitest";
import {
  computeManualPaidUntil,
  createManualPaymentSchema,
  formatDayMonthAr,
  isManualPlanExpiringSoon,
  shouldShowExpiryPopupToday,
  SUPPORT_PERMISSIONS,
} from "./superadmin";

describe("computeManualPaidUntil", () => {
  const now = new Date("2026-06-10T15:00:00.000Z");

  it("adds 1 month from now when there is no active manual plan", () => {
    const res = computeManualPaidUntil({ currentPaidUntil: null, now, period: { kind: "month" } });
    expect(res).not.toBeNull();
    expect(res!.periodStart.toISOString()).toBe("2026-06-10T15:00:00.000Z");
    expect(res!.paidUntil.toISOString()).toBe("2026-07-10T15:00:00.000Z");
  });

  it("stacks onto an active future manual_paid_until", () => {
    const current = new Date("2026-08-15T15:00:00.000Z");
    const res = computeManualPaidUntil({ currentPaidUntil: current, now, period: { kind: "year" } });
    expect(res).not.toBeNull();
    expect(res!.periodStart.toISOString()).toBe("2026-08-15T15:00:00.000Z");
    expect(res!.paidUntil.toISOString()).toBe("2027-08-15T15:00:00.000Z");
  });

  it("uses now when currentPaidUntil is in the past", () => {
    const expired = new Date("2026-05-01T15:00:00.000Z");
    const res = computeManualPaidUntil({ currentPaidUntil: expired, now, period: { kind: "month" } });
    expect(res!.periodStart.toISOString()).toBe(now.toISOString());
    expect(res!.paidUntil.toISOString()).toBe("2026-07-10T15:00:00.000Z");
  });

  it("handles explicit until date in Buenos Aires and rejects dates on or before base", () => {
    const res = computeManualPaidUntil({
      currentPaidUntil: null,
      now,
      period: { kind: "until", date: "2026-07-24" },
    });
    expect(res).not.toBeNull();
    expect(formatDayMonthAr(res!.paidUntil)).toBe("24/07");

    const invalid = computeManualPaidUntil({
      currentPaidUntil: new Date("2026-07-25T15:00:00.000Z"),
      now,
      period: { kind: "until", date: "2026-07-24" },
    });
    expect(invalid).toBeNull();
  });
});

describe("isManualPlanExpiringSoon & shouldShowExpiryPopupToday", () => {
  const now = new Date("2026-06-10T15:00:00.000Z");

  it("flags expiring soon only within 7 days and in the future", () => {
    expect(isManualPlanExpiringSoon(new Date("2026-06-17T14:00:00.000Z"), now)).toBe(true);
    expect(isManualPlanExpiringSoon(new Date("2026-06-18T16:00:00.000Z"), now)).toBe(false);
    expect(isManualPlanExpiringSoon(new Date("2026-06-09T15:00:00.000Z"), now)).toBe(false);
    expect(isManualPlanExpiringSoon(null, now)).toBe(false);
  });

  it("shows popup only for owner, not support, within 3 days, and not dismissed today", () => {
    const inTwoDays = new Date("2026-06-12T15:00:00.000Z");
    const inFiveDays = new Date("2026-06-15T15:00:00.000Z");

    expect(
      shouldShowExpiryPopupToday({ paidUntil: inTwoDays, now, dismissedDateKey: null, isOwner: true, isSupport: false }),
    ).toBe(true);
    expect(
      shouldShowExpiryPopupToday({ paidUntil: inTwoDays, now, dismissedDateKey: "2026-06-10", isOwner: true, isSupport: false }),
    ).toBe(false);
    expect(
      shouldShowExpiryPopupToday({ paidUntil: inTwoDays, now, dismissedDateKey: "2026-06-09", isOwner: true, isSupport: false }),
    ).toBe(true);
    expect(
      shouldShowExpiryPopupToday({ paidUntil: inTwoDays, now, dismissedDateKey: null, isOwner: true, isSupport: true }),
    ).toBe(false);
    expect(
      shouldShowExpiryPopupToday({ paidUntil: inTwoDays, now, dismissedDateKey: null, isOwner: false, isSupport: false }),
    ).toBe(false);
    expect(
      shouldShowExpiryPopupToday({ paidUntil: inFiveDays, now, dismissedDateKey: null, isOwner: true, isSupport: false }),
    ).toBe(false);
  });
});

describe("SUPPORT_PERMISSIONS", () => {
  it("grants menu, store, integrations, order messages and read-only views, but excludes operational writes", () => {
    expect(SUPPORT_PERMISSIONS).toContain("menu.edit");
    expect(SUPPORT_PERMISSIONS).toContain("store.edit");
    expect(SUPPORT_PERMISSIONS).toContain("integrations.edit");
    expect(SUPPORT_PERMISSIONS).toContain("orders.view");
    expect(SUPPORT_PERMISSIONS).toContain("orders.settings");
    expect(SUPPORT_PERMISSIONS).toContain("customers.view");
    expect(SUPPORT_PERMISSIONS).toContain("cash.view");
    expect(SUPPORT_PERMISSIONS).toContain("stats.view");

    expect(SUPPORT_PERMISSIONS).not.toContain("orders.create");
    expect(SUPPORT_PERMISSIONS).not.toContain("orders.status");
    expect(SUPPORT_PERMISSIONS).not.toContain("orders.edit");
    expect(SUPPORT_PERMISSIONS).not.toContain("customers.edit");
    expect(SUPPORT_PERMISSIONS).not.toContain("customers.delete");
    expect(SUPPORT_PERMISSIONS).not.toContain("cash.open");
    expect(SUPPORT_PERMISSIONS).not.toContain("cash.movements");
    expect(SUPPORT_PERMISSIONS).not.toContain("cash.close");
  });
});

describe("createManualPaymentSchema", () => {
  it("validates a valid manual payment payload", () => {
    const parsed = createManualPaymentSchema.safeParse({
      plan: "pro",
      extraLocales: 1,
      period: { kind: "month" },
      method: "transfer",
      amountCents: 999_000,
      note: "  Pago marzo  ",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.note).toBe("Pago marzo");
  });
});
