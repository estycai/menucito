import { describe, expect, it } from "vitest";
import {
  CATALOG_MESSAGES,
  PRICE_MAX_CENTS,
  categoryNameSchema,
  cheapestVisibleVariantPriceCents,
  computeMargin,
  createProductSchema,
  formatArs,
  formatMarginPercent,
  formatOrderItemName,
  parseArsPrice,
  productVariantInputSchema,
  productVariantsSchema,
  reorderSchema,
  updateProductSchema,
} from "./catalog";
import { PLAN_LIMITS, planLimitsFor } from "./plans";

describe("parseArsPrice (scenario 7)", () => {
  it.each([
    ["9.000", 900_000],
    ["9000", 900_000],
    ["9.000,50", 900_050],
    ["$ 9.000", 900_000],
    ["$9.000,5", 900_050],
    [" 123.456 ", 12_345_600],
    ["0", 0],
    ["0,99", 99],
    ["999.999,99", PRICE_MAX_CENTS],
  ])("reads %j as %i cents", (input, cents) => {
    expect(parseArsPrice(input)).toBe(cents);
  });

  it.each(["", "abc", "-100", "-9.000", "9.000,505", "1.000.000", "999.999,999", "9.00", "9,", "12.3456", "1e5", "9.000.50"])(
    "rejects %j",
    (input) => {
      expect(parseArsPrice(input)).toBeNull();
    },
  );
});

describe("formatArs", () => {
  it.each([
    [900_000, "$9.000"],
    [900_050, "$9.000,50"],
    [900_005, "$9.000,05"],
    [0, "$0"],
    [99, "$0,99"],
    [PRICE_MAX_CENTS, "$999.999,99"],
    [1_150_000, "$11.500"],
  ])("formats %i as %s", (cents, text) => {
    expect(formatArs(cents)).toBe(text);
  });

  it("round-trips through parseArsPrice", () => {
    for (const cents of [0, 5, 100, 123_456, 900_050, PRICE_MAX_CENTS]) {
      expect(parseArsPrice(formatArs(cents))).toBe(cents);
    }
  });
});

describe("categoryNameSchema (scenario 2)", () => {
  it("trims the name", () => {
    expect(categoryNameSchema.parse("  Hamburguesas ")).toBe("Hamburguesas");
  });

  it.each(["", "   ", "a".repeat(41)])("rejects %j", (name) => {
    expect(categoryNameSchema.safeParse(name).success).toBe(false);
  });

  it("accepts 40 characters", () => {
    expect(categoryNameSchema.safeParse("a".repeat(40)).success).toBe(true);
  });
});

describe("createProductSchema / updateProductSchema", () => {
  const valid = { categoryId: "c1", name: " Hamburguesa completa ", description: " Con huevo ", priceCents: 900_000, available: true };

  it("trims texts and keeps the price in cents", () => {
    expect(createProductSchema.parse(valid)).toEqual({
      ...valid,
      name: "Hamburguesa completa",
      description: "Con huevo",
      variants: [],
      addonGroupIds: [],
    });
  });

  it("defaults description to empty and available to true", () => {
    const parsed = createProductSchema.parse({ categoryId: "c1", name: "Veggie", priceCents: 0 });
    expect(parsed).toMatchObject({ description: "", available: true });
  });

  it.each([1.5, -1, PRICE_MAX_CENTS + 1, "900000", Number.NaN])("rejects priceCents %j", (priceCents) => {
    expect(createProductSchema.safeParse({ ...valid, priceCents }).success).toBe(false);
  });

  it.each([
    ["an empty name", { name: "  " }],
    ["a long name", { name: "a".repeat(81) }],
    ["a long description", { description: "a".repeat(301) }],
    ["a missing category", { categoryId: "" }],
  ])("rejects %s", (_label, patch) => {
    expect(createProductSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
  });

  it("accepts partial updates without filling defaults", () => {
    expect(updateProductSchema.parse({ available: false })).toEqual({ available: false });
    expect(updateProductSchema.safeParse({ priceCents: -1 }).success).toBe(false);
  });
});

describe("reorderSchema", () => {
  it("accepts unique ids", () => {
    expect(reorderSchema.safeParse({ ids: ["a", "b"] }).success).toBe(true);
  });

  it.each([[[]], [["a", "a"]], [["a", ""]]])("rejects %j", (ids) => {
    expect(reorderSchema.safeParse({ ids }).success).toBe(false);
  });
});

describe("productVariantInputSchema and productVariantsSchema", () => {
  const simple = { name: "Simple", priceCents: 1_009_900, costCents: 300_000, visible: true, available: true };

  it("accepts a valid variant and trims the name", () => {
    expect(productVariantInputSchema.parse({ ...simple, name: "  Simple " })).toEqual(simple);
    expect(productVariantInputSchema.parse({ name: "Doble", priceCents: 1_300_000 })).toEqual({
      name: "Doble",
      priceCents: 1_300_000,
      costCents: null,
      visible: true,
      available: true,
    });
  });

  it("rejects empty name, too long name, price 0, negative cost", () => {
    expect(productVariantInputSchema.safeParse({ ...simple, name: "   " }).success).toBe(false);
    expect(productVariantInputSchema.safeParse({ ...simple, name: "a".repeat(41) }).success).toBe(false);
    expect(productVariantInputSchema.safeParse({ ...simple, priceCents: 0 }).success).toBe(false);
    expect(productVariantInputSchema.safeParse({ ...simple, priceCents: PRICE_MAX_CENTS + 1 }).success).toBe(false);
    expect(productVariantInputSchema.safeParse({ ...simple, costCents: -1 }).success).toBe(false);
  });

  it("accepts 20 variants, rejects 21 and rejects duplicate names ignoring case", () => {
    const twenty = Array.from({ length: 20 }, (_, i) => ({ name: `Var ${i}`, priceCents: 100_000 }));
    expect(productVariantsSchema.safeParse(twenty).success).toBe(true);
    const twentyOne = [...twenty, { name: "Var 20", priceCents: 100_000 }];
    const over = productVariantsSchema.safeParse(twentyOne);
    expect(over.success).toBe(false);
    expect(over.success ? "" : over.error.issues[0]?.message).toBe(CATALOG_MESSAGES.variantsTooMany);

    const dup = productVariantsSchema.safeParse([
      { name: "Simple", priceCents: 100_000 },
      { name: " simple ", priceCents: 120_000 },
    ]);
    expect(dup.success).toBe(false);
    if (!dup.success) {
      expect(dup.error.issues[0]).toMatchObject({
        message: CATALOG_MESSAGES.variantNameTaken,
        path: [1, "name"],
      });
    }
  });
});

describe("margin and variant helpers", () => {
  it("computes margin levels and formats percent", () => {
    expect(computeMargin(1_000_000, null)).toBeNull();
    expect(computeMargin(0, 100_000)).toBeNull();
    expect(computeMargin(1_000_000, 800_000)).toMatchObject({ level: "low", label: "Margen bajo" });
    expect(computeMargin(1_000_000, 500_000)).toMatchObject({ level: "medium", label: "Margen medio" });
    expect(computeMargin(1_000_000, 286_000)).toMatchObject({ level: "optimal", label: "Margen óptimo" });
    expect(formatMarginPercent(71.42)).toBe("71,4%");
  });

  it("picks cheapest visible available variant price and formats item name", () => {
    expect(
      cheapestVisibleVariantPriceCents([
        { priceCents: 900_000, visible: false, available: true },
        { priceCents: 1_000_000, visible: true, available: false },
        { priceCents: 1_200_000, visible: true, available: true },
      ]),
    ).toBe(1_200_000);
    expect(formatOrderItemName("CHEESE CO", "Doble")).toBe("CHEESE CO · Doble");
    expect(formatOrderItemName("Papas", null)).toBe("Papas");
  });
});

describe("planLimitsFor", () => {
  it("returns the limits of known plans", () => {
    expect(planLimitsFor("free")).toBe(PLAN_LIMITS.free);
    expect(planLimitsFor("basic")).toBe(PLAN_LIMITS.basic);
    expect(planLimitsFor("pro")).toBe(PLAN_LIMITS.pro);
  });

  it("falls back to the most restrictive plan for unknown values", () => {
    expect(planLimitsFor("enterprise")).toBe(PLAN_LIMITS.free);
    expect(planLimitsFor("")).toBe(PLAN_LIMITS.free);
  });

  it("limits products on Gratis and Común only", () => {
    expect(PLAN_LIMITS.free.maxProducts).toBe(15);
    expect(PLAN_LIMITS.basic.maxProducts).toBe(80);
    expect(PLAN_LIMITS.pro.maxProducts).toBeNull();
  });

  it("allows variants and addons on Pro only (unknown plans included)", () => {
    expect(PLAN_LIMITS.basic.variantsAndAddons).toBe(false);
    expect(PLAN_LIMITS.pro.variantsAndAddons).toBe(true);
    expect(planLimitsFor("enterprise").variantsAndAddons).toBe(false);
  });
});

describe("formatArs with negative amounts", () => {
  it("puts the minus sign before the peso sign", () => {
    expect(formatArs(-100_000)).toBe("−$1.000");
    expect(formatArs(-150)).toBe("−$1,50");
  });
});
