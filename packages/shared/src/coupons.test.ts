import { describe, expect, it } from "vitest";
import {
  DEFAULT_COUPON_MESSAGE,
  couponDiscount,
  couponMessageSchema,
  couponStatus,
  couponUsableByCustomer,
  couponSummary,
  createCouponSchema,
  generateCouponCode,
  normalizeCouponCode,
  renderCouponMessage,
  specialCouponCode,
  updateCouponSchema,
} from "./coupons";
import { customerListQuerySchema } from "./customers";
import { buildOrderMessage, orderTotals } from "./orders";
import { planLimitsFor } from "./plans";
import { ALL_PERMISSIONS } from "./permissions";
import { SUPPORT_PERMISSIONS } from "./superadmin";
import { daysSince, localDayRange } from "./time";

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

  it("computes daysSince in Argentina calendar days across day boundaries", () => {
    const nov28Late = localDayRange("2026-11-28")[1] - 10 * 60_000; // 28/11 23:50 AR
    const nov29Early = localDayRange("2026-11-29")[0] + 60_000; // 29/11 00:01 AR
    const dec28Start = localDayRange("2026-12-28")[0]; // 28/12 00:00 AR

    expect(daysSince(nov28Late, dec28Start)).toBe(30);
    expect(daysSince(nov29Early, dec28Start)).toBe(29);
    expect(daysSince(dec28Start, dec28Start)).toBe(0);
  });

  it("generates personal specialCouponCode handling accents, ñ, length cap and no-letter names", () => {
    const fixed = () => 0;
    expect(specialCouponCode("Martín Pérez", fixed)).toBe("MARTIN-AAAA");
    expect(specialCouponCode("Ñoño", fixed)).toBe("NONO-AAAA");
    expect(specialCouponCode("Maximiliano", fixed)).toBe("MAXIMILI-AAAA");
    expect(specialCouponCode("12345 !!!", fixed)).toBe("CLIENTE-AAAA");
    expect(specialCouponCode("   ", fixed)).toBe("CLIENTE-AAAA");
  });

  it("renders coupon offer messages with default/custom templates and optional expiry", () => {
    const base = {
      customerName: "Martín Pérez",
      restaurantName: "Pizzería Sur",
      kind: "fixed" as const,
      value: 200_000,
      capCents: null,
      scope: "all" as const,
      code: "MARTIN-4QX8",
      endsAt: "2027-01-27",
      link: "https://salecomanda.com/sur?cupon=MARTIN-4QX8",
    };

    const withExpiry = renderCouponMessage(null, base);
    expect(withExpiry).toContain("¡Hola Martín!");
    expect(withExpiry).toContain("$2.000 de descuento");
    expect(withExpiry).toContain("válido hasta el 27/01/2027");
    expect(withExpiry).toContain("https://salecomanda.com/sur?cupon=MARTIN-4QX8");

    const noExpiryDefault = renderCouponMessage(null, { ...base, endsAt: null });
    expect(noExpiryDefault).not.toContain("válido hasta");
    expect(noExpiryDefault).toContain("con el código MARTIN-4QX8.");

    const noExpiryCustom = renderCouponMessage("Hola {nombre}, {descuento}: {codigo} ({vencimiento}) {link}", {
      ...base,
      customerName: "Ana",
      kind: "percent",
      value: 20,
      scope: "items",
      endsAt: null,
    });
    expect(noExpiryCustom).toBe(
      "Hola Ana, 20% de descuento en productos seleccionados: MARTIN-4QX8 (sin vencimiento) https://salecomanda.com/sur?cupon=MARTIN-4QX8",
    );
  });

  it("validates couponMessageSchema variables and customerListQuerySchema inactiveDays", () => {
    expect(couponMessageSchema.safeParse({ message: null }).success).toBe(true);
    expect(couponMessageSchema.safeParse({ message: "" }).success).toBe(true);
    expect(couponMessageSchema.safeParse({ message: DEFAULT_COUPON_MESSAGE }).success).toBe(true);
    expect(couponMessageSchema.safeParse({ message: "Solo {codigo}" }).success).toBe(false);
    expect(couponMessageSchema.safeParse({ message: "Solo {link}" }).success).toBe(false);
    expect(couponMessageSchema.safeParse({ message: "{codigo} {link} {inventada}" }).success).toBe(false);
    expect(couponMessageSchema.safeParse({ message: `{codigo} {link} ${"a".repeat(1000)}` }).success).toBe(false);

    const inactive = customerListQuerySchema.safeParse({ inactiveDays: "30" });
    expect(inactive.success).toBe(true);
    if (inactive.success) {
      expect(inactive.data.inactiveDays).toBe(30);
      expect(inactive.data.sort).toBe("last");
      expect(inactive.data.dir).toBe("asc");
    }
    expect(customerListQuerySchema.safeParse({ inactiveDays: "0" }).success).toBe(false);
    expect(customerListQuerySchema.safeParse({ inactiveDays: "3651" }).success).toBe(false);
  });
});

describe("couponUsableByCustomer", () => {
  const base = { status: "active" as const, maxUsesPerCustomer: 1, extraUses: 0, usedCount: 0 };

  it("needs an offerable status and a use left for the customer", () => {
    expect(couponUsableByCustomer(base)).toBe(true);
    expect(couponUsableByCustomer({ ...base, status: "scheduled" })).toBe(true);
    expect(couponUsableByCustomer({ ...base, status: "expired" })).toBe(false);
    expect(couponUsableByCustomer({ ...base, usedCount: 1 })).toBe(false);
    expect(couponUsableByCustomer({ ...base, usedCount: 1, extraUses: 1 })).toBe(true);
    expect(couponUsableByCustomer({ ...base, usedCount: 9, maxUsesPerCustomer: null })).toBe(true);
  });
});
