import { describe, expect, it } from "vitest";
import {
  couponDiscount,
  couponStatus,
  couponSummary,
  createCouponSchema,
  generateCouponCode,
  normalizeCouponCode,
  updateCouponSchema,
} from "./coupons";
import { buildOrderMessage, orderTotals } from "./orders";
import { planLimitsFor } from "./plans";
import { ALL_PERMISSIONS } from "./permissions";
import { SUPPORT_PERMISSIONS } from "./superadmin";

describe("couponDiscount", () => {
  it("calculates percent over all lines, rounded down to whole pesos, then applies cap", () => {
    // 15% of $1.550 = $232.50 -> rounded down to $232 = 23200 cents
    const noCap = couponDiscount({
      coupon: { kind: "percent", value: 15, scope: "all" },
      lines: [{ productId: "p1", subtotalCents: 155_000 }],
    });
    expect(noCap.eligibleCents).toBe(155_000);
    expect(noCap.discountCents).toBe(23_200);
    expect(noCap.lines).toEqual([{ productId: "p1", eligible: true, discountCents: 23_200 }]);

    // 20% of $30.000 = $6.000, capped at $5.000
    const capped = couponDiscount({
      coupon: { kind: "percent", value: 20, capCents: 500_000, scope: "all" },
      lines: [{ productId: "p1", subtotalCents: 3_000_000 }],
    });
    expect(capped.discountCents).toBe(500_000);
  });

  it("caps fixed discount to eligible base and applies once regardless of quantity", () => {
    const greater = couponDiscount({
      coupon: { kind: "fixed", value: 500_000, scope: "all" },
      lines: [{ productId: "p1", subtotalCents: 320_000 }],
    });
    expect(greater.discountCents).toBe(320_000);

    const normal = couponDiscount({
      coupon: { kind: "fixed", value: 300_000, scope: "all" },
      lines: [
        { productId: "p1", subtotalCents: 600_000 },
        { productId: "p2", subtotalCents: 400_000 },
      ],
    });
    expect(normal.discountCents).toBe(300_000);
    expect(normal.lines.reduce((s, l) => s + l.discountCents, 0)).toBe(300_000);
  });

  it("filters eligible lines by product or category when scope is items", () => {
    const res = couponDiscount({
      coupon: {
        kind: "percent",
        value: 20,
        scope: "items",
        targetProductIds: ["p1"],
        targetCategoryIds: ["c2"],
      },
      lines: [
        { productId: "p1", categoryId: "c1", subtotalCents: 1_000_000 }, // eligible by product
        { productId: "p2", categoryId: "c2", subtotalCents: 500_000 }, // eligible by category (incl. addons)
        { productId: "p3", categoryId: "c3", subtotalCents: 800_000 }, // not eligible
      ],
    });
    expect(res.eligibleCents).toBe(1_500_000);
    expect(res.discountCents).toBe(300_000);
    expect(res.lines[0]?.eligible).toBe(true);
    expect(res.lines[1]?.eligible).toBe(true);
    expect(res.lines[2]).toEqual({ productId: "p3", eligible: false, discountCents: 0 });
    expect(res.lines.reduce((s, l) => s + l.discountCents, 0)).toBe(300_000);
  });

  it("returns zero when no lines are eligible", () => {
    const res = couponDiscount({
      coupon: { kind: "fixed", value: 100_000, scope: "items", targetProductIds: ["p9"] },
      lines: [{ productId: "p1", categoryId: "c1", subtotalCents: 500_000 }],
    });
    expect(res.eligibleCents).toBe(0);
    expect(res.discountCents).toBe(0);
  });
});

describe("couponStatus", () => {
  it("follows priority: inactive > expired > exhausted > scheduled > active", () => {
    const now = new Date("2026-06-15T15:00:00Z"); // 2026-06-15 12:00 AR
    expect(couponStatus({ active: false, endsAt: "2026-06-01", maxUses: 1, usedCount: 1 }, now)).toBe("inactive");
    expect(couponStatus({ active: true, endsAt: "2026-06-14", maxUses: 1, usedCount: 1 }, now)).toBe("expired");
    expect(couponStatus({ active: true, endsAt: "2026-06-20", maxUses: 5, usedCount: 5 }, now)).toBe("exhausted");
    expect(couponStatus({ active: true, startsAt: "2026-06-16", maxUses: 5, usedCount: 0 }, now)).toBe("scheduled");
    expect(couponStatus({ active: true, startsAt: "2026-06-15", endsAt: "2026-06-15", maxUses: 5, usedCount: 4 }, now)).toBe("active");
  });

  it("uses Argentina day boundaries (UTC-3)", () => {
    // 2026-06-16T02:30:00Z is 2026-06-15 23:30 in Buenos Aires -> still June 15!
    const lateJune15Ar = new Date("2026-06-16T02:30:00Z");
    expect(couponStatus({ active: true, endsAt: "2026-06-15", usedCount: 0 }, lateJune15Ar)).toBe("active");
    expect(couponStatus({ active: true, startsAt: "2026-06-16", usedCount: 0 }, lateJune15Ar)).toBe("scheduled");

    // 2026-06-16T03:00:00Z is 2026-06-16 00:00 in Buenos Aires -> June 16 starts!
    const startJune16Ar = new Date("2026-06-16T03:00:00Z");
    expect(couponStatus({ active: true, endsAt: "2026-06-15", usedCount: 0 }, startJune16Ar)).toBe("expired");
    expect(couponStatus({ active: true, startsAt: "2026-06-16", usedCount: 0 }, startJune16Ar)).toBe("active");
  });
});

describe("code helpers & summary", () => {
  it("normalizes and generates valid codes without ambiguous characters", () => {
    expect(normalizeCouponCode("  hola-20  ")).toBe("HOLA-20");
    for (let i = 0; i < 20; i++) {
      const code = generateCouponCode("Burger Ñ");
      expect(code).toMatch(/^BURGER-N-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/);
      expect(code.length).toBeLessThanOrEqual(20);
      const plain = generateCouponCode();
      expect(plain).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
    }
  });

  it("formats couponSummary", () => {
    expect(couponSummary({ kind: "percent", value: 20, capCents: 500_000 })).toBe("20%, hasta $5.000");
    expect(couponSummary({ kind: "percent", value: 15, capCents: null })).toBe("15%");
    expect(couponSummary({ kind: "fixed", value: 300_000 })).toBe("$3.000");
  });
});

describe("schemas, plans, permissions & orderTotals", () => {
  it("validates createCouponSchema and updateCouponSchema", () => {
    const ok = createCouponSchema.safeParse({
      code: "promo-20",
      kind: "percent",
      value: 20,
      capCents: 500_000,
      scope: "all",
      audience: "everyone",
      allLocales: true,
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.code).toBe("PROMO-20");
      expect(ok.data.maxUsesPerCustomer).toBe(1);
    }

    expect(createCouponSchema.safeParse({ code: "AÑ", kind: "percent", value: 20 }).success).toBe(false);
    expect(createCouponSchema.safeParse({ code: "PROMO", kind: "percent", value: 101 }).success).toBe(false);
    expect(createCouponSchema.safeParse({ code: "PROMO", kind: "fixed", value: 1000, scope: "items", targets: [] }).success).toBe(false);
    expect(createCouponSchema.safeParse({ code: "PROMO", kind: "fixed", value: 1000, allLocales: false, restaurantIds: [] }).success).toBe(false);
    expect(createCouponSchema.safeParse({ code: "PROMO", kind: "fixed", value: 1000, startsAt: "2026-07-10", endsAt: "2026-07-01" }).success).toBe(false);
    expect(updateCouponSchema.safeParse({}).success).toBe(false);
  });

  it("subtracts discountCents in orderTotals and renders discount line in buildOrderMessage", () => {
    const totals = orderTotals({
      subtotalCents: 1_900_000,
      discountCents: 380_000,
      shippingCents: 200_000,
      tipCents: 100_000,
      fulfillment: "delivery",
    });
    expect(totals.discountCents).toBe(380_000);
    expect(totals.totalCents).toBe(1_820_000);

    const msg = buildOrderMessage({
      number: 42,
      subtotalCents: 1_900_000,
      discountCents: 380_000,
      couponCode: "HAMBURGUESA-20OFF",
      shippingCents: 0,
      totalCents: 1_520_000,
      fulfillment: "takeaway",
      paymentMethod: "cash",
      customerName: "Ana",
      customerPhone: "5491112345678",
      items: [{ name: "Burger", quantity: 1, unitPriceCents: 1_900_000 }],
    });
    expect(msg).toContain("Descuento HAMBURGUESA-20OFF: −$3.800");
  });

  it("gates coupons to Pro plan and sets support read-only", () => {
    expect(planLimitsFor("free").coupons).toBe(false);
    expect(planLimitsFor("basic").coupons).toBe(false);
    expect(planLimitsFor("pro").coupons).toBe(true);
    expect(ALL_PERMISSIONS).toContain("coupons.view");
    expect(ALL_PERMISSIONS).toContain("coupons.edit");
    expect(ALL_PERMISSIONS).toContain("coupons.offer");
    expect(SUPPORT_PERMISSIONS).toContain("coupons.view");
    expect(SUPPORT_PERMISSIONS).not.toContain("coupons.edit");
    expect(SUPPORT_PERMISSIONS).not.toContain("coupons.offer");
  });
});
