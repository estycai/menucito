import { describe, expect, it } from "vitest";
import {
  ADDONS_MAX_PER_GROUP,
  ADDONS_MESSAGES,
  addonGroupInputSchema,
  addonsExtraCents,
  validateAddonSelections,
  type PublicAddonGroup,
} from "./addons";
import { addToCart, lineKey, reconcileCart, type MenuProduct } from "./cart";
import { describeOrderOptions } from "./orders";

const cheddar = { id: "a-cheddar", name: "Cheddar", priceCents: 50_000, maxQty: 2, available: true };
const bacon = { id: "a-bacon", name: "Bacon", priceCents: 80_000, maxQty: 1, available: true };
const cola = { id: "a-cola", name: "Coca-Cola", priceCents: 200_000, maxQty: 1, available: true };
const sprite = { id: "a-sprite", name: "Sprite", priceCents: 200_000, maxQty: 1, available: false };

const optionalGroup: PublicAddonGroup = {
  id: "g-dips",
  title: "AGREGÁ DIP",
  required: false,
  minQty: 0,
  maxQty: 2,
  addons: [cheddar, bacon],
};

const requiredGroup: PublicAddonGroup = {
  id: "g-drink",
  title: "ELEGÍ TU BEBIDA",
  required: true,
  minQty: 1,
  maxQty: 1,
  addons: [cola, sprite],
};

describe("23b: addonGroupInputSchema", () => {
  it("normalizes minQty to 0 when optional and enforces 1 <= minQty <= maxQty when required", () => {
    const opt = addonGroupInputSchema.parse({
      title: "  Dips ",
      required: false,
      minQty: 2,
      maxQty: 2,
      addons: [{ name: "Cheddar", priceCents: 50_000, maxQty: 2 }],
    });
    expect(opt.title).toBe("Dips");
    expect(opt.minQty).toBe(0);

    const reqBadMin = addonGroupInputSchema.safeParse({
      title: "Bebida",
      required: true,
      minQty: 0,
      maxQty: 1,
      addons: [{ name: "Coca", priceCents: 0, maxQty: 1 }],
    });
    expect(reqBadMin.success).toBe(false);

    const reqMinAboveMax = addonGroupInputSchema.safeParse({
      title: "Bebida",
      required: true,
      minQty: 2,
      maxQty: 1,
      addons: [{ name: "Coca", priceCents: 0, maxQty: 2 }],
    });
    expect(reqMinAboveMax.success).toBe(false);
  });

  it("rejects maxQty above sum of visible addons maxQty, duplicate addon names, and > 30 addons", () => {
    const overSum = addonGroupInputSchema.safeParse({
      title: "Dips",
      required: false,
      maxQty: 3,
      addons: [
        { name: "Cheddar", priceCents: 50_000, maxQty: 2, visible: true },
        { name: "Hidden", priceCents: 50_000, maxQty: 5, visible: false },
      ],
    });
    expect(overSum.success).toBe(false);
    expect(overSum.success ? "" : overSum.error.issues[0]?.message).toBe(ADDONS_MESSAGES.maxAboveAddonsSum);

    const dup = addonGroupInputSchema.safeParse({
      title: "Dips",
      required: false,
      maxQty: 2,
      addons: [
        { name: "Cheddar", priceCents: 50_000, maxQty: 1 },
        { name: " cheddar ", priceCents: 60_000, maxQty: 1 },
      ],
    });
    expect(dup.success).toBe(false);

    const thirtyOne = Array.from({ length: ADDONS_MAX_PER_GROUP + 1 }, (_, i) => ({
      name: `A${i}`,
      priceCents: 0,
      maxQty: 1,
    }));
    expect(addonGroupInputSchema.safeParse({ title: "Muchos", maxQty: 1, addons: thirtyOne }).success).toBe(false);
  });
});

describe("23b: addon selection validation, pricing, lineKey and reconciliation", () => {
  it("validates required groups, maxQty and computes extra price", () => {
    expect(validateAddonSelections([requiredGroup, optionalGroup], [])).toMatchObject({
      ok: false,
      groupId: requiredGroup.id,
      message: "Elegí al menos 1",
    });

    expect(
      validateAddonSelections([requiredGroup, optionalGroup], [
        { addonId: cola.id, quantity: 1 },
        { addonId: cheddar.id, quantity: 2 },
      ]),
    ).toEqual({ ok: true });

    expect(
      addonsExtraCents([requiredGroup, optionalGroup], [
        { addonId: cola.id, quantity: 1 },
        { addonId: cheddar.id, quantity: 2 },
      ]),
    ).toBe(300_000);
  });

  it("produces identical lineKey regardless of addon order", () => {
    const k1 = lineKey("p1", "v1", null, [
      { addonId: cheddar.id, quantity: 2 },
      { addonId: cola.id, quantity: 1 },
    ]);
    const k2 = lineKey("p1", "v1", null, [
      { addonId: cola.id, quantity: 1 },
      { addonId: cheddar.id, quantity: 2 },
    ]);
    expect(k1).toBe(k2);
  });

  it("reconciles cart when an optional addon sells out and drops line when a required group breaks", () => {
    const product: MenuProduct = {
      id: "p1",
      name: "Combo",
      priceCents: 1_000_000,
      available: true,
      variants: [],
      addonGroupIds: [requiredGroup.id, optionalGroup.id],
    };
    const added = addToCart(
      [],
      product,
      {
        addons: [
          { addonId: cola.id, quantity: 1 },
          { addonId: cheddar.id, quantity: 2 },
        ],
      },
      1,
      [requiredGroup, optionalGroup],
    );
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.lines[0]!.unitPriceCents).toBe(1_300_000);

    // Optional cheddar sells out -> line stays without cheddar and new price
    const rec1 = reconcileCart(added.lines, new Map([[product.id, product]]), [
      requiredGroup,
      { ...optionalGroup, addons: [{ ...cheddar, available: false }, bacon] },
    ]);
    expect(rec1.changed).toBe(true);
    expect(rec1.lines).toHaveLength(1);
    expect(rec1.lines[0]!.addons).toEqual([{ addonId: cola.id, quantity: 1 }]);
    expect(rec1.lines[0]!.unitPriceCents).toBe(1_200_000);

    // Required cola sells out -> required group unsatisfied -> line dropped
    const rec2 = reconcileCart(added.lines, new Map([[product.id, product]]), [
      { ...requiredGroup, addons: [{ ...cola, available: false }, sprite] },
      optionalGroup,
    ]);
    expect(rec2.changed).toBe(true);
    expect(rec2.lines).toEqual([]);
  });

  it("formats addon order options as '+ 2× Cheddar $1.000'", () => {
    expect(
      describeOrderOptions([
        { kind: "addon", group: "Dips", name: "Cheddar", quantity: 2, includedQty: 0, extraPriceCents: 50_000 },
        { kind: "addon", group: "Dips", name: "Ketchup", quantity: 1, includedQty: 0, extraPriceCents: 0 },
      ]),
    ).toEqual(["+ 2× Cheddar $1.000", "+ Ketchup"]);
  });
});
